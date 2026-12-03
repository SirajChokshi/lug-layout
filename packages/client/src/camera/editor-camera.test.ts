import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import type { WheelInput } from "./editor-camera.ts";
import { ViewRecordingBackend } from "./view-recording-backend.test-support.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 800;
const SLOW_FRAME_MS = 1_000;
const FLICK_STEPS_PX: ReadonlyArray<number> = [2, 5, 9, 14, 20, 28, 36, 30, 22, 15, 9, 4];
const MOUSE_NOTCH_PX = 100;
const IDLE_FRAMES = 3;
const GLIDE_FRAMES = 2;
const DISTANCE_DIGITS = 9;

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
