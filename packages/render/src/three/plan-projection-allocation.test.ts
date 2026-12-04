import { setFlagsFromString } from "node:v8";
import { afterAll, beforeAll, expect, it } from "vitest";
import { VIEW_FLOATS, VIEW_PLAN_HALF_HEIGHT, writePerspectiveView } from "../scene-backend.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const NEARER_HALF_HEIGHT_LDU = 2750.5;
const FARTHER_HALF_HEIGHT_LDU = 2810.25;
const WARM_UP_ZOOMS = 100_000;
const MEASURED_ZOOMS = 100_000;

beforeAll(() => {
  setFlagsFromString("--no-turbo-inlining --no-maglev-inlining");
});

afterAll(() => {
  setFlagsFromString("--turbo-inlining --maglev-inlining");
});

it("fits the 2D plan camera's projection to each new half height without allocating once warm even when V8 inlines nothing", () => {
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
  const zoom = (zooms: number): void => {
    for (let fit = 0; fit < zooms; fit += 2) {
      shown[VIEW_PLAN_HALF_HEIGHT] = FARTHER_HALF_HEIGHT_LDU;
      backend["fitOrthographic"]();
      shown[VIEW_PLAN_HALF_HEIGHT] = NEARER_HALF_HEIGHT_LDU;
      backend["fitOrthographic"]();
    }
  };
  zoom(WARM_UP_ZOOMS);
  const { bytes, collections } = youngAllocatedBy(() => zoom(MEASURED_ZOOMS));

  expect({ bytesPerZoom: Math.round(bytes / MEASURED_ZOOMS), collections }).toEqual({
    bytesPerZoom: 0,
    collections: 0,
  });
});
