import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { STUD_LDU, ZETA16_ZERO, pose16, zeta16 } from "@brr/math";
import { expect, it } from "vitest";
import { WORLD_TRACK_FRAME, type TrackEnd } from "../track/end-gaps.ts";
import { KernelTrackNetwork } from "../track/kernel-track-network.ts";
import { CandidatePoses, type LatticePose, type SnapWindow } from "./candidate-poses.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { ConnectionSolver } from "./connection-solver.ts";
import { SnapMating } from "./mating.ts";
import { MODEL_CACHE_MODELS } from "./model-cache.ts";
import { ModelConnectors } from "./model-connectors.ts";
import type { WithdrawnPlacement } from "../plugin-withdrawal.ts";
import { SnapShapes } from "./snap-shapes.ts";
import { studs } from "./stud-models.test-support.ts";
import { TrackEndFinder } from "./track-end-finder.ts";

const WINDOW_RANKINGS = 100;
const WARM_WINDOWS = 4_000;
const WINDOWS = 20;
const TEST_TIMEOUT_MS = 5_000;
const NOTHING = { young: 0, old: 0 };
const QUIET: HeapAllocation = { young: 0, old: 0, collections: 0 };
const STUDDED_MODELS = MODEL_CACHE_MODELS + 1;
const TURNS_PER_ROUND = STUDDED_MODELS + 1;
const ROUNDS_PER_WINDOW = 10;
const ROUND_WARM_WINDOWS = 7;
const FRESH_COUNTS_PER_WINDOW = 100;
const FRESH_WARM_WINDOWS = 40;
const FRESH_CONFIRM_CALLS = 4_000;
const FRESH_MODELS = 24_000;
const PLACED_STRAIGHTS = 4;
const STRAIGHT_SPACING = 4 * STUD_LDU;
const MOVES_PER_WINDOW = 100;
const MOVE_WARM_WINDOWS = 40;
const tableKernel = freshLayoutKernel();
const mating = new SnapMating(tableKernel.bindShapes(new SnapShapes()));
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
    { kernel: tableKernel, shapes: mating.shapes },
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
    const kernel = freshLayoutKernel();
    const solver = new ConnectionSolver(
      mating,
      [],
      [new TrackEndFinder(new KernelTrackNetwork(kernel))],
    ).useKernel(kernel);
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

it(
  "counts a track model between more studded models without track ends than the model cache holds, allocating 0 young and 0 old bytes and no collection in every window once warm",
  () => {
    const finder = new TrackEndFinder(new KernelTrackNetwork(freshLayoutKernel()));
    const curve = trackModel([end([-10, 0, 0, 40, -40, 0, 0, 0], 10)]);
    const studded = Array.from({ length: STUDDED_MODELS }, () => studs(1));
    let turns = 0;
    const turnInRounds = () => {
      const slot = turns++ % TURNS_PER_ROUND;
      finder.count(slot === 0 ? curve : (studded[slot - 1] ?? curve), ORIGIN);
    };

    const windows = allocationWindows(turnInRounds, {
      windowCalls: ROUNDS_PER_WINDOW * TURNS_PER_ROUND,
      warmWindows: ROUND_WARM_WINDOWS,
      windows: WINDOWS,
    });

    expect(windows).toEqual(Array.from({ length: WINDOWS }, () => QUIET));
  },
  TEST_TIMEOUT_MS,
);

it(
  "counts studded models without track ends that it has never seen, each once, allocating 0 young and 0 old bytes and no collection in every window once warm, so a model without track ends takes no held-ends entry",
  () => {
    const finder = new TrackEndFinder(new KernelTrackNetwork(freshLayoutKernel()));
    finder.count(trackModel([end([-10, 0, 0, 40, -40, 0, 0, 0], 10)]), ORIGIN);
    const fresh = Array.from({ length: FRESH_MODELS }, () => studs(1));
    let counted = 0;
    const countFresh = () => {
      const model = fresh[counted++];
      if (model) finder.count(model, ORIGIN);
    };

    const windows = allocationWindows(countFresh, {
      windowCalls: FRESH_COUNTS_PER_WINDOW,
      warmWindows: FRESH_WARM_WINDOWS,
      windows: WINDOWS,
      confirmCalls: FRESH_CONFIRM_CALLS,
    });

    expect({ windows, eachModelOnce: counted <= FRESH_MODELS }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => QUIET),
      eachModelOnce: true,
    });
  },
  TEST_TIMEOUT_MS * 6,
);

function joining(k: number): LatticePose {
  return { x: 16 * STUD_LDU, z: k * STRAIGHT_SPACING, yPlates: 0, rot: 0 };
}

it(
  "withdraws a different pair of placed track pieces on every move and puts the last pair back, as a drag across laid track does, allocating 0 young and 0 old bytes in every window once warm, and every move sees only its own pair withdrawn",
  () => {
    const kernel = freshLayoutKernel();
    const solver = new ConnectionSolver(
      mating,
      ["studs", "sparse"],
      [new TrackEndFinder(new KernelTrackNetwork(kernel))],
    ).useKernel(kernel);
    const held = trackModel([end(ZETA16_ZERO.map(Number), 8)]);
    const placed = Array.from({ length: PLACED_STRAIGHTS }, (_, k): WithdrawnPlacement => [
      k + 1,
      {
        model: trackModel([end(ZETA16_ZERO.map(Number), 8), end([16, 0, 0, 0, 0, 0, 0, 0], 0)]),
        pose: { x: 0, z: k * STRAIGHT_SPACING, yPlates: 0, rot: 0 },
      },
    ]);
    for (const [owner, { model, pose }] of placed) solver.insert(model, pose, owner);
    const pairs = [placed.slice(0, PLACED_STRAIGHTS / 2), placed.slice(PLACED_STRAIGHTS / 2)];
    const ownEnd = [joining(0), joining(PLACED_STRAIGHTS / 2)];
    const otherEnd = [joining(PLACED_STRAIGHTS / 2), joining(0)];
    let moves = 0;
    let seenOut = 0;
    let pair = 0;
    const during = () => {
      const own = ownEnd[pair];
      const other = otherEnd[pair];
      if (own && other && solver.votes(held, own) === 0 && solver.votes(held, other) === 1) {
        seenOut++;
      }
    };
    const move = () => {
      pair = moves++ % 2;
      solver.withdrawn(pairs[pair] ?? [], during);
    };

    const windows = allocationWindows(move, {
      windowCalls: MOVES_PER_WINDOW,
      warmWindows: MOVE_WARM_WINDOWS,
      windows: WINDOWS,
    });

    expect({
      windows: windows.map(({ young, old }) => ({ young, old })),
      everyMoveSawItsPairOut: seenOut === moves,
    }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      everyMoveSawItsPairOut: true,
    });
  },
  TEST_TIMEOUT_MS,
);
