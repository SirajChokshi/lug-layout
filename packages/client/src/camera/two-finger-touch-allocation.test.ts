import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import type { IEditorCamera } from "./editor-camera.ts";
import { TwoFingerTouch, type PointerPosition, type TwoFingerGesture } from "./two-finger-touch.ts";

const WIDTH_PX = 1360;
const HEIGHT_PX = 900;
const VIEW = { left: 40, top: 60, right: 1320, bottom: 860 };
const FIRST = 7;
const SECOND = 9;
const CENTRE = { x: 600, y: 410 };
const HALF_SPREAD_PX = 100;
const WARM_UP_MOVES = 200_000;
const WINDOW_MOVES = 10_000;
const WARM_WINDOWS = 20;
const WINDOWS = 5;
const SWEEP_STEPS = 240;
const SWEEP_STEP_PX = 0.75;
const SWEEP_STEP_RADIANS = 0.004;

function backAndForth(step: number): number {
  const along = step % (2 * SWEEP_STEPS);
  return along < SWEEP_STEPS ? along : 2 * SWEEP_STEPS - along;
}

function stream(
  fingersAt: (sweep: number) => readonly [number, number, number, number],
): ReadonlyArray<PointerPosition> {
  return Array.from({ length: 4 * SWEEP_STEPS }, (_, step) => {
    const [firstX, firstY, secondX, secondY] = fingersAt(backAndForth(Math.floor(step / 2) + 1));
    return step % 2 === 0
      ? { pointerId: FIRST, clientX: firstX, clientY: firstY }
      : { pointerId: SECOND, clientX: secondX, clientY: secondY };
  });
}

const GESTURES: ReadonlyArray<readonly [TwoFingerGesture, ReadonlyArray<PointerPosition>]> = [
  [
    "pinch",
    stream((sweep) => [
      CENTRE.x - HALF_SPREAD_PX - sweep * SWEEP_STEP_PX,
      CENTRE.y + (sweep * SWEEP_STEP_PX) / 3,
      CENTRE.x + HALF_SPREAD_PX + sweep * SWEEP_STEP_PX,
      CENTRE.y - (sweep * SWEEP_STEP_PX) / 5,
    ]),
  ],
  [
    "twist",
    stream((sweep) => {
      const dx = HALF_SPREAD_PX * Math.cos(sweep * SWEEP_STEP_RADIANS);
      const dy = HALF_SPREAD_PX * Math.sin(sweep * SWEEP_STEP_RADIANS);
      return [CENTRE.x - dx, CENTRE.y - dy, CENTRE.x + dx, CENTRE.y + dy];
    }),
  ],
  [
    "pan",
    stream((sweep) => [
      CENTRE.x - HALF_SPREAD_PX + sweep * SWEEP_STEP_PX,
      CENTRE.y,
      CENTRE.x + HALF_SPREAD_PX + sweep * SWEEP_STEP_PX,
      CENTRE.y,
    ]),
  ],
  [
    "tilt",
    stream((sweep) => [
      CENTRE.x - HALF_SPREAD_PX,
      CENTRE.y - sweep * SWEEP_STEP_PX,
      CENTRE.x + HALF_SPREAD_PX,
      CENTRE.y - sweep * SWEEP_STEP_PX,
    ]),
  ],
];

function editorCamera(): IEditorCamera {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.get(SCENE_BACKEND).resize(WIDTH_PX, HEIGHT_PX);
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.frame(0);
  return camera;
}

function lockTo(
  touch: TwoFingerTouch,
  moves: ReadonlyArray<PointerPosition>,
): TwoFingerGesture | null {
  touch.begin(
    VIEW,
    FIRST,
    CENTRE.x - HALF_SPREAD_PX,
    CENTRE.y,
    SECOND,
    CENTRE.x + HALF_SPREAD_PX,
    CENTRE.y,
  );
  let ready = false;
  for (let move = 0; !ready && move < moves.length; move++) {
    const pointer = moves[move];
    if (pointer) ready = touch.move(pointer);
  }
  return touch.decide(false);
}

function feed(touch: TwoFingerTouch, moves: ReadonlyArray<PointerPosition>, count: number): void {
  for (let move = 0; move < count; move++) {
    const pointer = moves[move % moves.length];
    if (pointer) touch.move(pointer);
  }
}

function oneMoveAtATime(touch: TwoFingerTouch, moves: ReadonlyArray<PointerPosition>): () => void {
  let next = 0;
  return () => {
    const pointer = moves[next];
    next = (next + 1) % moves.length;
    if (pointer) touch.move(pointer);
  };
}

const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

it.each(GESTURES)(
  "drives the editor camera by two-finger moves without allocating once they lock to %s: after a warm-up through every two-finger gesture and then the locked one, every measured window allocates nothing in either generation and runs no collection, with inlining off",
  (gesture, moves) => {
    const camera = editorCamera();
    const touch = new TwoFingerTouch(camera);
    for (const [, warmUpMoves] of GESTURES) {
      lockTo(touch, warmUpMoves);
      feed(touch, warmUpMoves, WARM_UP_MOVES);
      touch.end();
    }
    const locked = lockTo(touch, moves);
    const viewWhenLocked = camera.savedView();
    feed(touch, moves, WARM_UP_MOVES);
    const lockedMovesMovedCamera = !camera.matchesView(viewWhenLocked);
    const windows = allocationWindows(oneMoveAtATime(touch, moves), {
      windowCalls: WINDOW_MOVES,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });

    expect({ locked, lockedMovesMovedCamera, windows }).toEqual({
      locked: gesture,
      lockedMovesMovedCamera: true,
      windows: ALLOCATES_NOTHING,
    });
  },
  240_000,
);
