import {
  CandidatePoses,
  KernelTrackNetwork,
  TrackEndFinder,
  TrackNetwork,
  type ModelConnectors,
  type TrackNetworkIndex,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { GCProfiler, getHeapSpaceStatistics } from "node:v8";
import { beforeAll, expect, it } from "vitest";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import {
  laidMembers,
  loadTrackNetworkScene,
  modelOf,
  Seeded,
} from "./track-network-parity.test-support.ts";

beforeAll(loadTrackNetworkScene);

const SWITCH_SEED = 4242;
const SWITCH_LAID_RUNS = 4;
const SWITCH_CELLS = 24;
const SWITCHES_PER_WINDOW = 100;
const WARM_WINDOWS = 120;
const MEASURED_WINDOWS = 8;
const EMPTY_WINDOWS = 3;
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const UNCOUNTED_SPACES: ReadonlySet<string> = new Set(["read_only_space"]);

interface WindowBytes {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

function minorGc(): void {
  const collect = (globalThis as { gc?: (options: { type: "minor" }) => void }).gc;
  if (!collect) throw new Error("run with --expose-gc");
  collect({ type: "minor" });
}

function spaceBytes(young: boolean): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (UNCOUNTED_SPACES.has(space.space_name)) continue;
    if (YOUNG_SPACES.has(space.space_name) === young) bytes += space.space_used_size;
  }
  return bytes;
}

function windowBytes(run: () => void): WindowBytes {
  minorGc();
  const profiler = new GCProfiler();
  profiler.start();
  const young = spaceBytes(true);
  const old = spaceBytes(false);
  run();
  const youngAfter = spaceBytes(true);
  const oldAfter = spaceBytes(false);
  const collections = profiler.stop().statistics.length;
  return { young: youngAfter - young, old: oldAfter - old, collections };
}

function nothing(): void {}

function switchingHeldTrack(network: TrackNetworkIndex) {
  const random = new Seeded(SWITCH_SEED);
  const finder = new TrackEndFinder(network);
  let laidPiece = 0;
  for (let r = 0; r < SWITCH_LAID_RUNS; r++) {
    for (const member of laidMembers(random, laidPiece)) network.insert(member);
    laidPiece += 8;
  }
  const first = modelOf(random);
  const second = modelOf(random);
  const out = new CandidatePoses();
  const aimed = { x: 0, z: 0, yPlates: 0, rot: 0, cells: SWITCH_CELLS, plates: 2, turns: 4 };
  const at = { x: 0, z: 0, yPlates: 0, rot: 0 };
  const answered = { proposals: 0, counts: 0 };
  let step = 0;
  const rank = (model: ModelConnectors) => {
    aimed.x = (step % 40) * STUD_LDU;
    aimed.z = ((step * 7) % 40) * STUD_LDU;
    step++;
    out.clear();
    finder.propose(model, aimed, out);
    answered.proposals += out.count;
    at.x = out.x[0] ?? aimed.x;
    at.z = out.z[0] ?? aimed.z;
    at.yPlates = out.yPlates[0] ?? 0;
    at.rot = out.rot[0] ?? 0;
    answered.counts += finder.count(model, at);
  };
  const switches = () => {
    for (let k = 0; k < SWITCHES_PER_WINDOW; k++) {
      rank(first);
      rank(second);
    }
  };
  for (let w = 0; w < WARM_WINDOWS; w++) switches();
  const empty = Array.from({ length: EMPTY_WINDOWS }, () => windowBytes(nothing));
  const readOverhead = empty[EMPTY_WINDOWS - 1]?.young ?? 0;
  const measured = Array.from({ length: MEASURED_WINDOWS }, () => windowBytes(switches));
  return {
    young: measured.map((window) => window.young - readOverhead),
    old: measured.map((window) => window.old),
    collections: measured.map((window) => window.collections),
    answeredBoth: answered.proposals > 0 && answered.counts > 0,
  };
}

it("switches a held model between two models' track and back, ranking each, without allocating once warm, in the TypeScript twin and the layout module alike", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const none = Array.from({ length: MEASURED_WINDOWS }, () => 0);

  expect({
    twin: switchingHeldTrack(new TrackNetwork()),
    module: switchingHeldTrack(new KernelTrackNetwork(kernel)),
  }).toEqual({
    twin: { young: none, old: none, collections: none, answeredBoth: true },
    module: { young: none, old: none, collections: none, answeredBoth: true },
  });
});
