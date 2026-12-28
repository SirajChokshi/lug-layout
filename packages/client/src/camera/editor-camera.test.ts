import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { describe, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import { boxInContext, type ScrollChoice, type WheelInput } from "./editor-camera.ts";
import { ViewRecordingBackend } from "./view-recording-backend.test-support.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 800;
const SLOW_FRAME_MS = 1_000;
const FLICK_STEPS_PX: ReadonlyArray<number> = [2, 5, 9, 14, 20, 28, 36, 30, 22, 15, 9, 4];
const MOUSE_NOTCH_PX = 100;
const DOM_DELTA_LINE = 1;
const IDLE_FRAMES = 3;
const GLIDE_FRAMES = 2;
const DISTANCE_DIGITS = 9;
const TRACKPAD_STEP_PX = 3.5;
const SWIPE_EVENTS = 24;
const EVENT_GAP_MS = 16;
const SWIPE_START_MS = 1_000;
const HAND_OVER_MS = 1_000;
const MOUSE_NOTCHES = 3;
const UNKNOWN_EVENT_TIME_MS = 0;
const SETTLED_MS = 5_000;
const FRAME_MS = 16;
const ONE_ZOOM_STEP = Math.exp(-0.35);
const RAISED_TARGET_LDU = 240;

function editorCamera() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(SCENE_BACKEND).toConstantValue(new ViewRecordingBackend());
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  return camera;
}

function verticalScroll(deltaY: number, eventTimeMs: number): WheelInput {
  return wheel({ deltaY, eventTimeMs });
}

it("keeps a fast straight two-finger flick panning when the editor draws a frame a second and gets one wheel event a frame, and zooms on a mouse notch after three idle frames", () => {
  const camera = editorCamera();
  let nowMs = 0;
  const nextFrame = (): void => {
    nowMs += SLOW_FRAME_MS;
    camera.frame(nowMs);
  };
  nextFrame();
  const start = camera.savedView();

  for (const deltaY of FLICK_STEPS_PX) {
    nextFrame();
    camera.wheel(verticalScroll(deltaY, nowMs), null);
  }
  nextFrame();
  const flicked = camera.savedView();

  for (let frame = 0; frame < IDLE_FRAMES; frame++) nextFrame();
  camera.wheel(verticalScroll(MOUSE_NOTCH_PX, nowMs), null);
  for (let frame = 0; frame < GLIDE_FRAMES; frame++) nextFrame();
  const notched = camera.savedView();

  expect(flicked.distance).toBeCloseTo(start.distance, DISTANCE_DIGITS);
  expect(
    Math.hypot(flicked.targetX - start.targetX, flicked.targetZ - start.targetZ),
  ).toBeGreaterThan(0);
  expect(notched.distance).toBeGreaterThan(flicked.distance);
});

it("zooms on mouse notches after a swipe when the browser hands them an event time of zero, timing each such notch when it's handled", () => {
  const camera = editorCamera();
  let nowMs = 0;
  const nextFrame = (): void => {
    nowMs += SLOW_FRAME_MS;
    camera.frame(nowMs);
  };
  nextFrame();
  for (let event = 0; event < SWIPE_EVENTS; event++) {
    camera.wheel(verticalScroll(TRACKPAD_STEP_PX, SWIPE_START_MS + event * EVENT_GAP_MS), null);
    nextFrame();
  }
  const swiped = camera.savedView();

  for (let frame = 0; frame < IDLE_FRAMES; frame++) nextFrame();
  const handled = vi
    .spyOn(performance, "now")
    .mockReturnValue(SWIPE_START_MS + SWIPE_EVENTS * EVENT_GAP_MS + HAND_OVER_MS);
  for (let notch = 0; notch < MOUSE_NOTCHES; notch++) {
    camera.wheel(verticalScroll(MOUSE_NOTCH_PX, UNKNOWN_EVENT_TIME_MS), null);
  }
  handled.mockRestore();
  for (let frame = 0; frame < GLIDE_FRAMES; frame++) nextFrame();
  const notched = camera.savedView();

  expect(notched.distance).toBeGreaterThan(swiped.distance);
});

function services() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const backend = container.get(SCENE_BACKEND);
  backend.resize(WIDTH_PX, HEIGHT_PX);
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.frame(0);
  camera.frame(SETTLED_MS);
  return { camera, backend };
}

function wheel(patch: Partial<WheelInput>): WheelInput {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    eventTimeMs: UNKNOWN_EVENT_TIME_MS,
    ndcX: 0,
    ndcY: 0,
    ...patch,
  };
}

function settle(camera: { frame(nowMs: number): void }): void {
  for (let ms = SETTLED_MS; ms <= SETTLED_MS * 2; ms += FRAME_MS) camera.frame(ms);
}

describe("the editor camera's wheel", () => {
  it("with Scroll set to Zoom, a diagonal scroll keeps zooming and Scroll stays as chosen", () => {
    const { camera } = services();
    camera.setScroll("zoom");
    const before = camera.savedView();
    for (let event = 0; event < 10; event++) {
      camera.wheel(wheel({ deltaX: 1, deltaY: 12, ndcX: 0.1, ndcY: -0.1 }), null);
    }
    settle(camera);
    const after = camera.savedView();
    expect({
      scroll: camera.snapshot().scroll,
      zoomedOut: after.distance > before.distance,
    }).toEqual({ scroll: "zoom", zoomedOut: true });
  });

  it("orbits on Alt and scroll whatever Scroll is set to: a mouse notch in Auto, a scroll in Zoom and a scroll in Pan, each keeping the distance", () => {
    const { camera } = services();
    const start = camera.savedView();
    camera.wheel(wheel({ deltaY: MOUSE_NOTCH_PX, altKey: true }), null);
    const altNotch = camera.savedView();
    camera.setScroll("zoom");
    camera.wheel(wheel({ deltaY: 12, altKey: true }), null);
    const altZooming = camera.savedView();
    camera.setScroll("pan");
    camera.wheel(wheel({ deltaX: 12, altKey: true }), null);
    const altPanning = camera.savedView();

    expect({
      notchTilts: altNotch.pitch !== start.pitch,
      zoomingTilts: altZooming.pitch !== altNotch.pitch,
      panningTurns: altPanning.yaw !== altZooming.yaw,
      distanceKept: [altNotch, altZooming, altPanning].every(
        (view) => view.distance === start.distance,
      ),
    }).toEqual({ notchTilts: true, zoomingTilts: true, panningTurns: true, distanceKept: true });
  });

  it.each<ScrollChoice>(["auto", "zoom", "pan"])(
    "pans on Shift and scroll with Scroll set to %s, for a mouse notch sent sideways, up or down, or in lines",
    (scroll) => {
      const { camera } = services();
      camera.setScroll(scroll);
      for (const notch of [
        { deltaX: MOUSE_NOTCH_PX },
        { deltaY: -MOUSE_NOTCH_PX },
        { deltaX: 3, deltaMode: DOM_DELTA_LINE },
      ]) {
        const before = camera.savedView();
        camera.wheel(wheel({ ...notch, shiftKey: true }), null);
        settle(camera);
        const after = camera.savedView();
        expect({
          distanceKept: after.distance === before.distance,
          moved: after.targetX !== before.targetX || after.targetZ !== before.targetZ,
        }).toEqual({ distanceKept: true, moved: true });
      }
      camera.setScroll("auto");
    },
  );

  it("zooms toward the surface it's given, which stays where it was on screen", () => {
    const { camera, backend } = services();
    const facade = new Float64Array([180, 260, -140]);
    const onScreen = (): ReadonlyArray<number> => {
      camera.frame(SETTLED_MS);
      const ndc = new Float64Array(2);
      backend.projectToNdc(facade[0] ?? 0, facade[1] ?? 0, facade[2] ?? 0, ndc, 0);
      return [...ndc];
    };
    const before = onScreen();
    camera.wheel(
      wheel({ deltaY: -MOUSE_NOTCH_PX, ctrlKey: true, ndcX: before[0] ?? 0, ndcY: before[1] ?? 0 }),
      facade,
    );
    const after = onScreen();

    expect(after[0]).toBeCloseTo(before[0] ?? Number.NaN, 6);
    expect(after[1]).toBeCloseTo(before[1] ?? Number.NaN, 6);
  });

  it("zooms one step at most for a Ctrl+wheel mouse notch, as for a pinch", () => {
    const { camera } = services();
    const before = camera.savedView().distance;
    camera.wheel(wheel({ deltaY: -MOUSE_NOTCH_PX, ctrlKey: true }), null);
    expect(camera.savedView().distance / before).toBeCloseTo(ONE_ZOOM_STEP, 9);
  });
});

it("puts a box in context: three times its plan span, centred on it, at its own heights", () => {
  expect(boxInContext({ minX: 100, minY: -8, minZ: 200, maxX: 740, maxY: 24, maxZ: 520 })).toEqual({
    minX: -540,
    minY: -8,
    minZ: -120,
    maxX: 1380,
    maxY: 24,
    maxZ: 840,
  });
});

it("brings a low 3D view back to the opening pitch on Fit all, keeping its heading, and leaves a readable pitch and Frame selection's angle alone", () => {
  const camera = editorCamera();
  let nowMs = 0;
  const settled = () => {
    camera.frame(nowMs);
    nowMs += SETTLED_MS;
    camera.frame(nowMs);
    return camera.savedView();
  };
  const opening = settled().pitch;
  camera.orbit(300, -400);
  const low = settled();
  camera.fitAll();
  const fitted = settled();
  camera.orbit(0, 120);
  const high = settled();
  camera.fitAll();
  const keptHigh = settled();
  camera.orbit(0, -400);
  const lowAgain = settled();
  camera.focus({ minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 0, maxZ: 640 });
  const focused = settled();
  camera.placeView({ ...lowAgain, targetY: RAISED_TARGET_LDU });
  camera.setMode("plan");
  const plan = settled();
  const rememberedAbove = camera.captureView().orbitTargetY;
  camera.fitAll();
  const fittedPlan = settled();
  const remembered = camera.captureView().orbitTargetY;
  camera.setMode("orbit");
  const backIn3d = settled();

  expect({
    lowIsBelowReadable: low.pitch < 0.5,
    fitted: fitted.pitch,
    headingKept: fitted.yaw === low.yaw,
    keptHigh: keptHigh.pitch === high.pitch,
    focusKeptLow: focused.pitch === lowAgain.pitch,
    rememberedAbove,
    planStaysFlat: fittedPlan.pitch === plan.pitch,
    remembered,
    backIn3d: backIn3d.pitch,
  }).toEqual({
    lowIsBelowReadable: true,
    fitted: opening,
    headingKept: true,
    keptHigh: true,
    focusKeptLow: true,
    rememberedAbove: RAISED_TARGET_LDU,
    planStaysFlat: true,
    remembered: 0,
    backIn3d: opening,
  });
});

it("with reduced motion on, Frame selection shows its view on the very next frame, the same view the glide ends on", () => {
  const box = { minX: 1_280, minY: 0, minZ: -6_400, maxX: 9_600, maxY: 480, maxZ: -2_560 };
  const shown = (reduced: boolean) => {
    const camera = editorCamera();
    camera.frame(0);
    camera.frame(SETTLED_MS);
    camera.setReducedMotion(reduced);
    camera.focus(box);
    camera.frame(SETTLED_MS + FRAME_MS);
    const nextFrame = camera.savedView();
    const settledAtOnce = camera.glideSettled();
    camera.frame(SETTLED_MS * 2);
    return { nextFrame, settledAtOnce, landed: camera.savedView() };
  };

  const glided = shown(false);
  const jumped = shown(true);

  expect({ settledAtOnce: glided.settledAtOnce, moving: glided.nextFrame }).not.toEqual({
    settledAtOnce: true,
    moving: glided.landed,
  });
  expect({ settledAtOnce: jumped.settledAtOnce, nextFrame: jumped.nextFrame }).toEqual({
    settledAtOnce: true,
    nextFrame: glided.landed,
  });
});

it("switches between 3D and the 2D plan on the next frame and restores the previous 3D view", () => {
  const camera = editorCamera();
  camera.frame(0);
  camera.frame(SETTLED_MS);
  camera.orbit(100, 20);
  camera.frame(SETTLED_MS + FRAME_MS);
  const original = camera.savedView();

  camera.setMode("plan");
  camera.frame(SETTLED_MS + 2 * FRAME_MS);
  const plan = camera.savedView();
  expect(camera.glideSettled()).toBe(true);
  expect(camera.planLduPerPx()).not.toBeNull();
  expect(plan.pitch).toBeCloseTo(Math.PI / 2, 5);
  expect({ x: plan.targetX, z: plan.targetZ, distance: plan.distance }).toEqual({
    x: original.targetX,
    z: original.targetZ,
    distance: original.distance,
  });

  camera.setMode("orbit");
  camera.frame(SETTLED_MS + 3 * FRAME_MS);
  expect(camera.glideSettled()).toBe(true);
  expect(camera.planLduPerPx()).toBeNull();
  expect(camera.savedView()).toEqual(original);
});
