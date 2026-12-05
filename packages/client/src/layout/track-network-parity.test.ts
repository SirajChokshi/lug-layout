import {
  CandidatePoses,
  KernelTrackNetwork,
  MateReport,
  TrackEndFinder,
  TrackNetwork,
  WORLD_NETWORK_FRAME,
  type LatticePose,
  type LayoutKernel,
  type ModelConnectors,
  type NetworkMember,
  type SnapWindow,
  type TrackNetworkIndex,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { beforeAll, describe, expect, it } from "vitest";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import { TrackNetworkService } from "./track-network.ts";
import {
  laidMembers,
  loadTrackNetworkScene,
  modelWithSomeDoubledEnds,
  Seeded,
} from "./track-network-parity.test-support.ts";

const SEEDS = 40;
const REINSERT_SEED = 1328;
const PLACED_MODELS = 6;
const REINSERT_WARM_WINDOWS = 5;
const REINSERT_WINDOWS = 5;
const REINSERTS_PER_WINDOW = 500;
const RUN_FRAME_SEED = 1329;
const RUN_FRAME_MODELS = 200;
const SMALL_INTEGERS_UNDER_POINTER_COMPRESSION = 2 ** 30;
function medianOf(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

beforeAll(loadTrackNetworkScene);

function latticePose(random: Seeded): LatticePose {
  const offGrid = random.below(8) === 0 ? 10 : 0;
  return {
    x: (random.below(81) - 40) * STUD_LDU + offGrid,
    z: (random.below(81) - 40) * STUD_LDU,
    yPlates: random.below(2),
    rot: random.below(4),
  };
}

interface Answers {
  readonly proposals: ReadonlyArray<string>;
  readonly counts: ReadonlyArray<number>;
  readonly mates: ReadonlyArray<string>;
  readonly joinsPart: ReadonlyArray<boolean>;
  readonly openEnds: string;
  readonly joins: number;
  readonly members: number;
  readonly points: ReadonlyArray<string>;
  readonly crowded: number;
}

const DUPLICATE_PIECES = 900;

function answers(network: TrackNetworkIndex, seed: number): Answers {
  const random = new Seeded(seed);
  const finder = new TrackEndFinder(network);
  let next = 0;
  const laid: NetworkMember[] = [];
  for (let r = 0; r < 4; r++) {
    for (const member of laidMembers(random, next)) {
      network.insert(member);
      laid.push(member);
    }
    next += 8;
  }
  for (let d = 0; d < 2; d++) {
    const copied = laid[random.below(laid.length)];
    if (!copied) continue;
    const duplicate = { ...copied, piece: DUPLICATE_PIECES + d };
    network.insert(duplicate);
    laid.push(duplicate);
  }
  const placed: Array<readonly [ModelConnectors, LatticePose, number]> = [];
  for (let owner = 0; owner < 6; owner++) {
    const model = modelWithSomeDoubledEnds(random);
    const pose = latticePose(random);
    finder.insert(model, pose, owner);
    placed.push([model, pose, owner]);
  }
  const joining = new CandidatePoses();
  for (let owner = 100; owner < 104; owner++) {
    const model = modelWithSomeDoubledEnds(random);
    joining.clear();
    finder.propose(
      model,
      { x: 0, z: 0, yPlates: 0, rot: 0, cells: 60, plates: 2, turns: 4 },
      joining,
    );
    const at = joining.count === 0 ? -1 : random.below(joining.count);
    if (at < 0) continue;
    const pose = {
      x: joining.x[at] ?? 0,
      z: joining.z[at] ?? 0,
      yPlates: joining.yPlates[at] ?? 0,
      rot: joining.rot[at] ?? 0,
    };
    finder.insert(model, pose, owner);
    placed.push([model, pose, owner]);
  }
  const removed = placed[random.below(placed.length)];
  if (removed) finder.remove(removed[0], removed[1], removed[2]);
  const proposals: string[] = [];
  const counts: number[] = [];
  const mates: string[] = [];
  const joinsPart: boolean[] = [];
  const out = new CandidatePoses();
  const report = new MateReport();
  for (let h = 0; h < 6; h++) {
    const held = modelWithSomeDoubledEnds(random);
    const window: SnapWindow = {
      ...latticePose(random),
      cells: 8 + random.below(40),
      plates: 2,
      turns: 4,
    };
    out.clear();
    finder.propose(held, window, out);
    for (let k = 0; k < out.count; k++) {
      proposals.push(`${out.x[k]},${out.z[k]},${out.yPlates[k]},${out.rot[k]}`);
      const pose = {
        x: out.x[k] ?? 0,
        z: out.z[k] ?? 0,
        yPlates: out.yPlates[k] ?? 0,
        rot: out.rot[k] ?? 0,
      };
      counts.push(finder.count(held, pose));
      report.clear();
      finder.mates(held, pose, report);
      for (let m = 0; m < report.count; m++) {
        mates.push(
          `${report.connector[m]}:${report.partner[m]}:${report.instance[m]}:${report.partnerInstance[m]}`,
        );
      }
      joinsPart.push(
        finder.joinsPart(held, pose, 0, report.partner[0] ?? -1, report.partnerInstance[0] ?? -1),
      );
    }
    const elsewhere = latticePose(random);
    counts.push(finder.count(held, elsewhere));
  }
  for (const [model, pose, owner] of placed) {
    if (owner === removed?.[2]) continue;
    counts.push(finder.count(model, pose));
    report.clear();
    finder.mates(model, pose, report);
    for (let m = 0; m < report.count; m++) {
      mates.push(
        `placed ${owner}:${report.connector[m]}:${report.partner[m]}:${report.partnerInstance[m]}`,
      );
    }
  }
  const points: string[] = [];
  let crowded = 0;
  const askedAbout = [
    ...laid.map((member) => [member.owner, member.piece, member.ends.length] as const),
    ...placed
      .filter(([, , owner]) => owner !== removed?.[2])
      .flatMap(([model, , owner]) =>
        Array.from(
          { length: model.trackPieces.count },
          (_, k) =>
            [
              owner,
              k,
              (model.trackPieces.endStart[k + 1] ?? 0) - (model.trackPieces.endStart[k] ?? 0),
            ] as const,
        ),
      ),
  ];
  for (const [owner, pieceId, ends] of askedAbout) {
    for (let end = 0; end < ends; end++) {
      const holders = network.pointHolders(owner, pieceId, end);
      if (holders.length > 2) crowded++;
      points.push(
        `${owner}:${pieceId}:${end} ${JSON.stringify(network.partner(owner, pieceId, end))} ${JSON.stringify(holders)}`,
      );
    }
  }
  return {
    proposals,
    counts,
    mates,
    joinsPart,
    openEnds: JSON.stringify(network.openEnds()),
    joins: network.joins(),
    members: network.memberCount,
    points,
    crowded,
  };
}

function reinsertedThroughFinder(network: TrackNetworkIndex) {
  const random = new Seeded(REINSERT_SEED);
  const finder = new TrackEndFinder(network);
  const placed = Array.from({ length: PLACED_MODELS }, (_, k) => ({
    model: modelWithSomeDoubledEnds(random),
    pose: {
      x: (random.below(81) - 40) * STUD_LDU,
      z: (random.below(81) - 40) * STUD_LDU,
      yPlates: random.below(2),
      rot: random.below(4),
    },
    owner: k + 1,
  }));
  for (const { model, pose, owner } of placed) finder.insert(model, pose, owner);
  const networkAnswers = () =>
    JSON.stringify([network.openEnds(), network.joins(), network.memberCount]);
  const placedAnswers = networkAnswers();
  const withdrawAndReinsert = () => {
    for (let reinsert = 0; reinsert < REINSERTS_PER_WINDOW; reinsert++) {
      for (let k = 0; k < placed.length; k++) {
        const placing = placed[k];
        if (!placing) continue;
        finder.remove(placing.model, placing.pose, placing.owner);
        finder.insert(placing.model, placing.pose, placing.owner);
      }
    }
  };
  for (let warm = 0; warm < REINSERT_WARM_WINDOWS; warm++) withdrawAndReinsert();
  const windows = Array.from({ length: REINSERT_WINDOWS }, () => ({
    bytes: youngAllocatedBy(withdrawAndReinsert).bytes,
    probe: youngAllocatedBy(() => undefined).bytes,
    answers: networkAnswers(),
  }));
  const reinsertBytes =
    medianOf(windows.map(({ bytes }) => bytes)) - medianOf(windows.map(({ probe }) => probe));
  return {
    bytesPerReinsert: Math.abs(Math.round(reinsertBytes / (REINSERTS_PER_WINDOW * PLACED_MODELS))),
    unlikePlaced: windows.filter((window) => window.answers !== placedAnswers).length,
    members: network.memberCount > PLACED_MODELS,
  };
}

const RESTORE_ROUNDS = 8;
const NEVER_ARRIVES = -1;
const ARRIVES_FIRST = 0;
const ARRIVES_AFTER_START = 1;
const ARRIVES_MID_EDIT = 5;

function renumbered(members: ReadonlyArray<NetworkMember>): NetworkMember[] {
  return members.map((member, laidIndex) => ({ ...member, piece: laidIndex }));
}

function restoredAnswers(
  network: TrackNetworkService,
  seed: number,
  arrivesAt: number,
  kernel: LayoutKernel,
): ReadonlyArray<string> {
  const random = new Seeded(seed);
  const finder = new TrackEndFinder(network);
  const out = new CandidatePoses();
  const report = new MateReport();
  const log: string[] = [];
  let step = 0;
  const maybeArrive = () => {
    if (step++ === arrivesAt) network.useKernel(kernel);
  };
  const ask = (when: string) => {
    const held = modelWithSomeDoubledEnds(random);
    out.clear();
    finder.propose(
      held,
      { ...latticePose(random), cells: 8 + random.below(40), plates: 2, turns: 4 },
      out,
    );
    for (let k = 0; k < out.count; k++) {
      const pose = {
        x: out.x[k] ?? 0,
        z: out.z[k] ?? 0,
        yPlates: out.yPlates[k] ?? 0,
        rot: out.rot[k] ?? 0,
      };
      report.clear();
      finder.mates(held, pose, report);
      const holders: string[] = [];
      for (let m = 0; m < report.count; m++) {
        holders.push(
          `${report.connector[m]}:${report.partner[m]}:${report.instance[m]}:${report.partnerInstance[m]}`,
        );
      }
      log.push(`${when} ${pose.x},${pose.z},${pose.yPlates},${pose.rot} [${holders.join(" ")}]`);
    }
    log.push(`${when} open ${JSON.stringify(network.openEnds())} joins ${network.joins()}`);
  };
  maybeArrive();
  let laid: NetworkMember[] = [];
  for (let r = 0; r < 4; r++) laid.push(...laidMembers(random, 0));
  network.syncLaid(renumbered(laid));
  for (let owner = 0; owner < 6; owner++)
    finder.insert(modelWithSomeDoubledEnds(random), latticePose(random), owner);
  const undone: NetworkMember[][] = [];
  for (let round = 0; round < RESTORE_ROUNDS; round++) {
    maybeArrive();
    const roll = random.below(5);
    if (roll === 0) {
      undone.push(laid);
      laid = [...laid, ...laidMembers(random, 0)];
      network.syncLaid(renumbered(laid));
      ask(`${round} lay`);
    } else if (roll === 1 && laid.length > 2) {
      undone.push(laid);
      laid = laid.filter(() => random.below(3) !== 0);
      network.syncLaid(renumbered(laid));
      ask(`${round} lift`);
    } else if (roll === 2 && undone.length > 0) {
      laid = undone.pop() ?? laid;
      network.syncLaid(renumbered(laid));
      ask(`${round} undo`);
    } else if (roll === 3) {
      network.syncLaid(renumbered(laid));
      ask(`${round} restore`);
    } else {
      const withdrawn = renumbered(laid).filter(() => random.below(3) === 0);
      for (const member of withdrawn) network.remove(member.owner, member.piece);
      ask(`${round} withdrawn`);
      for (const member of withdrawn) network.insert(member);
      ask(`${round} put back`);
    }
  }
  return log;
}

const REUSED_SEED = 7;
const REUSED_POSES = 3;
const ARRIVES_AFTER_ALL = Number.POSITIVE_INFINITY;

function reusedPlacementAnswers(
  network: TrackNetworkService,
  arrivesAt: number,
  kernel: LayoutKernel,
): { readonly answers: string; readonly members: number } {
  const random = new Seeded(REUSED_SEED);
  const finder = new TrackEndFinder(network);
  const model = modelWithSomeDoubledEnds(random);
  const poses = Array.from({ length: REUSED_POSES }, () => latticePose(random));
  const [first, second, third] = poses;
  if (!first || !second || !third) throw new Error("three poses were drawn");
  const steps = [
    () => finder.insert(model, first, 1),
    () => finder.remove(model, first, 1),
    () => finder.insert(model, second, 2),
    () => finder.insert(model, third, 3),
    () => finder.remove(model, second, 2),
    () => finder.insert(model, first, 4),
  ];
  steps.forEach((step, k) => {
    if (k === arrivesAt) network.useKernel(kernel);
    step();
  });
  if (arrivesAt >= steps.length) network.useKernel(kernel);
  return {
    answers: JSON.stringify([network.openEnds(), network.joins()]),
    members: network.memberCount,
  };
}

describe("the track network in the layout module and its TypeScript twin", () => {
  it("answer every held query, placed models asked about in place, open ends, joins, partners and the ends at each point alike over seeded runs of real catalog track, laid, duplicated where ends crowd one point, and carried by models", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    let proposed = 0;
    let crowded = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const twin = answers(new TrackNetwork(), seed);
      const rust = answers(new KernelTrackNetwork(kernel), seed);
      expect(rust).toEqual(twin);
      proposed += twin.proposals.length;
      crowded += twin.crowded;
    }
    expect(proposed).toBeGreaterThan(SEEDS);
    expect(crowded).toBeGreaterThan(0);
  });

  it("withdraw and reinsert placed models' track pieces through the finder without allocating once warm, each reinsert answering as the placed models did, on seeded models of real catalog track", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    expect({
      twin: reinsertedThroughFinder(new TrackNetwork()),
      module: reinsertedThroughFinder(new KernelTrackNetwork(kernel)),
    }).toEqual({
      twin: { bytesPerReinsert: 0, unlikePlaced: 0, members: true },
      module: { bytesPerReinsert: 0, unlikePlaced: 0, members: true },
    });
  });

  it("come back from lays, lifts, undos, restores and held withdrawals with the same slots and holders in the same order, whenever the module arrives", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    const arrivals = [ARRIVES_FIRST, ARRIVES_AFTER_START, ARRIVES_MID_EDIT];
    let asked = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const twin = restoredAnswers(new TrackNetworkService(), seed, NEVER_ARRIVES, kernel);
      const modules = arrivals.map((arrivesAt) =>
        restoredAnswers(new TrackNetworkService(), seed, arrivesAt, kernel),
      );
      expect(modules).toEqual(arrivals.map(() => twin));
      asked += twin.length;
    }
    expect(asked).toBeGreaterThan(SEEDS * RESTORE_ROUNDS);
  });

  it("replay a placement's track the same way when the finder reuses its records for a later owner, whenever the module arrives", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    const twin = reusedPlacementAnswers(new TrackNetworkService(), NEVER_ARRIVES, kernel);
    const arrivals = [ARRIVES_FIRST, ARRIVES_MID_EDIT, ARRIVES_AFTER_ALL];
    const modules = arrivals.map((arrivesAt) =>
      reusedPlacementAnswers(new TrackNetworkService(), arrivesAt, kernel),
    );

    expect(twin.members).toBeGreaterThan(0);
    expect(modules).toEqual(arrivals.map(() => twin));
  });
});

class FrameRecordingNetwork extends TrackNetwork {
  readonly frames: number[] = [];

  override insert(member: NetworkMember): void {
    this.frames.push(member.frame);
    super.insert(member);
  }
}

it("gives the runs of placed models network frames that stay small integers under pointer compression, as Chrome stores them", () => {
  const network = new FrameRecordingNetwork();
  const finder = new TrackEndFinder(network);
  const random = new Seeded(RUN_FRAME_SEED);
  for (let owner = 0; owner < RUN_FRAME_MODELS; owner++) {
    finder.insert(modelWithSomeDoubledEnds(random), latticePose(random), owner);
  }
  const runFrames = network.frames.filter((frame) => frame !== WORLD_NETWORK_FRAME);

  expect({
    placedSomeRuns: runFrames.length > 0,
    outsideSmallIntegers: runFrames.filter(
      (frame) => frame < 0 || frame >= SMALL_INTEGERS_UNDER_POINTER_COMPRESSION,
    ),
  }).toEqual({ placedSomeRuns: true, outsideSmallIntegers: [] });
});
