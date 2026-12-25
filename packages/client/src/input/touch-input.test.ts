import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterAll, expect, it } from "vitest";
import { EditorCamera } from "../camera/editor-camera.ts";
import {
  TWO_FINGER_FROM_NDC_X,
  TWO_FINGER_FROM_NDC_Y,
  TWO_FINGER_SPREAD_RATIO,
  TWO_FINGER_TO_NDC_X,
  TWO_FINGER_TO_NDC_Y,
} from "../camera/view-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR, HOTBAR, OUTCOMES, PLAN_SERVICE, SHOWCASE, TRAIN_PLAY } from "../tokens.ts";
import { InputController } from "./input-controller.ts";

const useTestEngine = await preloadedLayoutEngine();

const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const VIEW = { left: 0, top: 0, right: WIDTH_PX, bottom: HEIGHT_PX };
const FIRST = 7;
const SECOND = 9;
const WARM_UP_MOVES = 100_000;
const MEASURED_MOVES = 2_000_000;
const SWEEP_STEPS = 240;
const SWEEP_STEP_PX = 0.5;
const SETTLE_MS = 50;

interface Finger {
  pointerId: number;
  touch: boolean;
  button: number;
  clientX: number;
  clientY: number;
  ndcX: number;
  ndcY: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  timeStampMs: number;
  readonly view: typeof VIEW;
}

class TotallingCamera extends EditorCamera {
  pans = 0;
  pinches = 0;
  panTravel = 0;
  zoom = 1;

  override twoFingerMoveAbout(move: Float64Array): void {
    this.pans++;
    this.panTravel +=
      Math.abs((move[TWO_FINGER_TO_NDC_X] ?? 0) - (move[TWO_FINGER_FROM_NDC_X] ?? 0)) +
      Math.abs((move[TWO_FINGER_TO_NDC_Y] ?? 0) - (move[TWO_FINGER_FROM_NDC_Y] ?? 0));
    const spreadRatio = move[TWO_FINGER_SPREAD_RATIO] ?? 0;
    if (!(spreadRatio > 0)) return;
    this.pinches++;
    this.zoom *= spreadRatio;
  }
}

const collectionsStartedAt: number[] = [];
const observer = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) collectionsStartedAt.push(entry.startTime);
});
observer.observe({ entryTypes: ["gc"] });
afterAll(() => observer.disconnect());

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function place(finger: Finger, pointerId: number, clientX: number, clientY: number): Finger {
  finger.pointerId = pointerId;
  finger.clientX = clientX;
  finger.clientY = clientY;
  finger.ndcX = (clientX / WIDTH_PX) * 2 - 1;
  finger.ndcY = 1 - (clientY / HEIGHT_PX) * 2;
  return finger;
}

it("runs two-finger pinches and pans through the input controller without allocating: the touch starts undecided and reads as a pinch, then after warm-up a long run of moves collects no garbage, and every one of them pans and zooms the camera", async () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  const camera = new TotallingCamera(container.get(SCENE_BACKEND), container.get(PLAN_SERVICE));
  const input = new InputController(
    container.get(EDITOR),
    camera,
    container.get(TRAIN_PLAY),
    container.get(HOTBAR),
    container.get(SHOWCASE),
    container.get(OUTCOMES),
  );
  const finger: Finger = {
    pointerId: FIRST,
    touch: true,
    button: 0,
    clientX: 0,
    clientY: 0,
    ndcX: 0,
    ndcY: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: VIEW,
  };
  const moves = new Float64Array(2 * SWEEP_STEPS * 2);
  for (let step = 0; step < 2 * SWEEP_STEPS; step++) {
    const offset = Math.floor(step / 2) * SWEEP_STEP_PX;
    moves[2 * step] = step % 2 === 0 ? 540 - offset : 740 + offset;
    moves[2 * step + 1] = step % 2 === 0 ? 360 + offset / 3 : 380 - offset / 5;
  }
  const run = (count: number): void => {
    for (let move = 0; move < count; move++) {
      const step = move % (2 * SWEEP_STEPS);
      const id = step % 2 === 0 ? FIRST : SECOND;
      input.pointerMove(place(finger, id, moves[2 * step] ?? 0, moves[2 * step + 1] ?? 0));
    }
  };
  input.pointerDown(place(finger, FIRST, 540, 360));
  input.pointerDown(place(finger, SECOND, 740, 380));
  const holding = input.snapshot().drag;

  run(WARM_UP_MOVES);
  const gesture = input.snapshot().drag;
  await settle();
  const pansBefore = camera.pans;
  const pinchesBefore = camera.pinches;
  const started = performance.now();
  run(MEASURED_MOVES);
  const finished = performance.now();
  await settle();
  input.pointerUp(place(finger, SECOND, 740, 380), false);
  input.pointerUp(place(finger, FIRST, 540, 360), false);

  expect({
    holding,
    gesture,
    collections: collectionsStartedAt.filter((at) => at >= started && at <= finished).length,
    pans: camera.pans - pansBefore,
    pinches: camera.pinches - pinchesBefore,
    panned: camera.panTravel > 0,
    zoomed: camera.zoom !== 1,
    released: input.snapshot().drag,
  }).toEqual({
    holding: "two-fingers",
    gesture: "pinch",
    collections: 0,
    pans: MEASURED_MOVES,
    pinches: MEASURED_MOVES,
    panned: true,
    zoomed: true,
    released: null,
  });
});
