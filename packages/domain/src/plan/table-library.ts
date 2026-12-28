import { lduFromMm } from "@brr/math";
import { TABLE_NUMBER_MAX, tableFitsType } from "@brr/schema/world";
import {
  regionAroundEach,
  type BoundsGrower,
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

export const PLAN_NOUN = "Plan";

export function lowestFreeName(
  noun: string,
  items: ReadonlyArray<{ readonly name: string }>,
): string {
  const used = new Set(items.map((item) => item.name));
  let number = 1;
  while (used.has(`${noun} ${number}`)) number++;
  return `${noun} ${number}`;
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

type TablePairs = ReadonlyArray<readonly [PlanTable, PlanTable]>;

const lineages = new WeakMap<
  ReadonlyArray<PlanTable>,
  ReadonlyMap<ReadonlyArray<PlanTable>, TablePairs>
>();

function remember(
  from: ReadonlyArray<PlanTable>,
  to: ReadonlyArray<PlanTable>,
  pairs: TablePairs,
): void {
  const known = new Map(lineages.get(from));
  known.set(to, pairs);
  lineages.set(from, known);
}

export function rememberTableEdit(
  before: ReadonlyArray<PlanTable>,
  edited: ReadonlyArray<PlanTable>,
  after: ReadonlyArray<PlanTable>,
): void {
  const forward: Array<readonly [PlanTable, PlanTable]> = [];
  edited.forEach((table, i) => {
    const was = before.find((candidate) => candidate.id === table.id);
    const now = after[i];
    if (was && now) forward.push([was, now]);
  });
  remember(before, after, forward);
  remember(
    after,
    before,
    forward.map(([was, now]): readonly [PlanTable, PlanTable] => [now, was]),
  );
}

export function survivingTables(
  before: ReadonlyArray<PlanTable>,
  after: ReadonlyArray<PlanTable>,
): TablePairs {
  const known = lineages.get(before)?.get(after);
  if (known) return known;
  const pairs: Array<readonly [PlanTable, PlanTable]> = [];
  if (before.length === after.length) {
    before.forEach((was, i) => {
      const now = after[i];
      if (now) pairs.push([was, now]);
    });
    return pairs;
  }
  for (const was of before) {
    const now = after.find((candidate) => candidate.id === was.id);
    if (now) pairs.push([was, now]);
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

export type TurnedTables = ReadonlyMap<number, ReadonlySet<string>>;

const NOT_TURNED: TurnedTables = new Map();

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

const isSquare = (type: TableType): boolean => type.widthMm === type.depthMm;

export function turnsLostBySquaring(
  regions: ReadonlyArray<PlanRegion>,
  before: TableType,
  after: TableType,
): ReadonlySet<string> | null {
  if (isSquare(before) || !isSquare(after)) return null;
  const turned = regions.flatMap(({ footprint }) =>
    footprint.tables.filter(
      ({ typeId, rect }) => typeId === before.id && rect.width !== before.widthMm,
    ),
  );
  return new Set(turned.map(({ id }) => id));
}

export function turnsFollowed(
  turned: ReadonlySet<string>,
  before: ReadonlyArray<PlanTable>,
  after: ReadonlyArray<PlanTable>,
): ReadonlySet<string> {
  const followed = new Set(turned);
  for (const { id } of before) followed.delete(id);
  for (const [was, now] of survivingTables(before, after)) {
    if (turned.has(was.id)) followed.add(now.id);
  }
  return followed;
}

function retypedTable(
  table: PlanTable,
  turnedBeforeSquare: TurnedTables,
  before?: TableType,
  after?: TableType,
): PlanTable {
  if (!after) return untyped(table);
  if (before === after) return table;
  const { rect } = table;
  const turned =
    before !== undefined &&
    (isSquare(before)
      ? turnedBeforeSquare.get(before.id)?.has(table.id) === true
      : rect.width !== before.widthMm);
  const size = tableTypeSize(after, turned ? 1 : 0);
  const sized = rect.width === size.widthMm && rect.depth === size.depthMm;
  if (sized && table.heightMm === after.heightMm) return table;
  return {
    ...table,
    rect: { ...rect, width: size.widthMm, depth: size.depthMm },
    heightMm: after.heightMm,
  };
}

interface Span {
  readonly from: number;
  readonly to: number;
}

interface GrownTable {
  readonly along: Span;
  readonly across: Span;
  readonly growth: number;
}

interface TableLink {
  readonly first: number;
  readonly second: number;
  readonly apart: number;
}

const spanX = ({ rect }: PlanTable): Span => ({ from: rect.x, to: rect.x + rect.width });
const spanZ = ({ rect }: PlanTable): Span => ({ from: rect.z, to: rect.z + rect.depth });

function spansOverlap(a: Span, b: Span): boolean {
  return a.from < b.to && b.from < a.to;
}

function spansMeet(a: Span, b: Span): boolean {
  return a.to === b.from || b.to === a.from;
}

function flushLinks(tables: ReadonlyArray<GrownTable>): ReadonlyArray<TableLink> {
  const butted: TableLink[] = [];
  const level: TableLink[] = [];
  const stepped: TableLink[] = [];
  tables.forEach((a, first) => {
    tables.forEach((b, second) => {
      if (a.along.to === b.along.from && spansOverlap(a.across, b.across)) {
        butted.push({ first, second, apart: a.growth });
      }
      if (first >= second || !spansMeet(a.across, b.across) || !spansOverlap(a.along, b.along)) {
        return;
      }
      if (a.along.from === b.along.from) level.push({ first, second, apart: 0 });
      else if (a.along.to === b.along.to) {
        level.push({ first, second, apart: a.growth - b.growth });
      } else stepped.push({ first, second, apart: 0 });
    });
  });
  return [...butted, ...level, ...stepped];
}

function smallestInGroup(
  group: ReadonlyArray<number>,
  edges: ReadonlyArray<number>,
): ReadonlyArray<number> {
  const smallest = new Map<number, number>();
  group.forEach((of, i) => {
    const edge = edges[i] ?? Infinity;
    smallest.set(of, Math.min(edge, smallest.get(of) ?? edge));
  });
  return group.map((of) => smallest.get(of) ?? 0);
}

function slidesKeepingFlush(tables: ReadonlyArray<GrownTable>): ReadonlyArray<number> {
  const group = tables.map((_table, i) => i);
  const slide = tables.map(() => 0);
  for (const { first, second, apart } of flushLinks(tables)) {
    const joined = group[second];
    if (group[first] === joined) continue;
    const by = (slide[first] ?? 0) + apart - (slide[second] ?? 0);
    group.forEach((of, i) => {
      if (of !== joined) return;
      group[i] = group[first] ?? of;
      slide[i] = (slide[i] ?? 0) + by;
    });
  }
  const edgeWas = smallestInGroup(
    group,
    tables.map(({ along }) => along.from),
  );
  const edgeNow = smallestInGroup(
    group,
    tables.map(({ along }, i) => along.from + (slide[i] ?? 0)),
  );
  return slide.map((by, i) => by + (edgeWas[i] ?? 0) - (edgeNow[i] ?? 0));
}

function keptFlush(
  before: ReadonlyArray<PlanTable>,
  resized: ReadonlyArray<PlanTable>,
): ReadonlyArray<PlanTable> {
  const slides = (
    along: (table: PlanTable) => Span,
    across: (table: PlanTable) => Span,
  ): ReadonlyArray<number> =>
    slidesKeepingFlush(
      before.map((table, i) => ({
        along: along(table),
        across: across(table),
        growth: along(resized[i] ?? table).to - along(table).to,
      })),
    );
  const slideX = slides(spanX, spanZ);
  const slideZ = slides(spanZ, spanX);
  return resized.map((table, i) => {
    const x = slideX[i] ?? 0;
    const z = slideZ[i] ?? 0;
    if (x === 0 && z === 0) return table;
    return { ...table, rect: { ...table.rect, x: table.rect.x + x, z: table.rect.z + z } };
  });
}

export function retypedRegion(
  region: PlanRegion,
  before: ReadonlyArray<TableType>,
  after: ReadonlyArray<TableType>,
  grow: BoundsGrower,
  turnedBeforeSquare: TurnedTables = NOT_TURNED,
): PlanRegion {
  const placed = region.footprint.tables;
  const resized = placed.map((table) =>
    table.typeId === undefined
      ? table
      : retypedTable(table, turnedBeforeSquare, typeOf(table, before), typeOf(table, after)),
  );
  if (resized.every((table, i) => table === placed[i])) return region;
  const tables = keptFlush(placed, resized);
  return regionAroundEach(
    { ...region, footprint: { ...region.footprint, tables } },
    "tables",
    grow,
  );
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
