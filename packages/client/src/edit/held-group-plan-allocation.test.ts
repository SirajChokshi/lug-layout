import { allocationWindows } from "@brr/config/allocation";
import { afterEach, expect, it, vi } from "vitest";
import { poseAt, twoSignalBoxesOnATable } from "./held-group-plan.test-support.ts";
import type { PlanPose } from "./placed-chunks.ts";

const SECOND_MEMBER_Z = 120;
const ACROSS_THE_EDGE = [620, 640] as const;
const IN_THE_MIDDLE = [0, 40] as const;
const WARM_UP_WINDOWS = 2;
const WINDOW_MOVES = 10_000;
const WINDOWS = 6;

afterEach(() => {
  vi.unstubAllGlobals();
});

function groupAt(x: number): ReadonlyArray<PlanPose> {
  return [poseAt(x, 0), poseAt(x, SECOND_MEMBER_Z)];
}

it("checks a selection of a user's own models moved together across a table's edge and in its middle, move after move, allocating nothing in either generation and collecting nothing, with inlining off", async () => {
  const { check, models, regions } = await twoSignalBoxesOnATable();
  const windowsAlong = (xs: readonly [number, number]) => {
    const spots = [groupAt(xs[0]), groupAt(xs[1])] as const;
    let move = 0;
    return allocationWindows(
      () => {
        move++;
        check.hintsForGroup(models, spots[move & 1] ?? spots[0], regions);
      },
      { windowCalls: WINDOW_MOVES, warmWindows: WARM_UP_WINDOWS, windows: WINDOWS },
    );
  };
  const noBytes = Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 }));

  expect({
    acrossTheEdge: windowsAlong(ACROSS_THE_EDGE),
    inTheMiddle: windowsAlong(IN_THE_MIDDLE),
    overTheEdge: check.hintsForGroup(models, groupAt(ACROSS_THE_EDGE[1]), regions),
    middle: check.hintsForGroup(models, groupAt(IN_THE_MIDDLE[0]), regions),
  }).toEqual({
    acrossTheEdge: noBytes,
    inTheMiddle: noBytes,
    overTheEdge: [{ kind: "overhang", mm: 16 }],
    middle: [],
  });
}, 240_000);
