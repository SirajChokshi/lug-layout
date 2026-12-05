import { allocationWindows } from "@brr/config/allocation";
import { STUD_LDU, ZETA16_ZERO, pose16, zeta16 } from "@brr/math";
import { expect, it } from "vitest";
import { WORLD_TRACK_FRAME, type TrackEnd } from "../track/end-gaps.ts";
import { CandidatePoses, type LatticePose, type SnapWindow } from "./candidate-poses.ts";
import { ConnectionSolver } from "./connection-solver.ts";
import { SnapMating } from "./mating.ts";
import { ModelConnectors } from "./model-connectors.ts";
import { SnapShapes } from "./snap-shapes.ts";
import { TrackEndFinder } from "./track-end-finder.ts";

const WINDOW_RANKINGS = 100;
const WARM_WINDOWS = 4_000;
const WINDOWS = 20;
const TEST_TIMEOUT_MS = 4_000;
const NOTHING = { young: 0, old: 0 };
const mating = new SnapMating(new SnapShapes());
const ORIGIN: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const AROUND_THE_JOINT: SnapWindow = {
  x: 10 * STUD_LDU,
  z: 0,
  yPlates: 0,
  rot: 0,
  cells: 1,
  plates: 0,
  turns: 4,
};

function trackModel(ends: ReadonlyArray<TrackEnd>): ModelConnectors {
  return ModelConnectors.fromParts(
    [],
    { count: 0, partIndex: [], matrices: new Float64Array(0) },
    mating,
    ends,
  );
}

function end(coefficients: ReadonlyArray<number>, heading: number): TrackEnd {
  return {
    pose: pose16(zeta16(coefficients.map((c) => BigInt(c))), heading),
    yPlates: 0,
    frame: WORLD_TRACK_FRAME,
  };
}

it(
  "ranks two held track models in turn, as a held group's hover does, allocating 0 young and 0 old bytes in every window of 100 rankings once warm, and every ranking finds the placed end it joins",
  () => {
    const solver = new ConnectionSolver([new TrackEndFinder()]);
    solver.insert(
      trackModel([end([10, 0, 0, 0, 0, 0, 0, 0], 0), end([0, 0, 0, 40, -40, 0, 0, 0], 2)]),
      ORIGIN,
      28,
    );
    const straight = trackModel([end(ZETA16_ZERO.map(Number), 8)]);
    const curve = trackModel([end([-10, 0, 0, 40, -40, 0, 0, 0], 10)]);
    const candidates = new CandidatePoses();
    let rankings = 0;
    let found = 0;
    const rankInTurn = () => {
      solver.rank(rankings++ % 2 === 0 ? straight : curve, AROUND_THE_JOINT, candidates);
      if (candidates.count > 0) found++;
    };

    const windows = allocationWindows(rankInTurn, {
      windowCalls: WINDOW_RANKINGS,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });

    expect({
      windows: windows.map(({ young, old }) => ({ young, old })),
      everyRankingFound: found === rankings,
    }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      everyRankingFound: true,
    });
  },
  TEST_TIMEOUT_MS,
);
