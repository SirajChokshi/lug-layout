import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import {
  ConnectionSolver,
  ConnectorTable,
  ModelConnectors,
  SnapMating,
  SnapShapes,
  type KernelHeld,
  type LatticePose,
  type LayoutKernel,
  type SolverFamily,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import { layoutKernelForTests } from "./layout-module.test-support.ts";

const tableKernel = await layoutKernelForTests();

const CONSTRUCTION_CALLS = 1_000;
const MEASURED = { windowCalls: 10_000, warmWindows: 2, windows: 5 };
const ALLOCATES_NOTHING = Array.from({ length: MEASURED.windows }, (): HeapAllocation => ({
  young: 0,
  old: 0,
  collections: 0,
}));
const HELD_PART = 1;
const HELD_PLACEMENT = 20;
const STUD_LDU = 20;
const NEAR = { min: [-4000, -4000, -4000], max: [4000, 4000, 4000] } as const;
const HALF_STUD_LDU = 10;
const PLACED_OWNER = 7;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;

interface MateCountCase {
  readonly placed: string;
  readonly held: string;
  readonly poses: readonly [LatticePose, LatticePose];
  readonly families: ReadonlyArray<SolverFamily>;
}

const STUDS_UNDER_A_BRICK_ON_A_PLATE: MateCountCase = {
  placed: "ldraw:3958",
  held: "ldraw:3001",
  poses: [
    { x: 0, z: 0, yPlates: 3, rot: 0 },
    { x: STUD_LDU, z: STUD_LDU, yPlates: 3, rot: 1 },
  ],
  families: ["studs"],
};
const STUDS_IN_THE_TUBES_OF_A_BRICK_ABOVE: MateCountCase = {
  placed: "ldraw:3001",
  held: "ldraw:3001",
  poses: [
    { x: HALF_STUD_LDU, z: HALF_STUD_LDU, yPlates: -3, rot: 0 },
    { x: -HALF_STUD_LDU, z: HALF_STUD_LDU, yPlates: -3, rot: 1 },
  ],
  families: ["sparse"],
};

async function kernelHoldingAPartWithNoFaces(): Promise<LayoutKernel> {
  const layout = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const noFaces = { count: 0, shape: [], gender: [], origin: [], axis: [] };
  expect(layout.partLoad(HELD_PART, noFaces, new SnapShapes())).toEqual({
    kind: "loaded",
    faces: 0,
  });
  return layout;
}

async function officialModel(part: string, mating: SnapMating): Promise<ModelConnectors> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const connectors = await container.get(PART_BUNDLE_LOADER).loadPartConnectors("standard", part);
  if (!connectors) throw new Error(`the bundle ships no connectors for ${part}`);
  return ModelConnectors.fromParts(
    [ConnectorTable.fromColumns(connectors, mating.shapes, part)],
    { count: 1, partIndex: [0], matrices: Float64Array.from(IDENTITY) },
    { kernel: tableKernel, shapes: mating.shapes },
  );
}

function matesAt(
  solver: ConnectionSolver,
  placed: ModelConnectors,
  held: ModelConnectors,
  poses: ReadonlyArray<LatticePose>,
): number[] {
  solver.insert(placed, { x: 0, z: 0, yPlates: 0, rot: 0 }, PLACED_OWNER);
  return poses.map((pose) => solver.votes(held, pose));
}

async function measuredMateCounts(test: MateCountCase) {
  const mating = new SnapMating(new SnapShapes());
  const placed = await officialModel(test.placed, mating);
  const held = await officialModel(test.held, mating);
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const solver = new ConnectionSolver(mating, test.families).useKernel(kernel);
  const first = matesAt(solver, placed, held, test.poses);
  const [here, there] = test.poses;
  let pose = here;
  let fewest = Number.POSITIVE_INFINITY;
  const count = (): void => {
    pose = pose === here ? there : here;
    fewest = Math.min(fewest, solver.votes(held, pose));
  };

  const windows = allocationWindows(count, MEASURED);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });

  return { windows, constructed, first, fewest };
}

function withoutAllocating(first: ReadonlyArray<number>) {
  return { windows: ALLOCATES_NOTHING, constructed: 0, first, fewest: Math.min(...first) };
}

function heldAt(x: number, rot: number): KernelHeld {
  return { placement: HELD_PLACEMENT, part: HELD_PART, pose: { x, z: -x, yPlates: rot, rot } };
}

it("counts what a held part joins at one pose without allocating, with inlining off", async () => {
  const layout = await kernelHoldingAPartWithNoFaces();
  const here = heldAt(STUD_LDU, 1);
  const there = heldAt(-STUD_LDU, 3);
  let held = here;
  let largest = -1;
  const count = (): void => {
    held = held === here ? there : here;
    const counted = layout.countHeld(held, NEAR);
    if (typeof counted === "number" && counted > largest) largest = counted;
  };

  const windows = allocationWindows(count, MEASURED);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });

  expect({ windows, constructed, largest }).toEqual({
    windows: ALLOCATES_NOTHING,
    constructed: 0,
    largest: 0,
  });
});

it("counts a held model's stud mates on the layout module's stud lattice without allocating, with inlining off", async () => {
  const measured = await measuredMateCounts(STUDS_UNDER_A_BRICK_ON_A_PLATE);

  expect(measured).toEqual(withoutAllocating(measured.first));
  expect(Math.min(...measured.first)).toBeGreaterThan(0);
});

it("counts a held model's mates on the layout module's sparse finder without allocating, with inlining off", async () => {
  const measured = await measuredMateCounts(STUDS_IN_THE_TUBES_OF_A_BRICK_ABOVE);

  expect(measured).toEqual(withoutAllocating(measured.first));
  expect(Math.min(...measured.first)).toBeGreaterThan(0);
});
