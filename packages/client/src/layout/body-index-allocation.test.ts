import { NO_OVERLAP, type CellVolumes, type LatticePose, type OverlapHit } from "@brr/domain";
import { BRICK_LDU, PLATE_LDU, STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { GCProfiler, getHeapSpaceStatistics } from "node:v8";
import { expect, it } from "vitest";
import {
  TsBodyIndex,
  type BodyExemptions,
  type HeldCells,
  type IBodyIndex,
  type ZoneCovers,
} from "../connect/body-index.ts";
import { KernelBodyIndex } from "../connect/kernel-body-index.ts";
import { PosedCells } from "../connect/posed-cells.ts";
import { cellVolumes } from "./boxed-volumes.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const MEASURING_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const UNCOUNTED_SPACES: ReadonlySet<string> = new Set(["read_only_space"]);
const QUERIES_PER_WINDOW = 2_000;
const WARM_WINDOWS = 10;
const MEASURED_WINDOWS = 12;
const EMPTY_WINDOWS = 3;
const STANDING = 1;
const BENEATH = 2;
const OVERLAPPED = 3;
const WITHHELD = 4;
const FIRST_CELL = 0;
const TABLE_LDU = 0;
const BRICK_STUDS_LONG = 4;
const BRICK_STUDS_WIDE = 2;
const ORIGIN: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };

interface WindowBytes {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

function minorCollector(): (options: { type: "minor" }) => void {
  const collect = (globalThis as { gc?: (options: { type: "minor" }) => void }).gc;
  const missing = MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${MEASURING_FLAGS.join(" ")}; missing ${missing.join(" ") || "gc"}`,
    );
  }
  return collect;
}

function spaceBytes(young: boolean): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (UNCOUNTED_SPACES.has(space.space_name)) continue;
    if (YOUNG_SPACES.has(space.space_name) === young) bytes += space.space_used_size;
  }
  return bytes;
}

function windowBytes(collect: (options: { type: "minor" }) => void, run: () => void): WindowBytes {
  collect({ type: "minor" });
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

function brickOnAHalfPlate(): { readonly brick: CellVolumes; readonly plate: CellVolumes } {
  const long = BRICK_STUDS_LONG * STUD_LDU;
  const wide = BRICK_STUDS_WIDE * STUD_LDU;
  return {
    brick: cellVolumes([0, 0, 0, long, BRICK_LDU, wide]),
    plate: cellVolumes([0, -PLATE_LDU, 0, long / 2, 0, wide]),
  };
}

function coveredOnOddColumns(cellX: number): boolean {
  return (cellX & 1) === 1;
}

class NoCovers implements ZoneCovers {
  private readonly rects = new Int32Array(0);

  covers(): boolean {
    return false;
  }

  exempts(): boolean {
    return false;
  }

  coverRects(): Int32Array {
    return this.rects;
  }

  defer(): void {}
}

function heldAtOrigin(local: CellVolumes): HeldCells {
  return { local, pose: ORIGIN, posed: new PosedCells(0).place(local, ORIGIN) };
}

function quietWindows(queries: () => void) {
  const collect = minorCollector();
  for (let w = 0; w < WARM_WINDOWS; w++) queries();
  const empty = Array.from({ length: EMPTY_WINDOWS }, () => windowBytes(collect, nothing));
  const readOverhead = empty[EMPTY_WINDOWS - 1]?.young ?? 0;
  const measured = Array.from({ length: MEASURED_WINDOWS }, () => windowBytes(collect, queries));
  return {
    young: measured.map((window) => window.young - readOverhead),
    old: measured.map((window) => window.old),
    collections: measured.map((window) => window.collections),
  };
}

const QUERIES_RUN = (WARM_WINDOWS + MEASURED_WINDOWS) * QUERIES_PER_WINDOW;

function standingQueries(index: IBodyIndex) {
  const { brick, plate } = brickOnAHalfPlate();
  index.add(STANDING, brick, ORIGIN);
  index.add(BENEATH, plate, ORIGIN);
  const held = heldAtOrigin(brick);
  let stood = 0;
  const queries = (): void => {
    for (let q = 0; q < QUERIES_PER_WINDOW; q++) {
      if (index.standsOnTable(held, STANDING, TABLE_LDU, coveredOnOddColumns)) stood++;
    }
  };
  return { ...quietWindows(queries), stoodEveryQuery: stood === QUERIES_RUN };
}

function overlapQueries(index: IBodyIndex) {
  const { brick } = brickOnAHalfPlate();
  index.add(WITHHELD, brick, ORIGIN);
  index.add(OVERLAPPED, brick, ORIGIN);
  const held = heldAtOrigin(brick);
  const exempt: BodyExemptions = {
    moving: STANDING,
    withheld: new Set([WITHHELD]),
    zones: new NoCovers(),
  };
  const hints = Int32Array.of(NO_OVERLAP, FIRST_CELL);
  const hit: OverlapHit = {
    owner: 0,
    instance: 0,
    bottomLdu: 0,
    topLdu: 0,
    cellX: 0,
    cellZ: 0,
    candidateInstance: 0,
    candidateBottomLdu: 0,
    candidateTopLdu: 0,
  };
  let fromCells = 0;
  let fromHints = 0;
  const queries = (): void => {
    for (let q = 0; q < QUERIES_PER_WINDOW; q++) {
      if (index.firstOverlapFrom(held, exempt, hit) !== NO_OVERLAP && hit.owner === OVERLAPPED) {
        fromCells++;
      }
      if (
        index.firstOverlapAtHints(held, hints, exempt, hit) === FIRST_CELL &&
        hit.owner === OVERLAPPED
      ) {
        fromHints++;
      }
    }
  };
  return {
    ...quietWindows(queries),
    blockedFromCellsEveryQuery: fromCells === QUERIES_RUN,
    blockedFromHintsEveryQuery: fromHints === QUERIES_RUN,
  };
}

it("asks whether a placement stands on the table without allocating once warm, past covered cells and one held up from beneath, in the TypeScript volumes and the layout module alike", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const none = Array.from({ length: MEASURED_WINDOWS }, () => 0);

  expect({
    typescript: standingQueries(new TsBodyIndex()),
    module: standingQueries(new KernelBodyIndex(kernel)),
  }).toEqual({
    typescript: { young: none, old: none, collections: none, stoodEveryQuery: true },
    module: { young: none, old: none, collections: none, stoodEveryQuery: true },
  });
});

it("finds what blocks a held brick, from its own cells and from a remembered hint cell, past a withheld brick in the same place, without allocating once warm, in the TypeScript volumes and the layout module alike", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const none = Array.from({ length: MEASURED_WINDOWS }, () => 0);
  const quietAndBlocked = {
    young: none,
    old: none,
    collections: none,
    blockedFromCellsEveryQuery: true,
    blockedFromHintsEveryQuery: true,
  };

  expect({
    typescript: overlapQueries(new TsBodyIndex()),
    module: overlapQueries(new KernelBodyIndex(kernel)),
  }).toEqual({ typescript: quietAndBlocked, module: quietAndBlocked });
});
