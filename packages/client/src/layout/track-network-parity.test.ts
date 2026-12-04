import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  CandidatePoses,
  KernelTrackNetwork,
  LAID_TRACK_OWNER,
  MateReport,
  ModelConnectors,
  NO_TRACK_INSTANCE,
  TrackEndFinder,
  TrackNetwork,
  WORLD_TRACK_FRAME,
  WORLD_TRACK_RUN,
  type LatticePose,
  type ModelTrackPiece,
  type LayoutKernel,
  type NetworkMember,
  type SnapMating,
  type SnapWindow,
  type TrackNetworkIndex,
} from "@brr/domain";
import { POSE16_IDENTITY, STUD_LDU, composePose16, pose16, zeta16, type Pose16 } from "@brr/math";
import type { TrackCatalog } from "@brr/schema/bundle";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { openTrackEnds } from "../connect/model-track-ends.ts";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import { SNAP_MATING } from "../tokens.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import { TrackNetworkService } from "./track-network.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const SEEDS = 40;
const REINSERT_SEED = 1328;
const PLACED_MODELS = 6;
const REINSERT_WARM_WINDOWS = 5;
const REINSERT_WINDOWS = 5;
const REINSERTS_PER_WINDOW = 500;
const RUN_PARTS = ["ldraw:74746", "ldraw:74747", "ldraw:75541-f1", "ldraw:75542-f2", "ldraw:53401"];
const NO_INSTANCES = { count: 0, partIndex: new Int32Array(0), matrices: new Float64Array(0) };

function medianOf(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class Seeded {
  constructor(private state: number) {}

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state;
  }

  below(n: number): number {
    return this.next() % n;
  }

  pick<T>(items: ReadonlyArray<T>): T {
    const item = items[this.below(items.length)];
    if (item === undefined) throw new Error("picked from an empty list");
    return item;
  }
}

let trackCatalog: TrackCatalog;
let mating: SnapMating;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  trackCatalog = (await container.get(PART_BUNDLE_LOADER).load("standard", () => false))
    .trackCatalog;
  mating = container.get(SNAP_MATING);
});

function piece(partId: string): TrackCatalog["pieces"][number] {
  const found = trackCatalog.pieces.find((candidate) => candidate.part === partId);
  if (!found) throw new Error(`${partId} is not in the track catalog`);
  return found;
}

function startPose(random: Seeded): Pose16 {
  const position = [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];
  position[0] = BigInt(random.below(41) - 20);
  position[4] = BigInt(random.below(41) - 20);
  return pose16(zeta16(position), random.below(4) * 4);
}

function run(random: Seeded, length: number): Array<readonly [string, Pose16]> {
  const parts = Array.from({ length }, () => random.pick(RUN_PARTS));
  return chainedPoses({ parts: [], trackCatalog }, startPose(random), parts);
}

function laidMembers(random: Seeded, firstPiece: number): NetworkMember[] {
  const yPlates = random.below(3) === 0 ? 1 : 0;
  return run(random, 1 + random.below(6)).map(([partId, placement], k) => ({
    owner: LAID_TRACK_OWNER,
    piece: firstPiece + k,
    instance: NO_TRACK_INSTANCE,
    frame: WORLD_TRACK_FRAME.id,
    yPlates,
    ownerFrame: POSE16_IDENTITY,
    placement,
    ends: piece(partId).connectors.map((connector) => ({ pose: connector.pose, risePlates: 0 })),
  }));
}

function modelOf(random: Seeded): ModelConnectors {
  const inRun = random.below(4) === 0;
  const pieces: ModelTrackPiece[] = run(random, 1 + random.below(4)).map(
    ([partId, placement], instance) => ({
      ends: piece(partId).connectors.map((connector) => composePose16(placement, connector.pose)),
      yPlates: 0,
      run: inRun && instance > 0 ? 0 : WORLD_TRACK_RUN,
      instance,
    }),
  );
  const first = pieces[0];
  const repeated = first && random.below(5) === 0 ? [...pieces, first] : pieces;
  return ModelConnectors.fromParts([], NO_INSTANCES, mating, openTrackEnds(repeated), repeated);
}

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
    model: modelOf(random),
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
  const model = modelOf(random);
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

const HOVER_SEED = 1224;
const HOVER_LAID_RUNS = 4;
const HOVER_WARM_WINDOWS = 20;
const HOVER_WINDOWS = 5;
const MOVES_PER_WINDOW = 200;
const HOVER_CELLS = 24;

function nothing(): void {}

function leastOf(values: ReadonlyArray<number>): number {
  return values.reduce((least, value) => Math.min(least, value), Number.POSITIVE_INFINITY);
}

function hoveringHeldTrack(network: TrackNetworkIndex) {
  const random = new Seeded(HOVER_SEED);
  const finder = new TrackEndFinder(network);
  let laidPiece = 0;
  for (let r = 0; r < HOVER_LAID_RUNS; r++) {
    for (const member of laidMembers(random, laidPiece)) network.insert(member);
    laidPiece += 8;
  }
  const held = modelOf(random);
  const out = new CandidatePoses();
  const report = new MateReport();
  const aimed = {
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
    cells: HOVER_CELLS,
    plates: 2,
    turns: 4,
  };
  const at = { x: 0, z: 0, yPlates: 0, rot: 0 };
  const answered = { proposals: 0, counts: 0, mates: 0 };
  const moveTo = (x: number, z: number) => {
    aimed.x = x;
    aimed.z = z;
    out.clear();
    finder.propose(held, aimed, out);
    answered.proposals += out.count;
    at.x = out.x[0] ?? x;
    at.z = out.z[0] ?? z;
    at.yPlates = out.yPlates[0] ?? 0;
    at.rot = out.rot[0] ?? 0;
    answered.counts += finder.count(held, at);
    report.clear();
    finder.mates(held, at, report);
    answered.mates += report.count;
  };
  const moves = () => {
    for (let move = 0; move < MOVES_PER_WINDOW; move++) {
      moveTo((move % 40) * STUD_LDU, ((move * 7) % 40) * STUD_LDU);
    }
  };
  for (let warm = 0; warm < HOVER_WARM_WINDOWS; warm++) moves();
  const windows = Array.from(
    { length: HOVER_WINDOWS },
    () => youngAllocatedBy(moves).bytes - youngAllocatedBy(nothing).bytes,
  );
  return {
    bytesPerMove: Math.max(Math.round(leastOf(windows) / MOVES_PER_WINDOW), 0),
    answeredSomething: answered.proposals > 0 && answered.counts > 0 && answered.mates > 0,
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

  it("answer a held model's hover queries, move after move over laid catalog track, without allocating once warm", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));

    expect({
      twin: hoveringHeldTrack(new TrackNetwork()),
      module: hoveringHeldTrack(new KernelTrackNetwork(kernel)),
    }).toEqual({
      twin: { bytesPerMove: 0, answeredSomething: true },
      module: { bytesPerMove: 0, answeredSomething: true },
    });
  });
});
