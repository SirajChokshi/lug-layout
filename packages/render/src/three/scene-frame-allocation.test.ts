import {
  allocationWindows,
  type AllocationWindows,
  type HeapAllocation,
} from "@brr/config/allocation";
import { CHUNK_LDU } from "@brr/math";
import type { WebGPURenderer } from "three/webgpu";
import { expect, it } from "vitest";
import {
  VIEW_EYE_X,
  VIEW_EYE_Z,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  writePerspectiveView,
  type FrameStats,
} from "../scene-backend.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const NEARER_HALF_HEIGHT_LDU = 2750.5;
const FARTHER_HALF_HEIGHT_LDU = 2810.25;
const TARGET_X_LDU = 1.5 * CHUNK_LDU + 0.25;
const TARGET_Z_LDU = -1.5 * CHUNK_LDU - 0.75;
const EYE_HEIGHT_LDU = 900;
const ORBIT_RADIUS_LDU = CHUNK_LDU / 4 + 0.5;
const ORBIT_STEPS = 360;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const WINDOWS: AllocationWindows = { windowCalls: 1_000, warmWindows: 32, windows: 5 };

type Zoom = "zooming every frame" | "at a fixed zoom";

function stubRenderer(): WebGPURenderer {
  return {
    shadowMap: { enabled: false },
    info: { reset: () => undefined, render: { drawCalls: 0, triangles: 0 } },
    render: () => undefined,
  } as unknown as WebGPURenderer;
}

function frameStats(): FrameStats {
  return {
    drawCalls: 0,
    triangles: 0,
    nearChunks: 0,
    midChunks: 0,
    farChunks: 0,
    nearestStudPitchPx: 0,
    renderOriginChunkX: 0,
    renderOriginChunkZ: 0,
    rebaseCount: 0,
  };
}

function lookingAtTarget(eyeX: number, eyeZ: number): Float64Array {
  return writePerspectiveView(
    new Float64Array(VIEW_FLOATS),
    eyeX,
    EYE_HEIGHT_LDU,
    eyeZ,
    TARGET_X_LDU,
    0,
    TARGET_Z_LDU,
  );
}

function planFrames(zoom: Zoom): () => void {
  const backend = new ThreeSceneBackend();
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  const plan = lookingAtTarget(TARGET_X_LDU, TARGET_Z_LDU + 1);
  plan[VIEW_PLAN_HALF_HEIGHT] = NEARER_HALF_HEIGHT_LDU;
  backend.setView(plan);
  const renderer = stubRenderer();
  const shown: Float64Array = backend["view"];
  if (zoom === "at a fixed zoom") return () => backend["draw"](renderer);
  let farther = false;
  return () => {
    farther = !farther;
    shown[VIEW_PLAN_HALF_HEIGHT] = farther ? FARTHER_HALF_HEIGHT_LDU : NEARER_HALF_HEIGHT_LDU;
    backend["fitOrthographic"]();
    backend["draw"](renderer);
  };
}

function orbitRing(): Float64Array {
  const ring = new Float64Array(ORBIT_STEPS * 2);
  for (let step = 0; step < ORBIT_STEPS; step++) {
    const angle = (2 * Math.PI * step) / ORBIT_STEPS;
    ring[step * 2] = TARGET_X_LDU + ORBIT_RADIUS_LDU * Math.cos(angle);
    ring[step * 2 + 1] = TARGET_Z_LDU + ORBIT_RADIUS_LDU * Math.sin(angle);
  }
  return ring;
}

function orbitFrames(): () => void {
  const backend = new ThreeSceneBackend();
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  backend["renderer"] = stubRenderer();
  const view = lookingAtTarget(TARGET_X_LDU, TARGET_Z_LDU + 1);
  backend.setView(view);
  const ring = orbitRing();
  const stats = frameStats();
  let step = 0;
  return () => {
    step = step + 1 === ORBIT_STEPS ? 0 : step + 1;
    view[VIEW_EYE_X] = ring[step * 2] ?? 0;
    view[VIEW_EYE_Z] = ring[step * 2 + 1] ?? 0;
    backend.setView(view);
    backend.renderFrame(stats);
  };
}

it.each<Zoom>(["zooming every frame", "at a fixed zoom"])(
  "draws the 2D plan without allocating a byte, young or old, in any window of frames %s, even when V8 inlines nothing",
  (zoom) => {
    const windows = allocationWindows(planFrames(zoom), WINDOWS);

    expect(windows).toEqual(Array.from({ length: WINDOWS.windows }, () => NOTHING_ALLOCATED));
  },
);

it("orbits the 3D view with shadows off, its eye at fractional LDU inside the render origin's chunk, without allocating a byte, young or old, in any window of frames, even when V8 inlines nothing", () => {
  const windows = allocationWindows(orbitFrames(), WINDOWS);

  expect(windows).toEqual(Array.from({ length: WINDOWS.windows }, () => NOTHING_ALLOCATED));
});
