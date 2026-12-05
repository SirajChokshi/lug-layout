import {
  CandidatePoses,
  KernelTrackNetwork,
  MateReport,
  TrackEndFinder,
  TrackNetwork,
  type TrackNetworkIndex,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { beforeAll, describe, expect, it } from "vitest";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import {
  laidMembers,
  loadTrackNetworkScene,
  modelOf,
  Seeded,
} from "./track-network-parity.test-support.ts";

beforeAll(loadTrackNetworkScene);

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
