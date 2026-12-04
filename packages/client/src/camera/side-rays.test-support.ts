import {
  RAY_FLOATS,
  SCENE_BACKEND,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  writePerspectiveView,
} from "@brr/render";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { youngAllocatedBy, type YoungAllocation } from "../edit/young-allocation.test-support.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const SIDE_RAY_NDC = 0.1;
const OTHER_SIDE_RAY_NDC = -0.1;
const ABOVE_CENTRE_NDC = 0.05;
const PLAN_HALF_HEIGHT_LDU = 2750.5;
const WARM_UP_RAYS = 100_000;
const MEASURED_RAYS = 100_000;

function perRay({ bytes, collections }: YoungAllocation) {
  return { bytesPerRay: Math.round(bytes / MEASURED_RAYS), collections };
}

export function sideRaysAllocation() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const backend = container.get(SCENE_BACKEND);
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  const ray = new Float64Array(RAY_FLOATS);
  const castSideRays = (rays: number): void => {
    for (let cast = 0; cast < rays; cast += 2) {
      backend.rayThrough(SIDE_RAY_NDC, ABOVE_CENTRE_NDC, ray);
      backend.rayThrough(OTHER_SIDE_RAY_NDC, ABOVE_CENTRE_NDC, ray);
    }
  };
  const measured = (): YoungAllocation => {
    castSideRays(WARM_UP_RAYS);
    return youngAllocatedBy(() => castSideRays(MEASURED_RAYS));
  };
  const view = writePerspectiveView(
    new Float64Array(VIEW_FLOATS),
    70_000.25,
    1800.5,
    -33_000.75,
    69_500.5,
    0,
    -32_400.25,
  );
  backend.setView(view);
  const perspective = measured();
  view[VIEW_PLAN_HALF_HEIGHT] = PLAN_HALF_HEIGHT_LDU;
  backend.setView(view);
  const plan = measured();
  return { perspective: perRay(perspective), plan: perRay(plan) };
}
