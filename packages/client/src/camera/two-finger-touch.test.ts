import { PerformanceObserver, performance } from "node:perf_hooks";
import { afterAll, expect, it } from "vitest";
import {
  TwoFingerTouch,
  type PointerPosition,
  type TwoFingerCamera,
  type TwoFingerGesture,
} from "./two-finger-touch.ts";

const VIEW = { left: 40, top: 60, right: 1320, bottom: 860 };
const FIRST = 7;
const SECOND = 9;
const CENTRE = { x: 600, y: 410 };
const HALF_SPREAD_PX = 100;
const WARM_UP_MOVES = 200_000;
const MEASURED_MOVES = 1_000_000;
const SWEEP_STEPS = 240;
const SWEEP_STEP_PX = 0.75;
const SWEEP_STEP_RADIANS = 0.004;
const SETTLE_MS = 50;

class TotallingCamera implements TwoFingerCamera {
  calls = 0;
  travel = 0;
  zoom = 1;

  pan(fromNdcX: number, fromNdcY: number, toNdcX: number, toNdcY: number): void {
    this.calls++;
    this.travel += Math.abs(toNdcX - fromNdcX) + Math.abs(toNdcY - fromNdcY);
  }

  pinch(scaleRatio: number): void {
    this.calls++;
    this.zoom *= scaleRatio;
  }

  orbit(dxPx: number, dyPx: number): void {
    this.calls++;
    this.travel += Math.abs(dxPx) + Math.abs(dyPx);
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

function feed(touch: TwoFingerTouch, moves: ReadonlyArray<PointerPosition>, count: number): void {
  for (let move = 0; move < count; move++) {
    const pointer = moves[move % moves.length];
    if (pointer) touch.move(pointer);
  }
}

it.each(GESTURES)(
  "handles two-finger moves without allocating once they lock to %s: after warm-up, a million moves run no garbage collection",
  async (gesture, moves) => {
    const camera = new TotallingCamera();
    const touch = new TwoFingerTouch(camera);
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
    const locked = touch.decide(false);

    feed(touch, moves, WARM_UP_MOVES);
    await settle();
    const callsBefore = camera.calls;
    const started = performance.now();
    feed(touch, moves, MEASURED_MOVES);
    const finished = performance.now();
    await settle();

    expect({
      locked,
      collections: collectionsStartedAt.filter((at) => at >= started && at <= finished).length,
      cameraMoved: camera.calls > callsBefore && (camera.travel > 0 || camera.zoom !== 1),
    }).toEqual({ locked: gesture, collections: 0, cameraMoved: true });
  },
);
