import { NO_ROW, type LduRect, type TableTop } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { GUIDE_GRID_STUDS, type WorldBox } from "@brr/render";
import { BOX_FLOATS } from "../camera/projected-fit.ts";
import type { PlanPlacementsView } from "./plan-service.ts";

const GUIDE_GRID_LDU = GUIDE_GRID_STUDS * STUD_LDU;

export function guideGridAround(rect: LduRect): LduRect {
  return {
    minX: Math.floor(rect.minX / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
    minZ: Math.floor(rect.minZ / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
    maxX: Math.ceil(rect.maxX / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
    maxZ: Math.ceil(rect.maxZ / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
  };
}

export interface FitPlan {
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly rooms: ReadonlyArray<LduRect>;
}

export function placementsBox(view: PlanPlacementsView): WorldBox | null {
  const first = view.first();
  if (first === NO_ROW) return null;
  let minX = view.minX(first);
  let minY = view.minY(first);
  let minZ = view.minZ(first);
  let maxX = view.maxX(first);
  let maxY = view.maxY(first);
  let maxZ = view.maxZ(first);
  for (let row = first; row !== NO_ROW; row = view.next(row)) {
    minX = Math.min(minX, view.minX(row));
    minY = Math.min(minY, view.minY(row));
    minZ = Math.min(minZ, view.minZ(row));
    maxX = Math.max(maxX, view.maxX(row));
    maxY = Math.max(maxY, view.maxY(row));
    maxZ = Math.max(maxZ, view.maxZ(row));
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function placementBoxes(
  view: PlanPlacementsView,
  keep: (row: number) => boolean = everyRow,
): Float64Array {
  let count = 0;
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) if (keep(row)) count++;
  const boxes = new Float64Array(count * BOX_FLOATS);
  let at = 0;
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
    if (!keep(row)) continue;
    boxes[at++] = view.minX(row);
    boxes[at++] = view.minY(row);
    boxes[at++] = view.minZ(row);
    boxes[at++] = view.maxX(row);
    boxes[at++] = view.maxY(row);
    boxes[at++] = view.maxZ(row);
  }
  return boxes;
}

function everyRow(): boolean {
  return true;
}

export function encodeTableFits(
  view: PlanPlacementsView,
  plans: ReadonlyArray<FitPlan>,
): Float64Array<ArrayBuffer> {
  let placements = 0;
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) placements++;
  let length = 3 + placements * 4;
  for (const plan of plans) {
    length += 3 + plan.tables.length * 5 + (plan.obstacles.length + plan.rooms.length) * 4;
  }
  const input = new Float64Array(length);
  let at = 0;
  const write = (rect: LduRect): void => {
    input[at++] = rect.minX;
    input[at++] = rect.minZ;
    input[at++] = rect.maxX;
    input[at++] = rect.maxZ;
  };
  input[at++] = GUIDE_GRID_STUDS * STUD_LDU;
  input[at++] = placements;
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
    input[at++] = view.minX(row);
    input[at++] = view.minZ(row);
    input[at++] = view.maxX(row);
    input[at++] = view.maxZ(row);
  }
  input[at++] = plans.length;
  for (const plan of plans) {
    input[at++] = plan.tables.length;
    for (const table of plan.tables) {
      write(table.surface);
      input[at++] = table.typeId === undefined ? 0 : 1;
    }
    for (const rects of [plan.obstacles, plan.rooms]) {
      input[at++] = rects.length;
      for (const rect of rects) write(rect);
    }
  }
  return input;
}

export function decodeTableFits(
  tables: ReadonlyArray<TableTop>,
  output: Float64Array,
): ReadonlyMap<string, LduRect> {
  const fitted = new Map<string, LduRect>();
  tables.forEach((table, index) => {
    const at = index * 5;
    const minX = output[at + 1];
    const minZ = output[at + 2];
    const maxX = output[at + 3];
    const maxZ = output[at + 4];
    if (
      output[at] === 1 &&
      minX !== undefined &&
      minZ !== undefined &&
      maxX !== undefined &&
      maxZ !== undefined
    ) {
      fitted.set(table.id, { minX, minZ, maxX, maxZ });
    }
  });
  return fitted;
}
