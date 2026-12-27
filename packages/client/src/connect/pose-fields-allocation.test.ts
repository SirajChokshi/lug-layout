import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { CandidatePoses, ModelConnectors, type LatticePose, type PlacementPose } from "@brr/domain";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  installTestLayoutKernel,
  layoutKernelForTests,
} from "../layout/layout-module.test-support.ts";
import { relativePose } from "../edit/group-transform.ts";
import { CONNECTION_SOLVER, PLACEMENT_SEARCH, SNAP_MATING } from "../tokens.ts";
import { PlacementSearch } from "./placement-search.ts";

const tableKernel = await layoutKernelForTests();

const WINDOW_CALLS = 100;
const WARM_WINDOWS = 400;
const WINDOWS = 20;
const TEST_TIMEOUT_MS = 5_000;
const NOTHING: HeapAllocation = { young: 0, old: 0, collections: 0 };
const HELD_MEMBER: PlacementPose = { refId: 7, colorId: 4, x: 200, z: -9020, yPlates: 3, rot: 1 };
const HALF_TURNED_FRAME: PlacementPose = {
  refId: 3,
  colorId: 0,
  x: 200,
  z: 40,
  yPlates: 0,
  rot: 2,
};
const JOIN_CELLS = 1;

async function placementPathShapes(): Promise<{
  readonly votesAt: (pose: LatticePose) => number;
  readonly shapes: readonly [LatticePose, ...LatticePose[]];
}> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  await installTestLayoutKernel(container);
  const search = container.get(PLACEMENT_SEARCH);
  if (!(search instanceof PlacementSearch))
    throw new Error("the placement search is another class");
  const solver = container.get(CONNECTION_SOLVER);
  const model = ModelConnectors.fromParts(
    [],
    { count: 0, partIndex: [], matrices: new Float64Array(0) },
    { kernel: tableKernel, shapes: container.get(SNAP_MATING).shapes },
  );

  const member = relativePose(HELD_MEMBER, HALF_TURNED_FRAME);
  const joinWindow = {
    x: member.x,
    z: member.z,
    yPlates: 0,
    rot: 0,
    cells: JOIN_CELLS,
    plates: 0,
    turns: 1,
  };
  const candidates = new CandidatePoses();
  candidates.add(member.x, member.z, member.yPlates, member.rot);
  const candidate = solver["at"](candidates, 0);

  return {
    votesAt: (pose) => solver.votes(model, pose),
    shapes: [member, joinWindow, candidate],
  };
}

it(
  "reads each pose shape the placement path builds at one pose check without boxing a field, so the checks of a held paste's search allocate nothing",
  async () => {
    const { votesAt, shapes } = await placementPathShapes();
    let next = 0;
    let votes = 0;

    const windows = allocationWindows(
      () => {
        votes += votesAt(shapes[next] ?? shapes[0]);
        next = next + 1 === shapes.length ? 0 : next + 1;
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );

    expect({ windows, votes }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      votes: 0,
    });
  },
  TEST_TIMEOUT_MS,
);
