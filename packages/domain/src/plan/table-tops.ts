import { mmRectInWorld, type LduRect, type PlanRegion, type TablePair } from "./plan-region.ts";
import { butts } from "./plan-table-edges.ts";

export interface TableJoint {
  readonly low: number;
  readonly high: number;
  readonly butted: boolean;
  readonly oneTop: boolean;
}

const NO_PAIRS: ReadonlyArray<TablePair> = [];

export function joinedTables(region: PlanRegion): ReadonlyArray<TablePair> {
  return region.footprint.joinedTables ?? NO_PAIRS;
}

function rootOf(parent: Int32Array, at: number): number {
  let root = at;
  while (parent[root] !== root) root = parent[root] ?? root;
  return root;
}

export function topOfEachTable(
  tables: ReadonlyArray<{ readonly number: number; readonly surface: LduRect }>,
  joined: ReadonlyArray<TablePair>,
): Int32Array {
  const parent = Int32Array.from(tables, (_, i) => i);
  for (const [low, high] of joined) {
    const a = tables.findIndex((table) => table.number === low);
    const b = tables.findIndex((table) => table.number === high);
    const first = tables[a]?.surface;
    const second = tables[b]?.surface;
    if (!first || !second || !butts(first, second)) continue;
    const rootA = rootOf(parent, a);
    const rootB = rootOf(parent, b);
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  }
  return parent.map((_, i) => rootOf(parent, i));
}

function samePair(a: TablePair, b: TablePair): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function comparePairs(a: TablePair, b: TablePair): number {
  return a[0] - b[0] || a[1] - b[1];
}

export function tableJoints(region: PlanRegion): ReadonlyArray<TableJoint> {
  const { tables } = region.footprint;
  const listed = joinedTables(region);
  const surfaces = tables.map((table) => mmRectInWorld(region, table.rect));
  const joints: TableJoint[] = [];
  tables.forEach((a, i) => {
    tables.slice(i + 1).forEach((b, k) => {
      const first = surfaces[i];
      const second = surfaces[i + 1 + k];
      if (!first || !second || !butts(first, second)) return;
      const pair: TablePair = a.number < b.number ? [a.number, b.number] : [b.number, a.number];
      const oneTop = listed.some((joined) => samePair(joined, pair));
      joints.push({ low: pair[0], high: pair[1], butted: true, oneTop });
    });
  });
  for (const [low, high] of listed) {
    if (joints.some((joint) => joint.low === low && joint.high === high)) continue;
    joints.push({ low, high, butted: false, oneTop: true });
  }
  return joints.toSorted((a, b) => a.low - b.low || a.high - b.high);
}

function withJoined(region: PlanRegion, pairs: ReadonlyArray<TablePair>): PlanRegion {
  const { joinedTables: _joined, ...footprint } = region.footprint;
  return {
    ...region,
    footprint: pairs.length === 0 ? footprint : { ...footprint, joinedTables: pairs },
  };
}

export function withTablesJoined(
  region: PlanRegion,
  first: number,
  second: number,
  oneTop: boolean,
): PlanRegion {
  const numbers = new Set(region.footprint.tables.map((table) => table.number));
  if (first === second || !numbers.has(first) || !numbers.has(second)) return region;
  const pair: TablePair = first < second ? [first, second] : [second, first];
  const listed = joinedTables(region);
  if (listed.some((joined) => samePair(joined, pair)) === oneTop) return region;
  const others = listed.filter((joined) => !samePair(joined, pair));
  return withJoined(region, oneTop ? [...others, pair].toSorted(comparePairs) : others);
}

export function withoutTable(region: PlanRegion, tableId: string): PlanRegion {
  const removed = region.footprint.tables.find((table) => table.id === tableId);
  if (!removed) return region;
  const kept = {
    ...region,
    footprint: {
      ...region.footprint,
      tables: region.footprint.tables.filter((table) => table.id !== tableId),
    },
  };
  return withJoined(
    kept,
    joinedTables(region).filter((pair) => !pair.includes(removed.number)),
  );
}
