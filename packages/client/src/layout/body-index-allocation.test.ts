import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { NO_OVERLAP, type CellVolumes, type LatticePose, type OverlapHit } from "@brr/domain";
import { BRICK_LDU, PLATE_LDU, STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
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

const QUERY_WINDOWS = { windowCalls: 2_000, warmWindows: 2, windows: 12 };
const QUIET: HeapAllocation = { young: 0, old: 0, collections: 0 };
const STANDING = 1;
const BENEATH = 2;
const OVERLAPPED = 3;
const WITHHELD = 4;
const FIRST_CELL = 0;
const TABLE_LDU = 0;
const BRICK_STUDS_LONG = 4;
const BRICK_STUDS_WIDE = 2;
const ORIGIN: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };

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

function standingQueries(index: IBodyIndex) {
  const { brick, plate } = brickOnAHalfPlate();
  index.add(STANDING, brick, ORIGIN);
  index.add(BENEATH, plate, ORIGIN);
  const held = heldAtOrigin(brick);
  let queries = 0;
  let stood = 0;
  const windows = allocationWindows(() => {
    queries++;
    if (index.standsOnTable(held, STANDING, TABLE_LDU, coveredOnOddColumns)) stood++;
  }, QUERY_WINDOWS);
  return { windows, stoodEveryQuery: stood === queries };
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
  let queries = 0;
  let fromCells = 0;
  let fromHints = 0;
  const windows = allocationWindows(() => {
    queries++;
    if (index.firstOverlapFrom(held, exempt, hit) !== NO_OVERLAP && hit.owner === OVERLAPPED) {
      fromCells++;
    }
    if (
      index.firstOverlapAtHints(held, hints, exempt, hit) === FIRST_CELL &&
      hit.owner === OVERLAPPED
    ) {
      fromHints++;
    }
  }, QUERY_WINDOWS);
  return {
    windows,
    blockedFromCellsEveryQuery: fromCells === queries,
    blockedFromHintsEveryQuery: fromHints === queries,
  };
}

it("asks whether a placement stands on the table without allocating once warm, past covered cells and one held up from beneath, in the TypeScript volumes and the layout module alike", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const quiet = Array.from({ length: QUERY_WINDOWS.windows }, () => QUIET);

  expect({
    typescript: standingQueries(new TsBodyIndex()),
    module: standingQueries(new KernelBodyIndex(kernel)),
  }).toEqual({
    typescript: { windows: quiet, stoodEveryQuery: true },
    module: { windows: quiet, stoodEveryQuery: true },
  });
});

it("finds what blocks a held brick, from its own cells and from a remembered hint cell, past a withheld brick in the same place, without allocating once warm, in the TypeScript volumes and the layout module alike", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const quietAndBlocked = {
    windows: Array.from({ length: QUERY_WINDOWS.windows }, () => QUIET),
    blockedFromCellsEveryQuery: true,
    blockedFromHintsEveryQuery: true,
  };

  expect({
    typescript: overlapQueries(new TsBodyIndex()),
    module: overlapQueries(new KernelBodyIndex(kernel)),
  }).toEqual({ typescript: quietAndBlocked, module: quietAndBlocked });
});
