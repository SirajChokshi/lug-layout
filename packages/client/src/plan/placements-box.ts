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

function stoppedAt(
  fitted: LduRect,
  held: LduRect,
  surface: LduRect,
  blocks: ReadonlyArray<LduRect>,
): LduRect {
  let minX = fitted.minX;
  let minZ = fitted.minZ;
  let maxX = fitted.maxX;
  let maxZ = fitted.maxZ;
  const corners: LduRect[] = [];
  for (const block of blocks) {
    if (sharedArea(block, fitted) === 0) continue;
    const besideX = spansMeet(block.minZ, block.maxZ, surface.minZ, surface.maxZ);
    const besideZ = spansMeet(block.minX, block.maxX, surface.minX, surface.maxX);
    if (besideX && block.minX >= surface.maxX) maxX = Math.min(maxX, block.minX);
    else if (besideX && block.maxX <= surface.minX) minX = Math.max(minX, block.maxX);
    else if (besideZ && block.minZ >= surface.maxZ) maxZ = Math.min(maxZ, block.minZ);
    else if (besideZ && block.maxZ <= surface.minZ) minZ = Math.max(minZ, block.maxZ);
    else if (!besideX && !besideZ) corners.push(block);
  }
  const sided = { minX, minZ, maxX, maxZ };
  let stopped = sided;
  for (const corner of corners) {
    if (sharedArea(corner, stopped) === 0) continue;
    const alongX =
      corner.minX >= surface.maxX
        ? { ...sided, maxX: Math.min(sided.maxX, corner.minX) }
        : { ...sided, minX: Math.max(sided.minX, corner.maxX) };
    const alongZ =
      corner.minZ >= surface.maxZ
        ? { ...sided, maxZ: Math.min(sided.maxZ, corner.minZ) }
        : { ...sided, minZ: Math.max(sided.minZ, corner.maxZ) };
    const keptX = sharedArea(alongX, held);
    const keptZ = sharedArea(alongZ, held);
    const takeX = keptX > keptZ || (keptX === keptZ && areaOf(alongX) >= areaOf(alongZ));
    stopped = takeX
      ? {
          ...stopped,
          minX: Math.max(stopped.minX, alongX.minX),
          maxX: Math.min(stopped.maxX, alongX.maxX),
        }
      : {
          ...stopped,
          minZ: Math.max(stopped.minZ, alongZ.minZ),
          maxZ: Math.min(stopped.maxZ, alongZ.maxZ),
        };
  }
  return stopped;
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

function edgesWithin(min: number, max: number, edges: ReadonlyArray<number>): number[] {
  return [...new Set([min, max, ...edges.filter((edge) => edge > min && edge < max)])].toSorted(
    (a, b) => a - b,
  );
}

function roomCells(
  xs: ReadonlyArray<number>,
  zs: ReadonlyArray<number>,
  rooms: ReadonlyArray<LduRect>,
): Uint8Array {
  const nz = zs.length - 1;
  const open = new Uint8Array((xs.length - 1) * nz);
  for (let i = 0; i + 1 < xs.length; i++) {
    const x = ((xs[i] ?? 0) + (xs[i + 1] ?? 0)) / 2;
    for (let j = 0; j < nz; j++) {
      const z = ((zs[j] ?? 0) + (zs[j + 1] ?? 0)) / 2;
      if (rooms.some((r) => r.minX <= x && x <= r.maxX && r.minZ <= z && z <= r.maxZ)) {
        open[i * nz + j] = 1;
      }
    }
  }
  return open;
}

function insideRooms(
  fitted: LduRect,
  held: LduRect,
  surface: LduRect,
  rooms: ReadonlyArray<LduRect>,
): LduRect | null {
  if (rooms.length === 0) return fitted;
  if (!rooms.some((room) => sharedArea(room, surface) > 0)) return fitted;
  const xs = edgesWithin(
    fitted.minX,
    fitted.maxX,
    rooms.flatMap((r) => [r.minX, r.maxX]),
  );
  const zs = edgesWithin(
    fitted.minZ,
    fitted.maxZ,
    rooms.flatMap((r) => [r.minZ, r.maxZ]),
  );
  const nz = zs.length - 1;
  const open = roomCells(xs, zs, rooms);
  if (open.every((cell) => cell === 1)) return fitted;
  let best: LduRect | null = null;
  for (let a = 0; a + 1 < xs.length; a++) {
    const strip = new Uint8Array(nz).fill(1);
    for (let b = a + 1; b < xs.length; b++) {
      for (let j = 0; j < nz; j++) strip[j] = (strip[j] ?? 0) & (open[(b - 1) * nz + j] ?? 0);
      let c = 0;
      while (c < nz) {
        if (strip[c] !== 1) {
          c++;
          continue;
        }
        let d = c;
        while (d < nz && strip[d] === 1) d++;
        const box = { minX: xs[a] ?? 0, maxX: xs[b] ?? 0, minZ: zs[c] ?? 0, maxZ: zs[d] ?? 0 };
        c = d;
        if (sharedArea(box, surface) === 0) continue;
        if (best === null) {
          best = box;
          continue;
        }
        const kept = sharedArea(box, held) - sharedArea(best, held);
        if (kept > 0 || (kept === 0 && areaOf(box) > areaOf(best))) best = box;
      }
    }
  }
  return best;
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
    ...floor.obstaclesOf(table.id),
  ];
  const inRooms = insideRooms(guideGridAround(held), held, surface, floor.roomsOf(table.id));
  if (inRooms === null) return null;
  let fitted = stoppedAt(inRooms, held, surface, blocks);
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

export interface FitPlan {
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly rooms: ReadonlyArray<LduRect>;
}

interface FitFloor {
  readonly tables: ReadonlyArray<TableTop>;
  obstaclesOf(tableId: string): ReadonlyArray<LduRect>;
  roomsOf(tableId: string): ReadonlyArray<LduRect>;
}

export function tablesAroundTheirModels(
  view: PlanPlacementsView,
  plans: ReadonlyArray<FitPlan>,
): ReadonlyMap<string, LduRect | null> {
  const tables = plans.flatMap((plan) => plan.tables);
  const planOf = new Map(plans.flatMap((plan) => plan.tables.map((table) => [table.id, plan])));
  const floor: FitFloor = {
    tables,
    obstaclesOf: (id) => planOf.get(id)?.obstacles ?? [],
    roomsOf: (id) => planOf.get(id)?.rooms ?? [],
  };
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
