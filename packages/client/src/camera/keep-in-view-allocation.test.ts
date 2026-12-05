import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { FOLLOW_VIEW_SHARE } from "../play/play-camera.ts";
import { EDITOR_CAMERA } from "../tokens.ts";

const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const WIDTH_PX = 1600;
const HEIGHT_PX = 900;
const FRAME_MS = 16;
const PLAN_TWEEN_FRAMES = 250;
const WINDOW_FRAMES = 20_000;
const MAX_WARM_UP_WINDOWS = 30;
const MEASURED_WINDOWS = 5;
const TRAIN_X_LDU = 1_250;
const TRAIN_Z_LDU = -730;
const RAIL_TOP_Y_LDU = 16;
const SWAY_FRAMES = 240;
const SWAY_STEP_LDU = 2;

interface FollowWindows {
  readonly warmedUp: boolean;
  readonly bytesPerCall: ReadonlyArray<number>;
  readonly recentred: boolean;
}

function allocationGc(): () => void {
  const collect = globalThis.gc;
  const missing = INLINING_OFF.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function followedCamera(mode: "orbit" | "plan") {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.lookAt(TRAIN_X_LDU, TRAIN_Z_LDU, false);
  let frame = 0;
  camera.frame(frame * FRAME_MS);
  if (mode === "plan") {
    camera.setMode("plan");
    for (let tween = 0; tween < PLAN_TWEEN_FRAMES; tween++) camera.frame(++frame * FRAME_MS);
  }
  const follow = (frames: number): void => {
    for (let f = 0; f < frames; f++) {
      frame++;
      const sway = ((frame % SWAY_FRAMES) - SWAY_FRAMES / 2) * SWAY_STEP_LDU;
      camera.frame(frame * FRAME_MS);
      camera.keepInView(TRAIN_X_LDU + sway, RAIL_TOP_Y_LDU, TRAIN_Z_LDU - sway, FOLLOW_VIEW_SHARE);
    }
  };
  return { camera, follow };
}

function followWindows(mode: "orbit" | "plan"): FollowWindows {
  const collect = allocationGc();
  const { camera, follow } = followedCamera(mode);
  const before = camera.savedView();
  const windowBytes = (): number => {
    collect();
    return youngAllocatedBy(() => follow(WINDOW_FRAMES)).bytes;
  };
  let previous = Number.NaN;
  let warmedUp = false;
  for (let window = 0; window < MAX_WARM_UP_WINDOWS && !warmedUp; window++) {
    const bytes = windowBytes();
    warmedUp = bytes === previous;
    previous = bytes;
  }
  const bytesPerCall: number[] = [];
  for (let window = 0; window < MEASURED_WINDOWS; window++) {
    bytesPerCall.push(Math.round(windowBytes() / WINDOW_FRAMES));
  }
  const after = camera.savedView();
  return {
    warmedUp,
    bytesPerCall,
    recentred: after.targetX !== before.targetX || after.targetZ !== before.targetZ,
  };
}

it("keeps a followed train in view every frame without allocating, in 3D and the 2D plan, even when V8 inlines nothing", () => {
  const settled: FollowWindows = {
    warmedUp: true,
    bytesPerCall: Array.from({ length: MEASURED_WINDOWS }, () => 0),
    recentred: false,
  };
  expect({ orbit: followWindows("orbit"), plan: followWindows("plan") }).toEqual({
    orbit: settled,
    plan: settled,
  });
}, 300_000);
