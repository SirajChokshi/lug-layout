import type { LduRect, TableTop } from "@brr/domain";
import type { PlanSheet, SheetNote, SheetPlacement } from "../plan/plan-sheet.ts";
import { drawableRings, legendOutline, noteBounds, ringsBounds } from "./plan-drawing.ts";

export type SheetArea =
  | { readonly kind: "room" }
  | { readonly kind: "tables" }
  | { readonly kind: "each-table" }
  | { readonly kind: "table"; readonly tableId: string };

export const ROOM_AREA: SheetArea = { kind: "room" };
export const TABLES_AREA: SheetArea = { kind: "tables" };
export const EACH_TABLE_AREA: SheetArea = { kind: "each-table" };

export interface AreaView {
  readonly sheet: PlanSheet;
  readonly crop: LduRect | null;
  readonly table: TableTop | null;
}

function finite(rect: LduRect): boolean {
  return (
    Number.isFinite(rect.minX) &&
    Number.isFinite(rect.minZ) &&
    Number.isFinite(rect.maxX) &&
    Number.isFinite(rect.maxZ)
  );
}

function overlapArea(a: LduRect, b: LduRect): number {
  const width = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const depth = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return width > 0 && depth > 0 ? width * depth : 0;
}

function union(rects: ReadonlyArray<LduRect>): LduRect | null {
  const shown = rects.filter(finite);
  const [first] = shown;
  if (first === undefined) return null;
  return shown.reduce((all, rect) => ({
    minX: Math.min(all.minX, rect.minX),
    minZ: Math.min(all.minZ, rect.minZ),
    maxX: Math.max(all.maxX, rect.maxX),
    maxZ: Math.max(all.maxZ, rect.maxZ),
  }));
}

export function placementsBox(placements: ReadonlyArray<SheetPlacement>): LduRect | null {
  return union(
    placements
      .filter((placement) => drawableRings(placement.rings))
      .map((placement) => ringsBounds(placement.rings)),
  );
}

export function homeTable(box: LduRect, tables: ReadonlyArray<TableTop>): TableTop | null {
  let home: TableTop | null = null;
  let most = 0;
  for (const table of tables) {
    if (!finite(table.surface)) continue;
    const shared = overlapArea(box, table.surface);
    if (shared > most) {
      home = table;
      most = shared;
    }
  }
  return home;
}

export function tableLabel(table: TableTop): string {
  const numbered = `Table ${table.number}`;
  return table.name === numbered ? numbered : `${numbered} · ${table.name}`;
}

function standsOn(
  placement: SheetPlacement,
  table: TableTop,
  tables: ReadonlyArray<TableTop>,
): boolean {
  if (!drawableRings(placement.rings)) return false;
  return placement.acrossTables === undefined
    ? homeTable(ringsBounds(placement.rings), tables)?.id === table.id
    : placement.acrossTables.includes(table.id);
}

function onTable(
  sheet: PlanSheet,
  table: TableTop,
  tables: ReadonlyArray<TableTop>,
): ReadonlyArray<SheetPlacement> {
  return sheet.placements.filter((placement) => standsOn(placement, table, tables));
}

type Spot = readonly [number, number];

function strictlyInside([x, z]: Spot, rect: LduRect): boolean {
  return x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ;
}

function whollyOn(inner: LduRect, rect: LduRect): boolean {
  return (
    inner.minX >= rect.minX &&
    inner.maxX <= rect.maxX &&
    inner.minZ >= rect.minZ &&
    inner.maxZ <= rect.maxZ
  );
}

function onOrInside([x, z]: Spot, rect: LduRect): boolean {
  return x >= rect.minX && x <= rect.maxX && z >= rect.minZ && z <= rect.maxZ;
}

function clippedToEdge(
  polygon: ReadonlyArray<Spot>,
  inside: (spot: Spot) => boolean,
  crossing: (from: Spot, to: Spot) => Spot,
): Spot[] {
  const clipped: Spot[] = [];
  polygon.forEach((spot, index) => {
    const previous = polygon[(index + polygon.length - 1) % polygon.length] ?? spot;
    if (inside(spot)) {
      if (!inside(previous)) clipped.push(crossing(previous, spot));
      clipped.push(spot);
    } else if (inside(previous)) {
      clipped.push(crossing(previous, spot));
    }
  });
  return clipped;
}

function atX(x: number): (from: Spot, to: Spot) => Spot {
  return ([x0, z0], [x1, z1]) => [x, z0 + ((z1 - z0) * (x - x0)) / (x1 - x0)];
}

function atZ(z: number): (from: Spot, to: Spot) => Spot {
  return ([x0, z0], [x1, z1]) => [x0 + ((x1 - x0) * (z - z0)) / (z1 - z0), z];
}

function areaOf(polygon: ReadonlyArray<Spot>): number {
  let twice = 0;
  polygon.forEach(([x0, z0], index) => {
    const [x1, z1] = polygon[(index + 1) % polygon.length] ?? [x0, z0];
    twice += x0 * z1 - x1 * z0;
  });
  return Math.abs(twice) / 2;
}

function zoneOverlapsInside(outline: ReadonlyArray<Spot>, rect: LduRect): boolean {
  let clipped: Spot[] = [...outline];
  clipped = clippedToEdge(clipped, ([x]) => x >= rect.minX, atX(rect.minX));
  clipped = clippedToEdge(clipped, ([x]) => x <= rect.maxX, atX(rect.maxX));
  clipped = clippedToEdge(clipped, ([, z]) => z >= rect.minZ, atZ(rect.minZ));
  clipped = clippedToEdge(clipped, ([, z]) => z <= rect.maxZ, atZ(rect.maxZ));
  return clipped.length >= 3 && areaOf(clipped) > 0;
}

function rulerOverlapsInside([x0, z0]: Spot, [x1, z1]: Spot, rect: LduRect): boolean {
  let enter = 0;
  let leave = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;
  for (const [p, q] of [
    [-dx, x0 - rect.minX],
    [dx, rect.maxX - x0],
    [-dz, z0 - rect.minZ],
    [dz, rect.maxZ - z0],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else if (p < 0) {
      enter = Math.max(enter, q / p);
    } else {
      leave = Math.min(leave, q / p);
    }
  }
  if (enter >= leave) return false;
  const middle = (enter + leave) / 2;
  return strictlyInside([x0 + dx * middle, z0 + dz * middle], rect);
}

function overlapsInside(note: SheetNote, rect: LduRect): boolean {
  switch (note.kind) {
    case "zone":
      return zoneOverlapsInside(note.outline, rect);
    case "text":
      return strictlyInside([note.x, note.z], rect);
    case "legend":
      return zoneOverlapsInside(legendOutline(note), rect);
    case "ruler":
      return rulerOverlapsInside(note.from, note.to, rect);
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled sheet note ${String(unhandled)}`);
    }
  }
}

function anchorOf(note: SheetNote): Spot {
  switch (note.kind) {
    case "zone": {
      const bounds = noteBounds(note);
      return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
    }
    case "text":
    case "legend":
      return [note.x, note.z];
    case "ruler":
      return [(note.from[0] + note.to[0]) / 2, (note.from[1] + note.to[1]) / 2];
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled sheet note ${String(unhandled)}`);
    }
  }
}

function tablesOfNote(note: SheetNote, tables: ReadonlyArray<TableTop>): ReadonlyArray<TableTop> {
  const inside = tables.filter((table) => overlapsInside(note, table.surface));
  if (inside.length > 0) return inside;
  const lying = tables.find((table) => whollyOn(noteBounds(note), table.surface));
  return lying ? [lying] : [];
}

function textTableOf(note: SheetNote, owners: ReadonlyArray<TableTop>): TableTop | undefined {
  const anchor = anchorOf(note);
  return (
    owners.find((table) => strictlyInside(anchor, table.surface)) ??
    owners.find((table) => onOrInside(anchor, table.surface)) ??
    owners[0]
  );
}

function withoutText(note: SheetNote): SheetNote {
  return note.kind === "text" ? note : { ...note, textElsewhere: true };
}

function notesOnTable(
  sheet: PlanSheet,
  table: TableTop,
  tables: ReadonlyArray<TableTop>,
): PlanSheet["notes"] {
  return sheet.notes.flatMap((note) => {
    const owners = tablesOfNote(note, tables);
    if (!owners.includes(table)) return [];
    return [textTableOf(note, owners) === table ? note : withoutText(note)];
  });
}

export function noteLiesOver(note: SheetNote, rect: LduRect): boolean {
  return overlapsInside(note, rect) || whollyOn(noteBounds(note), rect);
}

function notesOver(sheet: PlanSheet, crop: LduRect | null): PlanSheet["notes"] {
  if (crop === null) return sheet.notes;
  return sheet.notes.filter((note) => noteLiesOver(note, crop));
}

function notesInRoom(sheet: PlanSheet): PlanSheet["notes"] {
  const rooms = sheet.rooms.filter(finite);
  const floors = rooms.length > 0 ? rooms : [sheet.room].filter(finite);
  if (floors.length === 0) return sheet.notes;
  const inside = new Set(floors.flatMap((floor) => notesOver(sheet, floor)));
  return sheet.notes.filter((note) => inside.has(note));
}

function venueOver(
  sheet: PlanSheet,
  crop: LduRect | null,
): Pick<PlanSheet, "obstacles" | "aisles" | "roadway" | "ramps"> {
  const over = (rect: LduRect): boolean => crop === null || overlapArea(rect, crop) > 0;
  return {
    obstacles: sheet.obstacles.filter(({ rect }) => over(rect)),
    aisles: sheet.aisles.filter(({ rect }) => over(rect)),
    roadway: sheet.roadway.filter(over),
    ramps: sheet.ramps.filter((ramp) => over(ringsBounds(ramp))),
  };
}

function tableView(sheet: PlanSheet, table: TableTop, tables: ReadonlyArray<TableTop>): AreaView {
  const placements = onTable(sheet, table, tables);
  const placed = placementsBox(placements);
  const standing = new Set(placements);
  const crop = union([table.surface, ...(placed ? [placed] : [])]);
  return {
    sheet: {
      ...sheet,
      ...venueOver(sheet, crop),
      placements,
      notes: notesOnTable(sheet, table, tables),
      verdict: {
        ...sheet.verdict,
        problems: sheet.verdict.problems.filter((problem) =>
          problem.placements.some((placement) => standing.has(placement)),
        ),
      },
    },
    crop,
    table,
  };
}

function tablesView(sheet: PlanSheet): AreaView {
  const placed = placementsBox(sheet.placements);
  const crop = union([...sheet.tables.map((table) => table.surface), ...(placed ? [placed] : [])]);
  return {
    sheet: { ...sheet, ...venueOver(sheet, crop), notes: notesOver(sheet, crop) },
    crop,
    table: null,
  };
}

export function areaViews(sheet: PlanSheet, area: SheetArea): ReadonlyArray<AreaView> {
  const tables = sheet.tables.filter((table) => finite(table.surface));
  const inRoom = notesInRoom(sheet);
  const whole: AreaView = { sheet: { ...sheet, notes: inRoom }, crop: null, table: null };
  switch (area.kind) {
    case "room":
      return [whole];
    case "tables":
      return tables.length === 0 ? [whole] : [tablesView(sheet)];
    case "each-table":
      return tables.length === 0 ? [whole] : tables.map((table) => tableView(sheet, table, tables));
    case "table": {
      const table = tables.find((candidate) => candidate.id === area.tableId);
      if (table) return [tableView(sheet, table, tables)];
      return tables.length === 0 ? [whole] : [tablesView(sheet)];
    }
    default: {
      const unhandled: never = area;
      throw new Error(`unhandled sheet area ${String(unhandled)}`);
    }
  }
}
