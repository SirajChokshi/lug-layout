import { PerformanceObserver, performance } from "node:perf_hooks";
import { afterAll, expect, it } from "vitest";
import type { CameraSnapshot } from "./editor-camera.ts";
import { TwoFingerTouch, type PointerPosition, type TwoFingerCamera } from "./two-finger-touch.ts";
import {
  TWO_FINGER_FROM_NDC_X,
  TWO_FINGER_FROM_NDC_Y,
  TWO_FINGER_SPREAD_RATIO,
  TWO_FINGER_TO_NDC_X,
  TWO_FINGER_TO_NDC_Y,
} from "./view-camera.ts";

const VIEW = { left: 40, top: 60, right: 1320, bottom: 860 };
const FIRST = 7;
const SECOND = 9;
const WARM_UP_MOVES = 200_000;
const MEASURED_MOVES = 4_000_000;
const SWEEP_STEPS = 240;
const SWEEP_STEP_PX = 0.75;
const SETTLE_MS = 50;

class TotallingCamera implements TwoFingerCamera {
  pans = 0;
  pinches = 0;
  orbits = 0;
  panTravel = 0;
  zoom = 1;
  private readonly state: CameraSnapshot = { mode: "orbit", scroll: "auto" };

  snapshot(): CameraSnapshot {
    return this.state;
  }

  orbitRequest(): void {
    this.orbits++;
  }

  twoFingerMove(move: Float64Array): void {
    this.pans++;
    this.panTravel +=
      Math.abs((move[TWO_FINGER_TO_NDC_X] ?? 0) - (move[TWO_FINGER_FROM_NDC_X] ?? 0)) +
      Math.abs((move[TWO_FINGER_TO_NDC_Y] ?? 0) - (move[TWO_FINGER_FROM_NDC_Y] ?? 0));
    const scaleRatio = move[TWO_FINGER_SPREAD_RATIO] ?? 0;
    if (!(scaleRatio > 0)) return;
    this.pinches++;
    this.zoom *= scaleRatio;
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

const PINCHING_AND_SLIDING: ReadonlyArray<PointerPosition> = Array.from(
  { length: 2 * SWEEP_STEPS },
  (_, step) => {
    const offset = Math.floor(step / 2) * SWEEP_STEP_PX;
    return step % 2 === 0
      ? { pointerId: FIRST, clientX: 500 - offset, clientY: 400 + offset / 3 }
      : { pointerId: SECOND, clientX: 700 + offset, clientY: 420 - offset / 5 };
  },
);

function pinchBackAndForth(touch: TwoFingerTouch, moves: number): void {
  for (let move = 0; move < moves; move++) {
    const pointer = PINCHING_AND_SLIDING[move % PINCHING_AND_SLIDING.length];
    if (pointer) touch.move(pointer);
  }
}

it("handles two-finger moves without allocating: after warm-up, four million pinching and sliding moves run no garbage collection", async () => {
  const camera = new TotallingCamera();
  const touch = new TwoFingerTouch(camera);
  touch.begin(VIEW, FIRST, 500, 400, SECOND, 700, 420);

  pinchBackAndForth(touch, WARM_UP_MOVES);
  const warmed = { pans: camera.pans, pinches: camera.pinches };
  await settle();
  const started = performance.now();
  pinchBackAndForth(touch, MEASURED_MOVES);
  const finished = performance.now();
  await settle();

  expect({
    collections: collectionsStartedAt.filter((at) => at >= started && at <= finished).length,
    gesture: touch.gesture,
    pans: camera.pans - warmed.pans,
    pinches: camera.pinches - warmed.pinches,
    orbits: camera.orbits,
    panned: camera.panTravel > 0,
    zoomed: camera.zoom !== 1,
  }).toEqual({
    collections: 0,
    gesture: "pinch",
    pans: MEASURED_MOVES,
    pinches: MEASURED_MOVES,
    orbits: 0,
    panned: true,
    zoomed: true,
  });
});
