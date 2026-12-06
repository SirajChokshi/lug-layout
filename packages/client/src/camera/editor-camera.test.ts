import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import { boxInContext, type WheelInput } from "./editor-camera.ts";
import { ViewRecordingBackend } from "./view-recording-backend.test-support.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 800;
const SLOW_FRAME_MS = 1_000;
const FLICK_STEPS_PX: ReadonlyArray<number> = [2, 5, 9, 14, 20, 28, 36, 30, 22, 15, 9, 4];
const MOUSE_NOTCH_PX = 100;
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

function editorCamera() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(SCENE_BACKEND).toConstantValue(new ViewRecordingBackend());
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  return camera;
}

function verticalScroll(deltaY: number, eventTimeMs: number): WheelInput {
  return {
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey: false,
    altKey: false,
    eventTimeMs,
    ndcX: 0,
    ndcY: 0,
  };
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
    camera.wheel(verticalScroll(deltaY, nowMs));
  }
  nextFrame();
  const flicked = camera.savedView();

  for (let frame = 0; frame < IDLE_FRAMES; frame++) nextFrame();
  camera.wheel(verticalScroll(MOUSE_NOTCH_PX, nowMs));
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
    camera.wheel(verticalScroll(TRACKPAD_STEP_PX, SWIPE_START_MS + event * EVENT_GAP_MS));
    nextFrame();
  }
  const swiped = camera.savedView();

  for (let frame = 0; frame < IDLE_FRAMES; frame++) nextFrame();
  const handled = vi
    .spyOn(performance, "now")
    .mockReturnValue(SWIPE_START_MS + SWIPE_EVENTS * EVENT_GAP_MS + HAND_OVER_MS);
  for (let notch = 0; notch < MOUSE_NOTCHES; notch++) {
    camera.wheel(verticalScroll(MOUSE_NOTCH_PX, UNKNOWN_EVENT_TIME_MS));
  }
  handled.mockRestore();
  for (let frame = 0; frame < GLIDE_FRAMES; frame++) nextFrame();
  const notched = camera.savedView();

  expect(notched.distance).toBeGreaterThan(swiped.distance);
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
