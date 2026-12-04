import { lduFromMm } from "@brr/math";
import { tableFitsType } from "@brr/schema/world";
import {
  regionAroundEach,
  type LduRect,
  type PlanRegion,
  type PlanTable,
  type TableType,
} from "./plan-region.ts";

export type TableTurn = 0 | 1;

export function tableName(number: number): string {
  return `Table ${number}`;
}

const PLAN_NAME = /^Plan (\d+)$/u;

export function lowestFreePlanName(plans: ReadonlyArray<Pick<PlanRegion, "name">>): string {
  const used = new Set(plans.map((plan) => Number(PLAN_NAME.exec(plan.name)?.[1] ?? Number.NaN)));
  let number = 1;
  while (used.has(number)) number++;
  return `Plan ${number}`;
}

export function freeTableName(tables: ReadonlyArray<Pick<PlanTable, "name">>): string {
  const used = new Set(tables.map((table) => table.name));
  let number = 1;
  while (used.has(tableName(number))) number++;
  return tableName(number);
}

export function lowestFreeTableNumber(tables: ReadonlyArray<Pick<PlanTable, "number">>): number {
  const used = new Set(tables.map((table) => table.number));
  let number = 1;
  while (used.has(number)) number++;
  return number;
}

export function tableTypeSize(type: TableType, turn: TableTurn) {
  return turn === 0
    ? { widthMm: type.widthMm, depthMm: type.depthMm }
    : { widthMm: type.depthMm, depthMm: type.widthMm };
}

export function tableTypeRect(
  type: TableType,
  turn: TableTurn,
  cornerX: number,
  cornerZ: number,
): LduRect {
  const size = tableTypeSize(type, turn);
  return {
    minX: cornerX,
    minZ: cornerZ,
    maxX: cornerX + lduFromMm(size.widthMm),
    maxZ: cornerZ + lduFromMm(size.depthMm),
  };
}

function typeOf(table: PlanTable, types: ReadonlyArray<TableType>): TableType | undefined {
  return table.typeId === undefined ? undefined : types.find((type) => type.id === table.typeId);
}

function untyped(table: PlanTable): PlanTable {
  const { typeId: _typeId, ...rest } = table;
  return rest;
}

export function withTypeKept(table: PlanTable, types: ReadonlyArray<TableType>): PlanTable {
  if (table.typeId === undefined) return table;
  const type = typeOf(table, types);
  return type && tableFitsType(table, type) ? table : untyped(table);
}

export function turnedTable(table: PlanTable): PlanTable {
  const { rect } = table;
  return { ...table, rect: { ...rect, width: rect.depth, depth: rect.width } };
}

function retypedTable(table: PlanTable, before?: TableType, after?: TableType): PlanTable {
  if (!after) return untyped(table);
  if (before === after) return table;
  const { rect } = table;
  const size = tableTypeSize(after, before && rect.width !== before.widthMm ? 1 : 0);
  const sized = rect.width === size.widthMm && rect.depth === size.depthMm;
  if (sized && table.heightMm === after.heightMm) return table;
  return {
    ...table,
    rect: { ...rect, width: size.widthMm, depth: size.depthMm },
    heightMm: after.heightMm,
  };
}

export function retypedRegion(
  region: PlanRegion,
  before: ReadonlyArray<TableType>,
  after: ReadonlyArray<TableType>,
): PlanRegion {
  const tables = region.footprint.tables.map((table) =>
    table.typeId === undefined
      ? table
      : retypedTable(table, typeOf(table, before), typeOf(table, after)),
  );
  if (tables.every((table, i) => table === region.footprint.tables[i])) return region;
  return regionAroundEach({ ...region, footprint: { ...region.footprint, tables } }, "tables");
}

export function placedTableCounts(region: PlanRegion): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  for (const { typeId } of region.footprint.tables) {
    if (typeId !== undefined) counts.set(typeId, (counts.get(typeId) ?? 0) + 1);
  }
  return counts;
}

export interface TableTypeNeed {
  readonly typeId: number;
  readonly name: string;
  readonly placed: number;
  readonly owned: number;
  readonly toGet: number;
}

export interface UntypedTableNeed {
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly placed: number;
}

export interface TableNeeds {
  readonly types: ReadonlyArray<TableTypeNeed>;
  readonly untyped: ReadonlyArray<UntypedTableNeed>;
  readonly toGet: number;
}

function untypedSize(table: PlanTable): Omit<UntypedTableNeed, "placed"> {
  const { width, depth } = table.rect;
  return {
    widthMm: Math.max(width, depth),
    depthMm: Math.min(width, depth),
    heightMm: table.heightMm,
  };
}

export function tableNeeds(region: PlanRegion, types: ReadonlyArray<TableType>): TableNeeds {
  const placed = new Map<number, number>();
  const bySize = new Map<string, UntypedTableNeed>();
  for (const table of region.footprint.tables) {
    const type = typeOf(table, types);
    if (type) {
      placed.set(type.id, (placed.get(type.id) ?? 0) + 1);
      continue;
    }
    const size = untypedSize(table);
    const key = `${size.widthMm}x${size.depthMm}x${size.heightMm}`;
    bySize.set(key, { ...size, placed: (bySize.get(key)?.placed ?? 0) + 1 });
  }
  const typeNeeds = types.flatMap((type): TableTypeNeed[] => {
    const count = placed.get(type.id) ?? 0;
    if (count === 0) return [];
    const toGet = Math.max(0, count - type.owned);
    return [{ typeId: type.id, name: type.name, placed: count, owned: type.owned, toGet }];
  });
  const untypedNeeds = [...bySize.values()];
  const toGet =
    typeNeeds.reduce((sum, need) => sum + need.toGet, 0) +
    untypedNeeds.reduce((sum, need) => sum + need.placed, 0);
  return { types: typeNeeds, untyped: untypedNeeds, toGet };
}
