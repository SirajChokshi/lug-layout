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

function spansMeet(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return aMin < bMax && bMin < aMax;
}

function stoppedAt(fitted: LduRect, surface: LduRect, blocks: ReadonlyArray<LduRect>): LduRect {
  let minX = fitted.minX;
  let minZ = fitted.minZ;
  let maxX = fitted.maxX;
  let maxZ = fitted.maxZ;
  for (const block of blocks) {
    const acrossX = spansMeet(block.minZ, block.maxZ, fitted.minZ, fitted.maxZ);
    const acrossZ = spansMeet(block.minX, block.maxX, fitted.minX, fitted.maxX);
    if (acrossX && block.minX >= surface.maxX) maxX = Math.min(maxX, block.minX);
    if (acrossX && block.maxX <= surface.minX) minX = Math.max(minX, block.maxX);
    if (acrossZ && block.minZ >= surface.maxZ) maxZ = Math.min(maxZ, block.minZ);
    if (acrossZ && block.maxZ <= surface.minZ) minZ = Math.max(minZ, block.maxZ);
  }
  return { minX, minZ, maxX, maxZ };
}

function clearOf(
  fitted: LduRect,
  held: LduRect,
  surface: LduRect,
  blocker: LduRect,
): LduRect | null {
  if (sharedArea(fitted, blocker) === 0) return fitted;
  const cuts: LduRect[] = [
    { ...fitted, maxX: blocker.minX },
    { ...fitted, minX: blocker.maxX },
    { ...fitted, maxZ: blocker.minZ },
    { ...fitted, minZ: blocker.maxZ },
  ].filter((cut) => sharedArea(cut, surface) > 0);
  return cuts.reduce<LduRect | null>((best, cut) => {
    if (best === null) return cut;
    const kept = sharedArea(cut, held) - sharedArea(best, held);
    return kept > 0 || (kept === 0 && areaOf(cut) > areaOf(best)) ? cut : best;
  }, null);
}

function covered(box: LduRect, rooms: ReadonlyArray<LduRect>): boolean {
  const inside = rooms.filter((room) => sharedArea(room, box) > 0);
  const xs = [...new Set([box.minX, box.maxX, ...inside.flatMap((r) => [r.minX, r.maxX])])]
    .filter((x) => x >= box.minX && x <= box.maxX)
    .toSorted((a, b) => a - b);
  const zs = [...new Set([box.minZ, box.maxZ, ...inside.flatMap((r) => [r.minZ, r.maxZ])])]
    .filter((z) => z >= box.minZ && z <= box.maxZ)
    .toSorted((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i++) {
    for (let j = 0; j + 1 < zs.length; j++) {
      const x = ((xs[i] ?? 0) + (xs[i + 1] ?? 0)) / 2;
      const z = ((zs[j] ?? 0) + (zs[j + 1] ?? 0)) / 2;
      if (!inside.some((r) => r.minX <= x && x <= r.maxX && r.minZ <= z && z <= r.maxZ)) {
        return false;
      }
    }
  }
  return true;
}

function insideRooms(fitted: LduRect, surface: LduRect, rooms: ReadonlyArray<LduRect>): LduRect {
  if (rooms.length === 0 || covered(fitted, rooms)) return fitted;
  let room: LduRect | null = null;
  let most = 0;
  for (const candidate of rooms) {
    const shared = sharedArea(candidate, surface);
    if (shared > most) {
      room = candidate;
      most = shared;
    }
  }
  if (room === null) return fitted;
  return {
    minX: Math.max(fitted.minX, room.minX),
    minZ: Math.max(fitted.minZ, room.minZ),
    maxX: Math.min(fitted.maxX, room.maxX),
    maxZ: Math.min(fitted.maxZ, room.maxZ),
  };
}

function tableAroundItsModels(
  table: TableTop,
  held: LduRect | undefined,
  floor: FitFloor,
): LduRect | null {
  if (table.typeId !== undefined || held === undefined) return null;
  const { surface } = table;
  const blocks = [
    ...floor.tables.filter((other) => other.id !== table.id).map((other) => other.surface),
    ...floor.obstacles,
  ];
  let fitted = stoppedAt(insideRooms(guideGridAround(held), surface, floor.rooms), surface, blocks);
  for (const block of blocks) {
    const cleared = clearOf(fitted, held, surface, block);
    if (cleared === null) return null;
    fitted = cleared;
  }
  if (sharedArea(fitted, surface) === 0) return null;
  return fitted.minX === surface.minX &&
    fitted.minZ === surface.minZ &&
    fitted.maxX === surface.maxX &&
    fitted.maxZ === surface.maxZ
    ? null
    : fitted;
}

export interface FitFloor {
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly rooms: ReadonlyArray<LduRect>;
}

export function tablesAroundTheirModels(
  view: PlanPlacementsView,
  floor: FitFloor,
): ReadonlyMap<string, LduRect | null> {
  const { tables } = floor;
  const held = heldByTable(view, tables);
  return new Map(
    tables.map((table) => [table.id, tableAroundItsModels(table, held.get(table.id), floor)]),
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
