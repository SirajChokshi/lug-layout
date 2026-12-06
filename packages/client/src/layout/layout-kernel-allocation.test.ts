import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  CONNECTOR_WORDS_FORMAT,
  ConnectorTable,
  LatticeStudFinder,
  ModelConnectors,
  SnapMating,
  SnapShapes,
  type KernelHeld,
  type LatticePose,
  type LayoutKernel,
  type PlacementNamingFinder,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { StudFinder } from "../connect/stud-finder.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const ALLOCATION_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const WARMUP_CALLS = 20_000;
const WINDOW_CALLS = 10_000;
const WINDOWS = 5;
const CONSTRUCTION_CALLS = 1_000;
const YOUNG_GENERATION: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);

const HELD_PART = 1;
const HELD_PLACEMENT = 20;
const POSE_WORDS = 4;
const POSES = 16;
const QUARTER_TURNS = 4;
const STUD_LDU = 20;
const NEAR = { min: [-4000, -4000, -4000], max: [4000, 4000, 4000] } as const;
const PLACED_PLATE = "ldraw:3958";
const HELD_BRICK = "ldraw:3001";
const PLATE_OWNER = 7;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;
const ON_THE_PLATE: LatticePose = { x: 0, z: 0, yPlates: 3, rot: 0 };
const TURNED_ON_THE_PLATE: LatticePose = { x: STUD_LDU, z: STUD_LDU, yPlates: 3, rot: 1 };

function youngUsed(spaces: ReadonlyArray<HeapSpaceStatistics>): number {
  let bytes = 0;
  for (const space of spaces) {
    if (YOUNG_GENERATION.has(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function youngBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_GENERATION.has(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function youngAllocatedBy(run: () => void): number {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngBytes();
  run();
  const after = youngBytes();
  const collections: GCProfilerResult["statistics"] = profiler.stop().statistics;
  let bytes = 0;
  let segmentStart = before;
  for (const collection of collections) {
    bytes += youngUsed(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = youngUsed(collection.afterGC.heapSpaceStatistics);
  }
  return bytes + after - segmentStart;
}

function medianBytesPerCall(call: () => void): number {
  const collect = globalThis.gc;
  const missing = ALLOCATION_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${ALLOCATION_FLAGS.join(" ")}; missing ${missing.join(" ") || "gc"}`,
    );
  }
  for (let i = 0; i < WARMUP_CALLS; i++) call();
  const perCall: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    collect();
    const bytes = youngAllocatedBy(() => {
      for (let i = 0; i < WINDOW_CALLS; i++) call();
    });
    perCall.push(Math.round(bytes / WINDOW_CALLS));
  }
  return perCall.toSorted((a, b) => a - b)[Math.floor(WINDOWS / 2)] ?? Number.NaN;
}

async function kernelHoldingAPartWithNoFaces(): Promise<LayoutKernel> {
  const layout = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  expect(layout.partLoad(HELD_PART, Uint32Array.of(CONNECTOR_WORDS_FORMAT, 0, 0, 0))).toEqual({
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
    mating,
  );
}

function studMates(finder: PlacementNamingFinder, plate: ModelConnectors, brick: ModelConnectors) {
  finder.insert(plate, { x: 0, z: 0, yPlates: 0, rot: 0 }, PLATE_OWNER);
  finder.placedChanged();
  return [finder.count(brick, ON_THE_PLATE), finder.count(brick, TURNED_ON_THE_PLATE)];
}

function heldAt(x: number, rot: number): KernelHeld {
  return { placement: HELD_PLACEMENT, part: HELD_PART, pose: { x, z: -x, yPlates: rot, rot } };
}

function posesAround(): Int32Array {
  const poses = new Int32Array(POSES * POSE_WORDS);
  for (let k = 0; k < POSES; k++) {
    poses[k * POSE_WORDS] = k * STUD_LDU;
    poses[k * POSE_WORDS + 1] = -k * STUD_LDU;
    poses[k * POSE_WORDS + 2] = k % QUARTER_TURNS;
    poses[k * POSE_WORDS + 3] = k % QUARTER_TURNS;
  }
  return poses;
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

  const bytesPerCall = medianBytesPerCall(count);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });

  expect({ bytesPerCall, constructed, largest }).toEqual({
    bytesPerCall: 0,
    constructed: 0,
    largest: 0,
  });
});

it("counts what a held part joins at a batch of poses into the caller's buffer without allocating, with inlining off", async () => {
  const layout = await kernelHoldingAPartWithNoFaces();
  const poses = posesAround();
  const out = new Uint32Array(POSES).fill(1);
  const held = { placement: HELD_PLACEMENT, part: HELD_PART };
  const count = (): void => {
    layout.countHeldPoses(held, poses, POSES, NEAR, out);
  };

  const bytesPerCall = medianBytesPerCall(count);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });
  const answered = layout.countHeldPoses(held, poses, POSES, NEAR, out);

  expect({ bytesPerCall, constructed, intoOut: answered === out, out }).toEqual({
    bytesPerCall: 0,
    constructed: 0,
    intoOut: true,
    out: new Uint32Array(POSES),
  });
});

it("counts a held model's stud mates on the layout module's stud lattice without allocating, with inlining off", async () => {
  const mating = new SnapMating(new SnapShapes());
  const plate = await officialModel(PLACED_PLATE, mating);
  const brick = await officialModel(HELD_BRICK, mating);
  const studs = new StudFinder(mating);
  studs.useKernel(await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout"))));
  const expected = studMates(new LatticeStudFinder(mating), plate, brick);
  const first = studMates(studs, plate, brick);
  let pose = ON_THE_PLATE;
  let fewest = Number.POSITIVE_INFINITY;
  const count = (): void => {
    pose = pose === ON_THE_PLATE ? TURNED_ON_THE_PLATE : ON_THE_PLATE;
    fewest = Math.min(fewest, studs.count(brick, pose));
  };

  const bytesPerCall = medianBytesPerCall(count);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });

  expect({ bytesPerCall, constructed, onKernel: studs.onKernel, first, fewest }).toEqual({
    bytesPerCall: 0,
    constructed: 0,
    onKernel: true,
    first: expected,
    fewest: Math.min(...expected),
  });
  expect(Math.min(...expected)).toBeGreaterThan(0);
});
