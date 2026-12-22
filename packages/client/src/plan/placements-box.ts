import { NO_ROW, type LduRect, type TableTop } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { GUIDE_GRID_STUDS, type WorldBox } from "@brr/render";
import { BOX_FLOATS } from "../camera/projected-fit.ts";
import { homeTable } from "../sheets/sheet-areas.ts";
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

function sharedArea(a: LduRect, b: LduRect): number {
  const width = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const depth = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return width > 0 && depth > 0 ? width * depth : 0;
}

function areaOf(rect: LduRect): number {
  return (rect.maxX - rect.minX) * (rect.maxZ - rect.minZ);
}

function heldByTable(
  view: PlanPlacementsView,
  tables: ReadonlyArray<TableTop>,
): ReadonlyMap<string, LduRect> {
  const held = new Map<string, LduRect>();
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
    const box = {
      minX: view.minX(row),
      minZ: view.minZ(row),
      maxX: view.maxX(row),
      maxZ: view.maxZ(row),
    };
    const home = homeTable(box, tables);
    if (home === null) continue;
    const so = held.get(home.id);
    held.set(
      home.id,
      so === undefined
        ? box
        : {
            minX: Math.min(so.minX, box.minX),
            minZ: Math.min(so.minZ, box.minZ),
            maxX: Math.max(so.maxX, box.maxX),
            maxZ: Math.max(so.maxZ, box.maxZ),
          },
    );
  }
  return held;
}

function clearOf(fitted: LduRect, held: LduRect, blocker: LduRect): LduRect | null {
  if (sharedArea(fitted, blocker) === 0) return fitted;
  const cuts: LduRect[] = [
    { ...fitted, maxX: blocker.minX },
    { ...fitted, minX: blocker.maxX },
    { ...fitted, maxZ: blocker.minZ },
    { ...fitted, minZ: blocker.maxZ },
  ].filter((cut) => cut.maxX > cut.minX && cut.maxZ > cut.minZ);
  return cuts.reduce<LduRect | null>((best, cut) => {
    if (best === null) return cut;
    const kept = sharedArea(cut, held) - sharedArea(best, held);
    return kept > 0 || (kept === 0 && areaOf(cut) > areaOf(best)) ? cut : best;
  }, null);
}

function tableAroundItsModels(
  table: TableTop,
  held: LduRect | undefined,
  tables: ReadonlyArray<TableTop>,
): LduRect | null {
  if (table.typeId !== undefined || held === undefined) return null;
  let fitted = guideGridAround(held);
  for (const other of tables) {
    if (other.id === table.id) continue;
    const cleared = clearOf(fitted, held, other.surface);
    if (cleared === null) return null;
    fitted = cleared;
  }
  const { surface } = table;
  return fitted.minX === surface.minX &&
    fitted.minZ === surface.minZ &&
    fitted.maxX === surface.maxX &&
    fitted.maxZ === surface.maxZ
    ? null
    : fitted;
}

export function tablesAroundTheirModels(
  view: PlanPlacementsView,
  tables: ReadonlyArray<TableTop>,
): ReadonlyMap<string, LduRect | null> {
  const held = heldByTable(view, tables);
  return new Map(
    tables.map((table) => [table.id, tableAroundItsModels(table, held.get(table.id), tables)]),
  );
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

export function placementBoxes(view: PlanPlacementsView): Float64Array {
  let count = 0;
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) count++;
  const boxes = new Float64Array(count * BOX_FLOATS);
  let at = 0;
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
    boxes[at++] = view.minX(row);
    boxes[at++] = view.minY(row);
    boxes[at++] = view.minZ(row);
    boxes[at++] = view.maxX(row);
    boxes[at++] = view.maxY(row);
    boxes[at++] = view.maxZ(row);
  }
  return boxes;
}
