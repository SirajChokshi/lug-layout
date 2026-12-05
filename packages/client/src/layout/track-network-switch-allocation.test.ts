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
import { beforeAll, expect, it } from "vitest";
import { allocationWindows, quietWindows } from "./allocation-windows.test-support.ts";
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
  return {
    windows: allocationWindows(switches, { warmUp: WARM_WINDOWS, measured: MEASURED_WINDOWS }),
    answeredBoth: answered.proposals > 0 && answered.counts > 0,
  };
}

it("switches a held model between two models' track and back, ranking each, without allocating once warm, in the TypeScript twin and the layout module alike", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const quiet = quietWindows(MEASURED_WINDOWS);

  expect({
    twin: switchingHeldTrack(new TrackNetwork()),
    module: switchingHeldTrack(new KernelTrackNetwork(kernel)),
  }).toEqual({
    twin: { windows: quiet, answeredBoth: true },
    module: { windows: quiet, answeredBoth: true },
  });
});
