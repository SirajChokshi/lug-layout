import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { afterEach, expect, it, vi } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { PlanSprite } from "../plan-scene.ts";
import {
  finishIndexOf,
  PERSPECTIVE_VIEW,
  SIDE_MARK_PIN,
  type ChunkInstances,
  type GhostSideMarks,
} from "../scene-backend.ts";
import { countedBackend } from "./counting-gpu.test-support.ts";
import { frameStats } from "./drawn-frame.test-support.ts";
import { part, triangle } from "./part-asset.test-support.ts";

const LOOK = {
  plastic: true,
  gtao: false,
  outlines: true,
  bevel: true,
  shadows: true,
  oit: false,
} as const;
const PART_LDU = 20;
const EYE_HEIGHT_LDU = 1_000;
const PLAN_HALF_HEIGHT_LDU = 400;
const RED = 4;
const OPAQUE = 255;
const SEE_THROUGH = 128;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const MIRRORED = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const COLORS = [0, 1, 2];
const IDLE_LIMIT_MS = 10_000;
class ContrastObserver {
  observe(): void {}
  disconnect(): void {}
}
const BROWSER_WINDOW = { addEventListener: () => undefined, MutationObserver: ContrastObserver };

function printedPart(): PartAsset {
  const mesh = triangle(PART_LDU);
  return {
    ...part("printed", PART_LDU),
    mesh: {
      ...mesh,
      groups: [
        { ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) },
        { ldrawColor: RED, indices: Uint32Array.of(0, 1, 2) },
      ],
    },
  };
}

function model(): ChunkInstances {
  const matrices = Float32Array.from(COLORS.flatMap((_, i) => (i === 1 ? MIRRORED : IDENTITY)));
  return {
    originX: 0,
    originZ: 0,
    count: COLORS.length,
    partIndex: new Uint16Array(COLORS.length),
    colorIndex: Uint16Array.from(COLORS),
    matrices,
    studs: {
      count: COLORS.length,
      primitiveIndex: new Uint8Array(COLORS.length),
      colorIndex: Uint16Array.from(COLORS),
      matrices,
    },
  };
}

const SPRITE: PlanSprite = {
  glyph: {
    pixelsPerStud: 8,
    samplesPerPixelSide: 4,
    originX: 0,
    originZ: 0,
    width: 1,
    depth: 1,
    topLdu: 0,
    colors: Uint32Array.of(RED),
    coverage: Uint8Array.of(16),
    colorIndex: Uint16Array.of(0),
    blendIndex: Uint16Array.of(0),
    blendShare: Uint8Array.of(0),
    drops: Uint16Array.of(0),
    loopStarts: Uint32Array.of(0, 4),
    vertices: Uint16Array.of(0, 0, 4, 0, 4, 4, 0, 4),
  },
  inheritedColor: RED,
  shiftX: 0,
  shiftY: 0,
  shiftZ: 0,
};

const PIN: GhostSideMarks = {
  count: 1,
  x: Float64Array.of(0),
  z: Float64Array.of(0),
  outwardX: Int8Array.of(1),
  outwardZ: Int8Array.of(0),
  kind: Uint8Array.of(SIDE_MARK_PIN),
};

async function pipelinesForFirstGhost(halfHeight: number, busy: boolean): Promise<number> {
  const { backend, taken } = await countedBackend(LOOK, BROWSER_WINDOW);
  backend.holdIdleWork(() => busy);
  const colors = plasticColors(
    Uint8Array.of(200, 0, 0, 0, 0, 200, 90, 90, 90),
    Uint8Array.of(OPAQUE, SEE_THROUGH, OPAQUE),
  );
  colors.finish[2] = finishIndexOf("chrome");
  const stud = triangle(PART_LDU);
  backend.setPalette({
    detailed: {
      parts: [printedPart()],
      studPrimitives: [
        {
          mesh: {
            positions: stud.positions,
            normals: stud.normals,
            indices: Uint32Array.of(0, 1, 2),
          },
        },
      ],
    },
    colors,
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  });
  backend.setGround({
    topYLdu: -4,
    floorYLdu: -1_879,
    grid: true,
    table: { minX: 0, minZ: 0, maxX: PLAN_HALF_HEIGHT_LDU, maxZ: PLAN_HALF_HEIGHT_LDU },
  });
  backend.plan.setSprite(0, SPRITE);
  backend.setView(Float64Array.of(0, EYE_HEIGHT_LDU, 1, 0, 0, 0, halfHeight));
  backend.renderFrame(frameStats());
  backend.renderFrame(frameStats());
  await vi.advanceTimersByTimeAsync(IDLE_LIMIT_MS);
  backend.setGhost(model(), 0, null, PIN);
  backend.placeGhost(0, 0, 0, 0);
  backend.placeFitGhost({ x: PART_LDU, yLdu: 0, z: 0, rot: 0 });
  taken();
  backend.renderFrame(frameStats());
  const { pipelines, draws } = taken();
  expect(draws).toBeGreaterThan(0);
  expect(backend.plan.drawsHeld()).toBe(halfHeight === PLAN_HALF_HEIGHT_LDU);
  return pipelines;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["3D view", PERSPECTIVE_VIEW],
  ["2D plan", PLAN_HALF_HEIGHT_LDU],
])(
  "builds the drag preview's shaders while the %s rests idle, and waits while the editor is busy",
  async (_, view) => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "performance"],
    });
    const unprepared = await pipelinesForFirstGhost(view, true);
    const prepared = await pipelinesForFirstGhost(view, false);
    expect(unprepared).toBeGreaterThan(0);
    expect(prepared).toBe(0);
  },
);
