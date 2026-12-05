import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { GCProfiler, getHeapSpaceStatistics } from "node:v8";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA, PLAN_SERVICE } from "../tokens.ts";
import type { IEditorCamera } from "./editor-camera.ts";
import { TwoFingerTouch, type PointerPosition } from "./two-finger-touch.ts";

const NO_INLINING = ["--no-turbo-inlining", "--no-maglev-inlining"];
const YOUNG_SPACES = ["new_space", "new_large_object_space"];
const OLD_SPACES = ["old_space", "large_object_space"];
const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const VIEW = { left: 0, top: 0, right: WIDTH_PX, bottom: HEIGHT_PX };
const FIRST_FINGER = 7;
const SECOND_FINGER = 9;
const FINGERS_APART_PX = 200;
const SPREAD_PX = 10;
const SLIDE_PX = 6;
const ROOMS = 12;
const ROOM_MM = 2400;
const ROOM_SPACING_CHUNKS = 6;
const WARM_UP_MOVES = 20_480;
const WINDOW_MOVES = 8_192;
const SETTLED_WINDOWS = 5;
const MAX_WINDOWS = 40;

interface Window {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

const QUIET: Window = { young: 0, old: 0, collections: 0 };

const FIRST_LANDED: PointerPosition = {
  pointerId: FIRST_FINGER,
  clientX: WIDTH_PX / 2 - FINGERS_APART_PX / 2,
  clientY: HEIGHT_PX / 2,
};
const SECOND_LANDED: PointerPosition = {
  pointerId: SECOND_FINGER,
  clientX: WIDTH_PX / 2 + FINGERS_APART_PX / 2,
  clientY: HEIGHT_PX / 2,
};
const FIRST_SPREAD: PointerPosition = {
  pointerId: FIRST_FINGER,
  clientX: FIRST_LANDED.clientX - SPREAD_PX,
  clientY: FIRST_LANDED.clientY + SLIDE_PX,
};
const SECOND_SPREAD: PointerPosition = {
  pointerId: SECOND_FINGER,
  clientX: SECOND_LANDED.clientX + SPREAD_PX,
  clientY: SECOND_LANDED.clientY + SLIDE_PX,
};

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

function usedIn(names: ReadonlyArray<string>): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (names.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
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

function windowOf(collect: NodeJS.GCFunction, gesture: (moves: number) => void): Window {
  const empty = bracket(collect, nothing);
  const full = bracket(collect, () => gesture(WINDOW_MOVES));
  return {
    young: full.young - empty.young,
    old: full.old - empty.old,
    collections: full.collections + empty.collections,
  };
}

function sameWindow(a: Window, b: Window): boolean {
  return a.young === b.young && a.old === b.old && a.collections === b.collections;
}

function settledWindows(
  collect: NodeJS.GCFunction,
  gesture: (moves: number) => void,
): ReadonlyArray<Window> {
  gesture(WARM_UP_MOVES);
  const readings: string[] = [];
  let run: Window[] = [];
  for (let window = 0; window < MAX_WINDOWS; window++) {
    const reading = windowOf(collect, gesture);
    readings.push(`${reading.young}/${reading.old}/${reading.collections}`);
    const last = run.at(-1);
    run = last && sameWindow(last, reading) ? [...run, reading] : [reading];
    if (run.length === SETTLED_WINDOWS) return run;
  }
  throw new Error(
    `no ${SETTLED_WINDOWS} windows of ${WINDOW_MOVES} moves in a row read the same young, old and collections within ${MAX_WINDOWS}: ${readings.join(", ")}`,
  );
}

function twoFingerCamera(): IEditorCamera {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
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
  container.get(SCENE_BACKEND).resize(WIDTH_PX, HEIGHT_PX);
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  return camera;
}

it("moves the view with two fingers without allocating once warm, with V8 inlining nothing: every settled window of pinching and sliding moves through TwoFingerTouch and the editor camera allocates 0 young and 0 old bytes with no collection", () => {
  const collect = collectOrThrow();
  const camera = twoFingerCamera();
  const touch = new TwoFingerTouch(camera);
  touch.begin(
    VIEW,
    FIRST_FINGER,
    FIRST_LANDED.clientX,
    FIRST_LANDED.clientY,
    SECOND_FINGER,
    SECOND_LANDED.clientX,
    SECOND_LANDED.clientY,
  );
  const landed = camera.savedView();
  touch.move(FIRST_SPREAD);
  touch.move(SECOND_SPREAD);
  const spread = camera.savedView();
  const windows = settledWindows(collect, (moves) => {
    for (let move = 0; move < moves; move += 4) {
      touch.move(FIRST_LANDED);
      touch.move(SECOND_LANDED);
      touch.move(FIRST_SPREAD);
      touch.move(SECOND_SPREAD);
    }
  });

  expect({
    zoomedIn: spread.distance < landed.distance,
    panned: spread.targetX !== landed.targetX || spread.targetZ !== landed.targetZ,
    windows,
  }).toEqual({
    zoomedIn: true,
    panned: true,
    windows: Array.from({ length: SETTLED_WINDOWS }, () => QUIET),
  });
}, 300_000);
