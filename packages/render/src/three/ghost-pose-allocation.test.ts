import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { Object3D } from "three/webgpu";
import { expect, it } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { ChunkInstances, PartPalette } from "../scene-backend.ts";
import { HeldGlyph } from "./held-glyph.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const ROTS = [0, 1, 2, 3] as const;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 8;
const WINDOWS = 5;
const PART_LDU = 20;
const RED = 4;
const STEP_FROM = { x: 40, y: 8, z: 60 } as const;
const STEP_TO = { x: 60, y: 8, z: 60 } as const;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };

type Rot = (typeof ROTS)[number];

function part(): PartAsset {
  return {
    id: "a",
    title: "a",
    role: "detail",
    boundsMin: [0, 0, 0],
    boundsMax: [PART_LDU, PART_LDU, 0],
    producedColor: undefined,
    producedColors: undefined,
    mesh: {
      positions: Float32Array.of(0, 0, 0, PART_LDU, 0, 0, 0, PART_LDU, 0),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
      groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
    },
    studPrimitiveIndex: new Uint8Array(0),
    studColors: new Uint16Array(0),
    studMatrices: new Float32Array(0),
    technic: null,
    rolling: null,
    topSurface: null,
    outline: null,
  };
}

function palette(): PartPalette {
  return {
    detailed: { parts: [part()], studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: 255 }]]),
  };
}

function oneHeldPart(): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.from(IDENTITY),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function eulerPosed(x: number, y: number, z: number, rot: Rot): ReadonlyArray<number> {
  const reference = new Object3D();
  reference.position.set(x, y, z);
  reference.rotation.set(0, (rot * Math.PI) / 2, 0);
  reference.updateMatrix();
  return [...reference.matrix.elements];
}

function poseSteps(place: (x: number, y: number, z: number, rot: Rot) => void, rot: Rot) {
  let toward = true;
  return () => {
    const { x, y, z } = toward ? STEP_TO : STEP_FROM;
    place(x, y, z, rot);
    toward = !toward;
  };
}

function windowsAtEveryRot(
  place: (x: number, y: number, z: number, rot: Rot) => void,
): Record<Rot, ReadonlyArray<HeapAllocation>> {
  const windowsAt = (rot: Rot) =>
    allocationWindows(poseSteps(place, rot), {
      windowCalls: WINDOW_CALLS,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });
  return { 0: windowsAt(0), 1: windowsAt(1), 2: windowsAt(2), 3: windowsAt(3) };
}

const NOTHING_AT_EVERY_ROT: Record<Rot, ReadonlyArray<HeapAllocation>> = {
  0: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  1: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  2: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  3: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
};

it("steps a held ghost and its plan glyph through poses at each quarter turn, posed exactly as three.js's own Euler rotation poses them, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette());
  backend.setFarStuds([]);
  backend.setGhost(oneHeldPart());
  const ghost: Object3D | undefined = backend["ghost"];
  const glyph: Object3D = backend["plan"]["held"]["group"];
  if (!ghost) throw new Error("the backend holds no ghost");
  const posedAt = (rot: Rot) => {
    backend.placeGhost(STEP_TO.x, STEP_TO.y, STEP_TO.z, rot);
    return { ghost: [...ghost.matrix.elements], glyph: [...glyph.matrix.elements] };
  };
  const posed = ROTS.map(posedAt);

  const windows = windowsAtEveryRot((x, y, z, rot) => backend.placeGhost(x, y, z, rot));

  expect({ posed, windows }).toEqual({
    posed: ROTS.map((rot) => {
      const exact = eulerPosed(STEP_TO.x, STEP_TO.y, STEP_TO.z, rot);
      return { ghost: exact, glyph: exact };
    }),
    windows: NOTHING_AT_EVERY_ROT,
  });
}, 240_000);

it("steps a plan's held glyph alone through poses at each quarter turn, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const glyph = new HeldGlyph();

  const windows = windowsAtEveryRot((x, y, z, rot) => {
    glyph.place(x, y, z, rot);
  });

  expect(windows).toEqual(NOTHING_AT_EVERY_ROT);
}, 240_000);
