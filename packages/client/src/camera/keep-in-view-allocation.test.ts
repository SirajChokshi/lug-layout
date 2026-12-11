import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { FOLLOW_VIEW_SHARE } from "../play/play-camera.ts";
import { EDITOR_CAMERA } from "../tokens.ts";

const WIDTH_PX = 1600;
const HEIGHT_PX = 900;
const FRAME_MS = 16;
const PLAN_TWEEN_FRAMES = 250;
const WINDOW_FRAMES = 30_000;
const WARM_WINDOWS = 1;
const WINDOWS = 5;
const TRAIN_X_LDU = 1_250;
const TRAIN_Z_LDU = -730;
const RAIL_TOP_Y_LDU = 16;
const SWAY_FRAMES = 240;
const SWAY_STEP_LDU = 2;
const FOLLOW_WINDOWS_TIMEOUT_MS = 60_000;
const QUIET: HeapAllocation = { young: 0, old: 0, collections: 0 };

interface FollowedCamera {
  readonly follow: () => void;
  readonly recentred: () => boolean;
}

function followedCamera(mode: "orbit" | "plan"): FollowedCamera {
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
  const framed = camera.savedView();
  return {
    follow: () => {
      frame++;
      const sway = ((frame % SWAY_FRAMES) - SWAY_FRAMES / 2) * SWAY_STEP_LDU;
      camera.frame(frame * FRAME_MS);
      camera.keepInView(TRAIN_X_LDU + sway, RAIL_TOP_Y_LDU, TRAIN_Z_LDU - sway, FOLLOW_VIEW_SHARE);
    },
    recentred: () => {
      const view = camera.savedView();
      return view.targetX !== framed.targetX || view.targetZ !== framed.targetZ;
    },
  };
}

function windowsOf(run: () => void): ReadonlyArray<HeapAllocation> {
  return allocationWindows(run, {
    windowCalls: WINDOW_FRAMES,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
  });
}

describe("Follow's keepInView, counted in both generations after a minor collection, with V8 inlining nothing", () => {
  it(
    "keeps a swaying train in view every frame for exactly the bytes of an empty call in every window, in 3D and the 2D plan, without re-centring",
    () => {
      const orbit = followedCamera("orbit");
      const plan = followedCamera("plan");
      const windows = { orbit: windowsOf(orbit.follow), plan: windowsOf(plan.follow) };

      expect({
        ...windows,
        recentred: { orbit: orbit.recentred(), plan: plan.recentred() },
      }).toEqual({
        orbit: Array.from({ length: WINDOWS }, () => QUIET),
        plan: Array.from({ length: WINDOWS }, () => QUIET),
        recentred: { orbit: false, plan: false },
      });
    },
    FOLLOW_WINDOWS_TIMEOUT_MS,
  );
});
