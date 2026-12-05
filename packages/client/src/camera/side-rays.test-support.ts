import {
  RAY_FLOATS,
  RAY_NDC_FLOATS,
  RAY_NDC_X,
  RAY_NDC_Y,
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
const MEASURED_WINDOWS = 5;

function ndcOf(ndcX: number, ndcY: number): Float64Array {
  const ndc = new Float64Array(RAY_NDC_FLOATS);
  ndc[RAY_NDC_X] = ndcX;
  ndc[RAY_NDC_Y] = ndcY;
  return ndc;
}

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

function measured(cast: (rays: number) => void): YoungAllocation {
  cast(WARM_UP_RAYS);
  const windows: YoungAllocation[] = [];
  for (let window = 0; window < MEASURED_WINDOWS; window++) {
    windows.push(youngAllocatedBy(() => cast(MEASURED_RAYS)));
  }
  return {
    bytes: median(windows.map(({ bytes }) => bytes)),
    collections: median(windows.map(({ collections }) => collections)),
  };
}

function perRay({ bytes, collections }: YoungAllocation) {
  return { bytesPerRay: Math.round(bytes / MEASURED_RAYS), collections };
}

export function sideRaysAllocation() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const backend = container.get(SCENE_BACKEND);
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  const ray = new Float64Array(RAY_FLOATS);
  const sideNdc = ndcOf(SIDE_RAY_NDC, ABOVE_CENTRE_NDC);
  const otherSideNdc = ndcOf(OTHER_SIDE_RAY_NDC, ABOVE_CENTRE_NDC);
  const castThroughNumbers = (rays: number): void => {
    for (let cast = 0; cast < rays; cast += 2) {
      backend.rayThrough(SIDE_RAY_NDC, ABOVE_CENTRE_NDC, ray);
      backend.rayThrough(OTHER_SIDE_RAY_NDC, ABOVE_CENTRE_NDC, ray);
    }
  };
  const castThroughNdcArrays = (rays: number): void => {
    for (let cast = 0; cast < rays; cast += 2) {
      backend.rayThroughNdc(sideNdc, ray);
      backend.rayThroughNdc(otherSideNdc, ray);
    }
  };
  const bothWays = () => ({
    numbers: perRay(measured(castThroughNumbers)),
    ndcArray: perRay(measured(castThroughNdcArrays)),
  });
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
  const perspective = bothWays();
  view[VIEW_PLAN_HALF_HEIGHT] = PLAN_HALF_HEIGHT_LDU;
  backend.setView(view);
  const plan = bothWays();
  return { perspective, plan };
}
