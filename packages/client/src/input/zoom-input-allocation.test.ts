import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { CHUNK_LDU } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { EditorCamera, type WheelInput } from "../camera/editor-camera.ts";
import type { CameraTarget } from "../camera/view-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import {
  EDITOR,
  HOTBAR,
  OUTCOMES,
  PLAN_SERVICE,
  SHOWCASE,
  TABLE_GROUND,
  TRAIN_PLAY,
  VIEW_PREFERENCES_STORE,
} from "../tokens.ts";
import { InputController } from "./input-controller.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const MOUSE_NOTCH_PX = 100;
const FRAME_MS = 16;
const SURFACE_HEIGHT_LDU = 24;
const PINCH_IN = 1.01;
const PINCH_OUT = 1 / PINCH_IN;
const FIRST_FINGER = 7;
const SECOND_FINGER = 9;
const FINGERS_APART_PX = 200;
const SPREAD_PX = 10;
const ROOMS = 12;
const ROOM_MM = 2400;
const ROOM_SPACING_CHUNKS = 6;
const INPUTS_PER_WINDOW = 8_192;
const WHEEL_EVENT_TIME_MS = 1_000;
const WARM_WINDOWS = 10;
const WINDOWS = 20;
const NOTCHES_PER_RUN = 2;
const PINCHES_PER_RUN = 2;
const FINGER_MOVES_PER_RUN = 4;
const VIEW_DIGITS = 6;

const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

interface Finger {
  readonly pointerId: number;
  readonly touch: boolean;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly ndcX: number;
  readonly ndcY: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly timeStampMs: number;
  readonly view: { left: number; top: number; right: number; bottom: number };
}

class NoView implements CameraTarget {
  setView(): void {}
}

const VIEW = { left: 0, top: 0, right: WIDTH_PX, bottom: HEIGHT_PX };
const LAYOUT_MIDDLE_X = (ROOMS * ROOM_SPACING_CHUNKS * CHUNK_LDU) / 2;
const SURFACE = Float64Array.of(LAYOUT_MIDDLE_X, SURFACE_HEIGHT_LDU, 0);

function finger(pointerId: number, clientX: number): Finger {
  return {
    pointerId,
    touch: true,
    button: 0,
    clientX,
    clientY: HEIGHT_PX / 2,
    ndcX: (clientX / WIDTH_PX) * 2 - 1,
    ndcY: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: VIEW,
  };
}

const FIRST_LANDED = finger(FIRST_FINGER, WIDTH_PX / 2 - FINGERS_APART_PX / 2);
const SECOND_LANDED = finger(SECOND_FINGER, WIDTH_PX / 2 + FINGERS_APART_PX / 2);
const FIRST_SPREAD = finger(FIRST_FINGER, FIRST_LANDED.clientX - SPREAD_PX);
const SECOND_SPREAD = finger(SECOND_FINGER, SECOND_LANDED.clientX + SPREAD_PX);

function wheelOf(deltaY: number): WheelInput {
  return {
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    eventTimeMs: WHEEL_EVENT_TIME_MS,
    ndcX: 0,
    ndcY: 0,
  };
}

const WHEEL_OUT = wheelOf(MOUSE_NOTCH_PX);
const WHEEL_IN = wheelOf(-MOUSE_NOTCH_PX);

function windowsOf(inputsPerRun: number, run: () => void): ReadonlyArray<HeapAllocation> {
  return allocationWindows(run, {
    windowCalls: INPUTS_PER_WINDOW / inputsPerRun,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
  });
}

function zoomRig() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const plans = container.get(PLAN_SERVICE);
  for (let room = 0; room < ROOMS; room++) {
    plans.createPlan({
      name: `Room ${room + 1}`,
      roomWidthMm: ROOM_MM,
      roomDepthMm: ROOM_MM,
      originChunkX: room * ROOM_SPACING_CHUNKS,
      originChunkZ: 0,
    });
  }
  const camera = new EditorCamera(
    new NoView(),
    plans,
    container.get(TABLE_GROUND),
    container.get(VIEW_PREFERENCES_STORE),
  );
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.lookAt(LAYOUT_MIDDLE_X, 0, false);
  const input = new InputController(
    container.get(EDITOR),
    camera,
    container.get(TRAIN_PLAY),
    container.get(HOTBAR),
    container.get(SHOWCASE),
    container.get(OUTCOMES),
  );
  return { camera, input, editor: container.get(EDITOR) };
}

it("zooms through the camera and the input controller without allocating once warm, with V8 inlining nothing and compiling on the main thread: on a twelve-room layout, every one of twenty measured windows of wheel notches, each stepped through a camera frame, with or without a surface under the pointer, of pinches, and of two-finger moves through the input controller allocates 0 young and 0 old bytes with no collection, and those two-finger moves, spreading and closing again over nothing, leave the view where it was when the fingers landed", () => {
  const { camera, input, editor } = zoomRig();
  let nowMs = 0;
  const notch = (wheel: WheelInput, surface: Float64Array | null): void => {
    camera.wheel(wheel, surface);
    nowMs += FRAME_MS;
    camera.frame(nowMs);
  };
  camera.frame(nowMs);
  const unzoomed = camera.savedView().distance;
  notch(WHEEL_IN, null);
  const notchZooms = camera.savedView().distance < unzoomed;
  const wheel = windowsOf(NOTCHES_PER_RUN, () => {
    notch(WHEEL_OUT, null);
    notch(WHEEL_IN, null);
  });
  const wheelAboutSurface = windowsOf(NOTCHES_PER_RUN, () => {
    notch(WHEEL_OUT, SURFACE);
    notch(WHEEL_IN, SURFACE);
  });
  const pinch = windowsOf(PINCHES_PER_RUN, () => {
    camera.pinch(PINCH_OUT, 0, 0, null);
    camera.pinch(PINCH_IN, 0, 0, null);
  });
  const fingersOverNothing = !editor.surfaceAt(
    (FIRST_LANDED.ndcX + SECOND_LANDED.ndcX) / 2,
    (FIRST_LANDED.ndcY + SECOND_LANDED.ndcY) / 2,
    new Float64Array(3),
  );
  input.pointerDown(FIRST_LANDED);
  input.pointerDown(SECOND_LANDED);
  const landed = camera.savedView();
  const holding = input.snapshot().drag;
  const twoFingerMove = windowsOf(FINGER_MOVES_PER_RUN, () => {
    input.pointerMove(FIRST_SPREAD);
    input.pointerMove(SECOND_SPREAD);
    input.pointerMove(FIRST_LANDED);
    input.pointerMove(SECOND_LANDED);
  });
  const afterFingers = camera.savedView();
  const pinching = input.snapshot().drag;
  input.pointerUp(SECOND_LANDED, false);
  input.pointerUp(FIRST_LANDED, false);
  const viewMovedLdu =
    Math.hypot(afterFingers.targetX - landed.targetX, afterFingers.targetZ - landed.targetZ) +
    Math.abs(afterFingers.distance - landed.distance);

  expect(viewMovedLdu).toBeCloseTo(0, VIEW_DIGITS);
  expect({
    notchZooms,
    fingersOverNothing,
    holding,
    pinching,
    released: input.snapshot().drag,
    wheel,
    wheelAboutSurface,
    pinch,
    twoFingerMove,
  }).toEqual({
    notchZooms: true,
    fingersOverNothing: true,
    holding: "two-fingers",
    pinching: "pinch",
    released: null,
    wheel: ALLOCATES_NOTHING,
    wheelAboutSurface: ALLOCATES_NOTHING,
    pinch: ALLOCATES_NOTHING,
    twoFingerMove: ALLOCATES_NOTHING,
  });
}, 300_000);
