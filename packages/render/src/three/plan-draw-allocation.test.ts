import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import type { WebGPURenderer } from "three/webgpu";
import { expect, it } from "vitest";
import { VIEW_FLOATS, VIEW_PLAN_HALF_HEIGHT, writePerspectiveView } from "../scene-backend.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const NEARER_HALF_HEIGHT_LDU = 2750.5;
const FARTHER_HALF_HEIGHT_LDU = 2810.25;
const FRAMES_PER_WINDOW = 1_000;
const WARM_WINDOWS = 8;
const MEASURED_WINDOWS = 5;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };

type Zoom = "zooming every frame" | "at a fixed zoom";

function stubRenderer(): WebGPURenderer {
  return {
    shadowMap: { enabled: false },
    info: { reset: () => undefined, render: { drawCalls: 0, triangles: 0 } },
    render: () => undefined,
  } as unknown as WebGPURenderer;
}

function planBackend(): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  const plan = writePerspectiveView(
    new Float64Array(VIEW_FLOATS),
    1234.5,
    40_000,
    -987.25,
    1234.5,
    0,
    -986.25,
  );
  plan[VIEW_PLAN_HALF_HEIGHT] = NEARER_HALF_HEIGHT_LDU;
  backend.setView(plan);
  return backend;
}

function planFrames(zoom: Zoom): () => void {
  const backend = planBackend();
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

it.each<Zoom>(["zooming every frame", "at a fixed zoom"])(
  "draws the 2D plan without allocating a byte, young or old, in any window of frames %s, even when V8 inlines nothing",
  (zoom) => {
    const windows = allocationWindows(planFrames(zoom), {
      windowCalls: FRAMES_PER_WINDOW,
      warmWindows: WARM_WINDOWS,
      windows: MEASURED_WINDOWS,
    });

    expect(windows).toEqual(Array.from({ length: MEASURED_WINDOWS }, () => NOTHING_ALLOCATED));
  },
);
