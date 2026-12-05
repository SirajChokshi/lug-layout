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

const NO_INLINING = ["--no-turbo-inlining", "--no-maglev-inlining"];
const GENERATIONS = ["new_space", "new_large_object_space", "old_space", "large_object_space"];
const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const MOUSE_NOTCH_PX = 100;
const PINCH_IN = 1.01;
const PINCH_OUT = 1 / PINCH_IN;
const FIRST_FINGER = 7;
const SECOND_FINGER = 9;
const FINGERS_APART_PX = 200;
const SPREAD_PX = 10;
const ROOMS = 12;
const ROOM_MM = 2400;
const ROOM_SPACING_CHUNKS = 6;
const WARM_UP_CALLS = 20_000;
const WINDOW_CALLS = 10_000;
const WINDOWS = 5;

interface Measured {
  readonly bytes: number;
  readonly collections: number;
}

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
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function inGenerations(
  spaces: ReadonlyArray<{ spaceName: string; spaceUsedSize: number }>,
): number {
  let bytes = 0;
  for (const space of spaces)
    if (GENERATIONS.includes(space.spaceName)) bytes += space.spaceUsedSize;
  return bytes;
}

function heapNow(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (GENERATIONS.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function allocatedBy(collect: NodeJS.GCFunction, run: () => void): Measured {
  collect({ type: "minor" });
  const profiler = new GCProfiler();
  profiler.start();
  const before = heapNow();
  run();
  const after = heapNow();
  const { statistics } = profiler.stop();
  let bytes = 0;
  let segmentStart = before;
  for (const collection of statistics) {
    bytes += inGenerations(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = inGenerations(collection.afterGC.heapSpaceStatistics);
  }
  return { bytes: bytes + after - segmentStart, collections: statistics.length };
}

function nothing(): void {}

function medianPerCall(collect: NodeJS.GCFunction, gesture: (calls: number) => void): number {
  gesture(WARM_UP_CALLS);
  const perCall: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    const overhead = allocatedBy(collect, nothing).bytes;
    perCall.push(
      (allocatedBy(collect, () => gesture(WINDOW_CALLS)).bytes - overhead) / WINDOW_CALLS,
    );
  }
  return perCall.toSorted((a, b) => a - b)[Math.floor(WINDOWS / 2)] ?? Number.NaN;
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
  camera.lookAt((ROOMS * ROOM_SPACING_CHUNKS * CHUNK_LDU) / 2, 0, false);
  const input = new InputController(
    container.get(EDITOR),
    camera,
    container.get(TRAIN_PLAY),
    container.get(HOTBAR),
    container.get(SHOWCASE),
  );
  return { camera, input };
}

function twoFingerMoves(move: (pointer: Finger) => void): (calls: number) => void {
  return (calls) => {
    for (let call = 0; call < calls; call += 4) {
      move(FIRST_SPREAD);
      move(SECOND_SPREAD);
      move(FIRST_LANDED);
      move(SECOND_LANDED);
    }
  };
}

it("zooms through the camera and the input controller without allocating once warm, with V8 inlining nothing: on a twelve-room layout a wheel notch and a pinch take 0 bytes, and a two-finger move takes exactly what main's TwoFingerTouch.move takes on its own", () => {
  const collect = collectOrThrow();
  const { camera, input } = zoomRig();
  const wheel = medianPerCall(collect, (calls) => {
    for (let call = 0; call < calls; call += 2) {
      camera.wheel(WHEEL_OUT, null);
      camera.wheel(WHEEL_IN, null);
    }
  });
  const pinch = medianPerCall(collect, (calls) => {
    for (let call = 0; call < calls; call += 2) {
      camera.pinch(PINCH_OUT, 0, 0, null);
      camera.pinch(PINCH_IN, 0, 0, null);
    }
  });
  input.pointerDown(FIRST_LANDED);
  input.pointerDown(SECOND_LANDED);
  const throughController = medianPerCall(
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
  const mainBaseline = medianPerCall(
    collect,
    twoFingerMoves((pointer) => mainTouch.move(pointer)),
  );

  expect({
    pinching: input.snapshot().drag,
    wheelBytesPerNotch: Math.round(wheel),
    pinchBytesPerCall: Math.round(pinch),
    twoFingerBytesPerMoveOverMain: Math.round(throughController - mainBaseline),
  }).toEqual({
    pinching: "pinch",
    wheelBytesPerNotch: 0,
    pinchBytesPerCall: 0,
    twoFingerBytesPerMoveOverMain: 0,
  });
}, 300_000);
