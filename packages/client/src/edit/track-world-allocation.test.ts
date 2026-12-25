import { allocationWindows } from "@brr/config/allocation";
import { pose16, zeta16 } from "@brr/math";
import { expect, it } from "vitest";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import { STRAIGHT, startTrackWorld } from "./started-track-world.test-support.ts";

const LAID_SIZES: ReadonlyArray<number> = [20, 200];
const MOVING: ReadonlySet<number> = new Set([2, 0, 1]);
const CALLS_PER_WINDOW = 10_000;
const WARM_WINDOWS = 1;
const MEASURED_WINDOWS = 20;
const QUIET_WINDOW = { young: 0, old: 0, collections: 0 };
const TIMEOUT_MS = 60_000;

async function withdrawingWorld(laid: number) {
  const { bundle, network, world, drawing, straight } = await startTrackWorld();
  const start = pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const run = chainedPoses(
    { parts: [], trackCatalog: bundle.trackCatalog },
    start,
    Array.from({ length: laid }, () => STRAIGHT),
  );
  for (const [, placement] of run) {
    world.apply(drawing.arrangementChange(drawing.arrangementOfPiece(straight), placement, 0));
  }
  const members = network.memberCount;
  let withdrawnEveryCall = true;
  const during = (): void => {
    if (network.memberCount !== members - MOVING.size) withdrawnEveryCall = false;
  };
  const withdraw = (): void => world.withoutLaid(MOVING, during);
  const windows = allocationWindows(withdraw, {
    windowCalls: CALLS_PER_WINDOW,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });
  return {
    members,
    windows,
    withdrawnEveryCall: withdrawnEveryCall && network.memberCount === members,
  };
}

it(
  "withdraws a held group's laid pieces from the layout module's track network and puts them back without allocating in young or old space, however much track is laid",
  async () => {
    const quiet = Array.from({ length: MEASURED_WINDOWS }, () => QUIET_WINDOW);
    const measured = [];
    const expected = [];
    for (const laid of LAID_SIZES) {
      measured.push(await withdrawingWorld(laid));
      expected.push({ members: laid, windows: quiet, withdrawnEveryCall: true });
    }

    expect(measured).toEqual(expected);
  },
  TIMEOUT_MS,
);
