import type { LduRect, TableTop } from "@brr/domain";
import type { PlanSheet, SheetPlacement } from "../plan/plan-sheet.ts";
import { drawableRings, noteBounds, rectsMeet, ringsBounds } from "./plan-drawing.ts";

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
  return [rect.minX, rect.minZ, rect.maxX, rect.maxZ].every(Number.isFinite);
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
  const box = ringsBounds(placement.rings);
  return placement.straddles === true
    ? overlapArea(box, table.surface) > 0
    : homeTable(box, tables)?.id === table.id;
}

function onTable(
  sheet: PlanSheet,
  table: TableTop,
  tables: ReadonlyArray<TableTop>,
): ReadonlyArray<SheetPlacement> {
  return sheet.placements.filter((placement) => standsOn(placement, table, tables));
}

function notesReaching(sheet: PlanSheet, crop: LduRect | null): PlanSheet["notes"] {
  return crop === null
    ? sheet.notes
    : sheet.notes.filter((note) => rectsMeet(crop, noteBounds(note)));
}

function tableView(sheet: PlanSheet, table: TableTop, tables: ReadonlyArray<TableTop>): AreaView {
  const placements = onTable(sheet, table, tables);
  const placed = placementsBox(placements);
  const numbers = new Set(placements.map((placement) => placement.number));
  const crop = union([table.surface, ...(placed ? [placed] : [])]);
  return {
    sheet: {
      ...sheet,
      placements,
      notes: notesReaching(sheet, crop),
      verdict: {
        ...sheet.verdict,
        problems: sheet.verdict.problems.filter((problem) =>
          problem.numbers.some((number) => numbers.has(number)),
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
  return { sheet: { ...sheet, notes: notesReaching(sheet, crop) }, crop, table: null };
}

export function areaViews(sheet: PlanSheet, area: SheetArea): ReadonlyArray<AreaView> {
  const tables = sheet.tables.filter((table) => finite(table.surface));
  const whole: AreaView = { sheet, crop: null, table: null };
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
