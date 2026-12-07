import {
  CandidatePoses,
  KernelTrackNetwork,
  MateReport,
  TrackEndFinder,
  TrackNetwork,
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
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import { TrackNetworkService } from "./track-network.ts";
import {
  laidMembers,
  loadTrackNetworkScene,
  modelOf,
  Seeded,
} from "./track-network-parity.test-support.ts";

const SEEDS = 40;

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
}

function answers(network: TrackNetworkIndex, seed: number): Answers {
  const random = new Seeded(seed);
  const finder = new TrackEndFinder(network);
  let next = 0;
  for (let r = 0; r < 4; r++) {
    for (const member of laidMembers(random, next)) network.insert(member);
    next += 8;
  }
  const placed: Array<readonly [ModelConnectors, LatticePose, number]> = [];
  for (let owner = 0; owner < 6; owner++) {
    const model = modelOf(random);
    const pose = latticePose(random);
    finder.insert(model, pose, owner);
    placed.push([model, pose, owner]);
  }
  const joining = new CandidatePoses();
  for (let owner = 100; owner < 104; owner++) {
    const model = modelOf(random);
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
    const held = modelOf(random);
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
  return {
    proposals,
    counts,
    mates,
    joinsPart,
    openEnds: JSON.stringify(network.openEnds()),
    joins: network.joins(),
    members: network.memberCount,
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
    const held = modelOf(random);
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
    finder.insert(modelOf(random), latticePose(random), owner);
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

describe("the track network in the layout module and its TypeScript twin", () => {
  it("answer every held query, placed models asked about in place, open ends and joins alike over seeded runs of real catalog track, laid and carried by models", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    let proposed = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const twin = answers(new TrackNetwork(), seed);
      const rust = answers(new KernelTrackNetwork(kernel), seed);
      expect(rust).toEqual(twin);
      proposed += twin.proposals.length;
    }
    expect(proposed).toBeGreaterThan(SEEDS);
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
});
