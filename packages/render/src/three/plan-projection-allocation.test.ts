import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { expect, it } from "vitest";
import { VIEW_FLOATS, VIEW_PLAN_HALF_HEIGHT, writePerspectiveView } from "../scene-backend.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const NEARER_HALF_HEIGHT_LDU = 2750.5;
const FARTHER_HALF_HEIGHT_LDU = 2810.25;
const ZOOMS_PER_RUN = 2;
const WARM_UP_WINDOWS = 2;
const MEASURED_ZOOMS = 100_000;

function perZoom({ young, old, collections }: HeapAllocation) {
  return {
    youngPerZoom: Math.round(young / MEASURED_ZOOMS),
    oldPerZoom: Math.round(old / MEASURED_ZOOMS),
    collections,
  };
}

it("fits the 2D plan camera's projection to each new half height without allocating in either generation once warm even when V8 inlines nothing", () => {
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
  const shown: Float64Array = backend["view"];
  const zoomOutAndBack = (): void => {
    shown[VIEW_PLAN_HALF_HEIGHT] = FARTHER_HALF_HEIGHT_LDU;
    backend["fitOrthographic"]();
    shown[VIEW_PLAN_HALF_HEIGHT] = NEARER_HALF_HEIGHT_LDU;
    backend["fitOrthographic"]();
  };

  const windows = allocationWindows(zoomOutAndBack, {
    windowCalls: MEASURED_ZOOMS / ZOOMS_PER_RUN,
    warmWindows: WARM_UP_WINDOWS,
    windows: 1,
  });

  expect(windows.map(perZoom)).toEqual([{ youngPerZoom: 0, oldPerZoom: 0, collections: 0 }]);
});
