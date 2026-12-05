import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { STUD_LDU } from "@brr/math";
import type { LatticePose } from "@brr/domain";
import { Container } from "inversify";
import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { fixtureBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { CONNECTOR_TABLES, PLACEABLE_CATALOG, PLACEMENT_SEARCH } from "../tokens.ts";
import { FrozenTechnic } from "./frozen-technic.ts";
import { partBoxes } from "./part-boxes.ts";
import { FrozenVolumes } from "./placeable-volumes.ts";
import { placementChoice, type IPlacementSearch } from "./placement-search.ts";
import { StudSolids } from "./stud-solids.ts";

const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const COUNTED_SPACES: ReadonlySet<string> = new Set([
  "new_space",
  "new_large_object_space",
  "old_space",
  "large_object_space",
]);
const WARMUP_CALLS = 20_000;
const WINDOW_CALLS = 2_000;
const MAX_WINDOWS = 40;
const SETTLE_WINDOWS = 2;
const CHURN_ENTRIES = 16;
const BASEPLATE = 100;
const SEATED = [101, 102, 103];
const STACKED = 104;
const TABLE_Y_PLATES = 0;
const BRICK_PLATES = 3;
const OFFICIAL_BASEPLATE = "generated:baseplate-3811";
const OFFICIAL_BRICK = "generated:brick-2x4";
const NO_INSTANCES = { count: 0, partIndex: [], matrices: new Float64Array(0) };

interface Settled {
  readonly settled: boolean;
  readonly readings: ReadonlyArray<string>;
}

function counted(spaces: ReadonlyArray<HeapSpaceStatistics>): number {
  let bytes = 0;
  for (const space of spaces) {
    if (COUNTED_SPACES.has(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function countedNow(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (COUNTED_SPACES.has(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function allocatedBy(run: () => void): { readonly bytes: number; readonly collections: number } {
  const profiler = new GCProfiler();
  profiler.start();
  const before = countedNow();
  run();
  const after = countedNow();
  const collections: GCProfilerResult["statistics"] = profiler.stop().statistics;
  let bytes = 0;
  let segmentStart = before;
  for (const collection of collections) {
    bytes += counted(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = counted(collection.afterGC.heapSpaceStatistics);
  }
  return { bytes: bytes + after - segmentStart, collections: collections.length };
}

function minorCollection(): void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  collect({ type: "minor", execution: "sync" });
}

function nothing(): void {}

function probeOverhead(): number {
  let previous = Number.NaN;
  for (let window = 0; window < MAX_WINDOWS; window++) {
    minorCollection();
    const { bytes, collections } = allocatedBy(nothing);
    if (collections === 0 && bytes === previous) return bytes;
    previous = collections === 0 ? bytes : Number.NaN;
  }
  throw new Error(`the probe's own allocation never read the same twice in ${MAX_WINDOWS} windows`);
}

function settlesAtZero(call: () => void): Settled {
  for (let c = 0; c < WARMUP_CALLS; c++) call();
  const overhead = probeOverhead();
  const readings: string[] = [];
  let zeros = 0;
  for (let window = 0; window < MAX_WINDOWS; window++) {
    minorCollection();
    const { bytes, collections } = allocatedBy(() => {
      for (let c = 0; c < WINDOW_CALLS; c++) call();
    });
    const allocated = bytes - overhead;
    readings.push(collections === 0 ? `${allocated}` : `${allocated} (${collections} collections)`);
    zeros = collections === 0 && allocated === 0 ? zeros + 1 : 0;
    if (zeros === SETTLE_WINDOWS) return { settled: true, readings };
  }
  return { settled: false, readings };
}

async function liftScene() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fixtureBundleFetcher());
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(await container.get(PART_BUNDLE_LOADER).loadIndex("standard"));
  const tables = container.get(CONNECTOR_TABLES);
  const search = container.get(PLACEMENT_SEARCH);
  const piece = async (item: string) => {
    const placeable = await catalog.load(catalog.itemRefId(item) ?? -1);
    const { tables: parts } = await tables.load(placeable);
    const boxes = partBoxes(placeable.partBoxes);
    const model = search.model(parts, placeable.partTransforms, []);
    return {
      model,
      volumes: FrozenVolumes.ofPlaceable(placeable),
      boxes,
      technic: FrozenTechnic.ofParts(
        catalog.parts().map((part) => part.technic),
        placeable.partTransforms,
        boxes.boxes,
      ),
      studs: StudSolids.of({
        instances: NO_INSTANCES,
        parts: [],
        tables: [],
        primitiveBoxes: [],
        model,
      }),
    };
  };
  const baseplate = await piece(OFFICIAL_BASEPLATE);
  const brick = await piece(OFFICIAL_BRICK);
  const yPlates = new Int32Array(STACKED + 1);
  const place = (owner: number, held: typeof brick, pose: LatticePose): void => {
    search.add(owner, held.model, held.volumes, held.boxes, held.technic, held.studs, pose, "item");
    yPlates[owner] = pose.yPlates;
  };
  const seat = (owner: number, x: number, z: number, onYPlates: number): LatticePose => {
    const choice = placementChoice();
    const at = { x, z, yPlates: onYPlates, rot: 0, cells: 1, plates: 1, turns: 1 };
    search.search(
      brick.model,
      brick.volumes,
      brick.boxes,
      brick.technic,
      brick.studs,
      { ...at, radiusLdu: STUD_LDU, firstTurn: 0 },
      TABLE_Y_PLATES,
      null,
      choice,
    );
    if (!choice.accepted || choice.votes === 0)
      throw new Error(`no seat for ${owner} near ${x}, ${z}`);
    const pose = { x: choice.x, z: choice.z, yPlates: choice.yPlates, rot: choice.rot };
    place(owner, brick, pose);
    return pose;
  };
  place(BASEPLATE, baseplate, { x: 0, z: 0, yPlates: TABLE_Y_PLATES, rot: 0 });
  const first = seat(SEATED[0] ?? 0, 2 * STUD_LDU, 2 * STUD_LDU, TABLE_Y_PLATES);
  seat(SEATED[1] ?? 0, 8 * STUD_LDU, 2 * STUD_LDU, TABLE_Y_PLATES);
  seat(SEATED[2] ?? 0, 2 * STUD_LDU, 8 * STUD_LDU, TABLE_Y_PLATES);
  seat(STACKED, first.x, first.z, first.yPlates + BRICK_PLATES);
  return { search, restsOnTable: (owner: number) => (yPlates[owner] ?? 0) <= TABLE_Y_PLATES };
}

function liftChecks(search: IPlacementSearch, restsOnTable: (owner: number) => boolean) {
  const lifts: ReadonlyArray<ReadonlySet<number>> = [
    new Set([SEATED[1] ?? 0]),
    new Set([SEATED[0] ?? 0]),
    new Set([SEATED[0] ?? 0, STACKED]),
    new Set([SEATED[1] ?? 0, SEATED[2] ?? 0]),
  ];
  let next = 0;
  return () => {
    search.strandedByRemoval(lifts[next] ?? lifts[0] ?? new Set(), restsOnTable);
    next = (next + 1) % lifts.length;
  };
}

it("checks what lifting covered bricks off an official 3811 would strand without allocating in the young or old generation once warm, with inlining off, while the probe reads a map's clear-and-refill churn", async () => {
  const { search, restsOnTable } = await liftScene();
  const answers = [
    search.strandedByRemoval(new Set([SEATED[1] ?? 0]), restsOnTable),
    search.strandedByRemoval(new Set([SEATED[0] ?? 0]), restsOnTable),
    search.strandedByRemoval(new Set([SEATED[0] ?? 0, STACKED]), restsOnTable),
  ];
  const churned = new Map<number, number>();
  const churn = settlesAtZero(() => {
    churned.clear();
    for (let k = 0; k < CHURN_ENTRIES; k++) churned.set(k, k);
  });

  const check = settlesAtZero(liftChecks(search, restsOnTable));

  expect({ answers, churnSettled: churn.settled, check }).toEqual({
    answers: [{ kind: "none" }, { kind: "stranded", placement: STACKED }, { kind: "none" }],
    churnSettled: false,
    check: { settled: true, readings: check.readings },
  });
}, 120_000);
