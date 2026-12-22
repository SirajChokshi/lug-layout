import { lduFromMm } from "@brr/math";
import { TABLE_NUMBER_MAX, tableFitsType } from "@brr/schema/world";
import {
  regionAroundEach,
  type LduRect,
  type PlanRegion,
  type PlanTable,
  type TablePair,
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

const NAMED_TABLE = /^table\s+([1-9][0-9]{0,4})$/iu;

function numberInName(name: string): number | undefined {
  const digits = NAMED_TABLE.exec(name.trim())?.[1];
  if (digits === undefined) return undefined;
  const number = Number(digits);
  return number <= TABLE_NUMBER_MAX ? number : undefined;
}

export function lowestFreeTableNumber(tables: ReadonlyArray<Pick<PlanTable, "number">>): number {
  const used = new Set(tables.map((table) => table.number));
  let number = 1;
  while (used.has(number)) number++;
  return number;
}

function numbersFromNames(tables: ReadonlyArray<PlanTable>): Int32Array {
  const numbers = new Int32Array(tables.length);
  const taken = new Set<number>();
  tables.forEach((table, i) => {
    const named = numberInName(table.name);
    if (named === undefined || taken.has(named)) return;
    numbers[i] = named;
    taken.add(named);
  });
  tables.forEach((table, i) => {
    if (numbers[i] !== 0 || taken.has(table.number)) return;
    numbers[i] = table.number;
    taken.add(table.number);
  });
  let free = 1;
  for (let i = 0; i < numbers.length; i++) {
    if (numbers[i] !== 0) continue;
    while (taken.has(free)) free++;
    numbers[i] = free;
    taken.add(free);
  }
  return numbers;
}

function alike(a: PlanTable, b: PlanTable): number {
  const sameRect =
    a.rect.x === b.rect.x &&
    a.rect.z === b.rect.z &&
    a.rect.width === b.rect.width &&
    a.rect.depth === b.rect.depth;
  return (sameRect ? 4 : 0) + (a.name === b.name ? 2 : 0) + (a.number === b.number ? 1 : 0);
}

function gapAlignment(longer: ReadonlyArray<PlanTable>, shorter: ReadonlyArray<PlanTable>): number {
  let best = longer.length - 1;
  let bestScore = -1;
  for (let gap = longer.length - 1; gap >= 0; gap--) {
    let score = 0;
    for (let i = 0; i < shorter.length; i++) {
      const a = longer[i < gap ? i : i + 1];
      const b = shorter[i];
      if (a && b) score += alike(a, b);
    }
    if (score > bestScore) {
      bestScore = score;
      best = gap;
    }
  }
  return best;
}

export function survivingTables(
  before: ReadonlyArray<PlanTable>,
  after: ReadonlyArray<PlanTable>,
): ReadonlyArray<readonly [PlanTable, PlanTable]> {
  const pairs: Array<readonly [PlanTable, PlanTable]> = [];
  const pair = (b: number, a: number): void => {
    const was = before[b];
    const now = after[a];
    if (was && now) pairs.push([was, now]);
  };
  if (before.length === after.length) {
    before.forEach((_, i) => pair(i, i));
  } else if (before.length === after.length + 1) {
    const gap = gapAlignment(before, after);
    after.forEach((_, i) => pair(i < gap ? i : i + 1, i));
  } else if (after.length === before.length + 1) {
    const gap = gapAlignment(after, before);
    before.forEach((_, i) => pair(i, i < gap ? i : i + 1));
  } else {
    for (const was of before) {
      const now = after.find((candidate) => candidate.id === was.id);
      if (now) pairs.push([was, now]);
    }
  }
  return pairs;
}

export function numberedByName(region: PlanRegion): PlanRegion {
  const { tables, joinedTables } = region.footprint;
  const numbers = numbersFromNames(tables);
  const idOf = (i: number): string => `${region.id}-table-${numbers[i] ?? 0}`;
  if (tables.every((table, i) => table.number === numbers[i] && table.id === idOf(i))) {
    return region;
  }
  const moved = new Map(tables.map((table, i) => [table.number, numbers[i] ?? table.number]));
  const renumbered = (number: number): number => moved.get(number) ?? number;
  return {
    ...region,
    footprint: {
      ...region.footprint,
      tables: tables.map((table, i) => {
        const number = numbers[i] ?? table.number;
        const id = idOf(i);
        return number === table.number && id === table.id ? table : { ...table, id, number };
      }),
      ...(joinedTables === undefined
        ? {}
        : {
            joinedTables: joinedTables
              .map(([a, b]): TablePair => {
                const [first, second] = [renumbered(a), renumbered(b)];
                return first < second ? [first, second] : [second, first];
              })
              .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]),
          }),
    },
  };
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
