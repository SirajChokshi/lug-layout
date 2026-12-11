import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import type { CellVolumes, LatticePose } from "@brr/domain";
import { BRICK_LDU, PLATE_LDU, STUD_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it } from "vitest";
import type { HeldCells, IBodyIndex } from "../connect/body-index.ts";
import { KernelBodyIndex } from "./kernel-body-index.ts";
import { PosedCells } from "../connect/posed-cells.ts";
import { BARE_MATING, bareBody, cellVolumes } from "./boxed-volumes.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const QUERY_WINDOWS = { windowCalls: 2_000, warmWindows: 2, windows: 12 };
const QUIET: HeapAllocation = { young: 0, old: 0, collections: 0 };
const STANDING = 1;
const BENEATH = 2;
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

function heldAtOrigin(local: CellVolumes): HeldCells {
  return { local, pose: ORIGIN, posed: new PosedCells(0).place(local, ORIGIN) };
}

function standingQueries(index: IBodyIndex) {
  const { brick, plate } = brickOnAHalfPlate();
  index.add(STANDING, bareBody(brick), ORIGIN, "brick");
  index.add(BENEATH, bareBody(plate), ORIGIN, "plate");
  const held = heldAtOrigin(brick);
  let queries = 0;
  let stood = 0;
  const windows = allocationWindows(() => {
    queries++;
    if (index.standsOnTable(held, STANDING, TABLE_LDU, coveredOnOddColumns)) stood++;
  }, QUERY_WINDOWS);
  return { windows, stoodEveryQuery: stood === queries };
}

it("asks whether a placement stands on the table without allocating once warm, past covered cells and one held up from beneath", async () => {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const quiet = Array.from({ length: QUERY_WINDOWS.windows }, () => QUIET);

  expect(standingQueries(new KernelBodyIndex(kernel, BARE_MATING))).toEqual({
    windows: quiet,
    stoodEveryQuery: true,
  });
});
