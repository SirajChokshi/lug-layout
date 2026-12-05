import { CHUNK_LDU } from "@brr/math";
import { Container } from "inversify";
import { GCProfiler, getHeapSpaceStatistics } from "node:v8";
import { expect, it } from "vitest";
import { EditorCamera, type WheelInput } from "../camera/editor-camera.ts";
import { TwoFingerTouch, type TwoFingerCamera } from "../camera/two-finger-touch.ts";
import type { CameraTarget } from "../camera/view-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR, HOTBAR, PLAN_SERVICE, SHOWCASE, TRAIN_PLAY } from "../tokens.ts";
import { InputController } from "./input-controller.ts";

const MEASURING_FLAGS = [
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
];
const YOUNG_SPACES = ["new_space", "new_large_object_space"];
const OLD_SPACES = ["old_space", "large_object_space"];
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
const WINDOW_CALLS = 8_192;
const HEAP_READ_WARM_UPS = 500;
const WARM_UP_WINDOWS = 10;
const MEASURED_WINDOWS = 20;

interface Window {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

const QUIET: Window = { young: 0, old: 0, collections: 0 };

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

class StillCamera implements TwoFingerCamera {
  pan(): void {}
  pinch(): void {}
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
    ndcX: 0,
    ndcY: 0,
  };
}

const WHEEL_OUT = wheelOf(MOUSE_NOTCH_PX);
const WHEEL_IN = wheelOf(-MOUSE_NOTCH_PX);

function collectOrThrow(): NodeJS.GCFunction {
  const collect = globalThis.gc;
  const missing = MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function usedIn(names: ReadonlyArray<string>): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (names.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function warmHeapReads(): void {
  for (let read = 0; read < HEAP_READ_WARM_UPS; read++) {
    usedIn(YOUNG_SPACES);
    usedIn(OLD_SPACES);
  }
}

function bracket(collect: NodeJS.GCFunction, run: () => void): Window {
  collect({ type: "minor" });
  const profiler = new GCProfiler();
  profiler.start();
  const youngBefore = usedIn(YOUNG_SPACES);
  const oldBefore = usedIn(OLD_SPACES);
  run();
  const oldAfter = usedIn(OLD_SPACES);
  const youngAfter = usedIn(YOUNG_SPACES);
  return {
    young: youngAfter - youngBefore,
    old: oldAfter - oldBefore,
    collections: profiler.stop().statistics.length,
  };
}

function nothing(): void {}

function windowOf(collect: NodeJS.GCFunction, window: () => void): Window {
  const empty = bracket(collect, nothing);
  const full = bracket(collect, window);
  return {
    young: full.young - empty.young,
    old: full.old - empty.old,
    collections: full.collections + empty.collections,
  };
}

function windowsOf(collect: NodeJS.GCFunction, window: () => void): ReadonlyArray<Window> {
  for (let warmUp = 0; warmUp < WARM_UP_WINDOWS; warmUp++) windowOf(collect, window);
  return Array.from({ length: MEASURED_WINDOWS }, () => windowOf(collect, window));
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
  const camera = new EditorCamera(new NoView(), plans);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.lookAt(LAYOUT_MIDDLE_X, 0, false);
  const input = new InputController(
    container.get(EDITOR),
    camera,
    container.get(TRAIN_PLAY),
    container.get(HOTBAR),
    container.get(SHOWCASE),
  );
  return { camera, input };
}

function twoFingerMoves(move: (pointer: Finger) => void): () => void {
  return () => {
    for (let call = 0; call < WINDOW_CALLS; call += 4) {
      move(FIRST_SPREAD);
      move(SECOND_SPREAD);
      move(FIRST_LANDED);
      move(SECOND_LANDED);
    }
  };
}

it("zooms through the camera and the input controller without allocating once warm, with V8 inlining nothing and compiling on the main thread: on a twelve-room layout, after ten warm-up windows, each of twenty windows of wheel notches, each stepped through a camera frame, with or without a surface under the pointer, or of pinches allocates 0 young and 0 old bytes with no collection, and each of twenty windows of two-finger moves through the input controller reads exactly what main's TwoFingerTouch.move reads on its own", () => {
  const collect = collectOrThrow();
  warmHeapReads();
  const { camera, input } = zoomRig();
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
  const wheel = windowsOf(collect, () => {
    for (let call = 0; call < WINDOW_CALLS; call += 2) {
      notch(WHEEL_OUT, null);
      notch(WHEEL_IN, null);
    }
  });
  const wheelAboutSurface = windowsOf(collect, () => {
    for (let call = 0; call < WINDOW_CALLS; call += 2) {
      notch(WHEEL_OUT, SURFACE);
      notch(WHEEL_IN, SURFACE);
    }
  });
  const pinch = windowsOf(collect, () => {
    for (let call = 0; call < WINDOW_CALLS; call += 2) {
      camera.pinch(PINCH_OUT, 0, 0, null);
      camera.pinch(PINCH_IN, 0, 0, null);
    }
  });
  input.pointerDown(FIRST_LANDED);
  input.pointerDown(SECOND_LANDED);
  const throughController = windowsOf(
    collect,
    twoFingerMoves((pointer) => input.pointerMove(pointer)),
  );
  const mainTouch = new TwoFingerTouch(new StillCamera());
  mainTouch.begin(
    VIEW,
    FIRST_FINGER,
    FIRST_LANDED.clientX,
    FIRST_LANDED.clientY,
    SECOND_FINGER,
    SECOND_LANDED.clientX,
    SECOND_LANDED.clientY,
  );
  const mainBaseline = windowsOf(
    collect,
    twoFingerMoves((pointer) => mainTouch.move(pointer)),
  );

  const quietWindows = Array.from({ length: MEASURED_WINDOWS }, () => QUIET);
  expect({
    notchZooms,
    pinching: input.snapshot().drag,
    wheel,
    wheelAboutSurface,
    pinch,
    twoFingerMove: throughController,
  }).toEqual({
    notchZooms: true,
    pinching: "pinch",
    wheel: quietWindows,
    wheelAboutSurface: quietWindows,
    pinch: quietWindows,
    twoFingerMove: mainBaseline,
  });
}, 300_000);
