import {
  KernelTrackNetwork,
  TrackEndFinder,
  TrackNetwork,
  WORLD_NETWORK_FRAME,
  type LatticePose,
  type ModelConnectors,
  type NetworkMember,
  type TrackNetworkIndex,
} from "@brr/domain";
import { allocationWindows } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { beforeAll, expect, it } from "vitest";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import {
  loadTrackNetworkScene,
  modelWithSomeDoubledEnds,
  Seeded,
} from "./track-network-parity.test-support.ts";

beforeAll(loadTrackNetworkScene);

const SEEDS_WITH_RUNS = [1, 5, 9];
const PLACED_MODELS = 6;
const REINSERTS_PER_WINDOW = 3_000;
const WARM_WINDOWS = 2;
const MEASURED_WINDOWS = 10;
const QUIET_WINDOW = { young: 0, old: 0, collections: 0 };
const SMALL_INTEGERS_UNDER_POINTER_COMPRESSION = 2 ** 30;
const TIMEOUT_MS = 60_000;

interface PlacedModel {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
  readonly owner: number;
}

function collectSetupGarbage(): void {
  globalThis.gc?.();
}

function placedModels(seed: number): PlacedModel[] {
  const random = new Seeded(seed);
  return Array.from({ length: PLACED_MODELS }, (_, k) => ({
    model: modelWithSomeDoubledEnds(random),
    pose: {
      x: (random.below(81) - 40) * STUD_LDU,
      z: (random.below(81) - 40) * STUD_LDU,
      yPlates: random.below(2),
      rot: random.below(4),
    },
    owner: k + 1,
  }));
}

class FrameRecordingNetwork extends TrackNetwork {
  readonly frames: number[] = [];

  override insert(member: NetworkMember): void {
    this.frames.push(member.frame);
    super.insert(member);
  }
}

function runFramesOf(placed: ReadonlyArray<PlacedModel>): number[] {
  const network = new FrameRecordingNetwork();
  const finder = new TrackEndFinder(network);
  for (const { model, pose, owner } of placed) finder.insert(model, pose, owner);
  return network.frames.filter((frame) => frame !== WORLD_NETWORK_FRAME);
}

function reinsertingThroughFinder(network: TrackNetworkIndex, placed: ReadonlyArray<PlacedModel>) {
  const finder = new TrackEndFinder(network);
  for (const { model, pose, owner } of placed) finder.insert(model, pose, owner);
  const networkAnswers = () =>
    JSON.stringify([network.openEnds(), network.joins(), network.memberCount]);
  const placedAnswers = networkAnswers();
  let reinserts = 0;
  const withdrawAndReinsert = () => {
    const placing = placed[reinserts % placed.length];
    reinserts++;
    if (!placing) return;
    finder.withdraw(placing.model, placing.pose, placing.owner);
    finder.insert(placing.model, placing.pose, placing.owner);
  };
  collectSetupGarbage();
  const windows = allocationWindows(withdrawAndReinsert, {
    windowCalls: REINSERTS_PER_WINDOW,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });
  return { windows, answersAsPlaced: networkAnswers() === placedAnswers };
}

it(
  "withdraws and reinserts placed models' track pieces, runs included, through the finder without allocating once warm, in the TypeScript twin and the layout module alike, giving the runs frames that Chrome keeps as small integers",
  async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    const quiet = {
      windows: Array.from({ length: MEASURED_WINDOWS }, () => QUIET_WINDOW),
      answersAsPlaced: true,
    };
    const seeds = SEEDS_WITH_RUNS.map((seed) => {
      const placed = placedModels(seed);
      const runFrames = runFramesOf(placed);
      return {
        seed,
        placedRuns: runFrames.length > 0,
        runFramesPastSmallIntegers: runFrames.filter(
          (frame) => frame < 0 || frame >= SMALL_INTEGERS_UNDER_POINTER_COMPRESSION,
        ),
        twin: reinsertingThroughFinder(new TrackNetwork(), placed),
        module: reinsertingThroughFinder(new KernelTrackNetwork(kernel), placed),
      };
    });

    expect(seeds).toEqual(
      SEEDS_WITH_RUNS.map((seed) => ({
        seed,
        placedRuns: true,
        runFramesPastSmallIntegers: [],
        twin: quiet,
        module: quiet,
      })),
    );
  },
  TIMEOUT_MS,
);
