import type { LduRect } from "./plan-region.ts";

export const ALONG_X = 0;
export const ALONG_Z = 1;
export const EDGE_FLOATS = 4;
export const EDGE_AXIS = 0;
export const EDGE_LINE = 1;
export const EDGE_FROM = 2;
export const EDGE_TO = 3;
export const SEAM_FLOATS = 5;
export const SEAM_PAIR = 4;

export interface NamedSurface {
  readonly name: string;
  readonly surface: LduRect;
}

export interface SeamSides {
  readonly low: string;
  readonly high: string;
}

export type RectsCrossSeam = (
  seam: Float64Array,
  seamAt: number,
  rects: Float64Array,
  count: number,
  slackLdu: number,
) => boolean;

export interface TableSeams {
  readonly edges: Float64Array;
  readonly pairs: ReadonlyArray<string>;
  readonly sides: ReadonlyArray<SeamSides>;
  readonly slackLdu: number;
}

export type BoundsMeetSeam = (seams: Float64Array, bounds: Float64Array, offset: number) => boolean;

let seamEngine: RectsCrossSeam | null = null;
let boundsEngine: BoundsMeetSeam | null = null;

export function useSeamEngine(engine: RectsCrossSeam, bounds: BoundsMeetSeam): void {
  seamEngine = engine;
  boundsEngine = bounds;
}

export function engineBoundsMeetSeam(
  seams: Float64Array,
  bounds: Float64Array,
  offset: number,
): boolean {
  if (boundsEngine === null) throw new Error("the layout module is not loaded");
  return boundsEngine(seams, bounds, offset);
}

export function rectsCrossSeam(
  seam: Float64Array,
  seamAt: number,
  rects: Float64Array,
  count: number,
  slackLdu: number,
): boolean {
  if (seamEngine === null) throw new Error("the layout module is not loaded");
  return seamEngine(seam, seamAt, rects, count, slackLdu);
}

type Interval = readonly [number, number];

export interface TableEdge {
  readonly axis: number;
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly outward: -1 | 1;
}

export function tableEdgesOf(rect: LduRect): ReadonlyArray<TableEdge> {
  return [
    { axis: ALONG_X, line: rect.minZ, from: rect.minX, to: rect.maxX, outward: -1 },
    { axis: ALONG_X, line: rect.maxZ, from: rect.minX, to: rect.maxX, outward: 1 },
    { axis: ALONG_Z, line: rect.minX, from: rect.minZ, to: rect.maxZ, outward: -1 },
    { axis: ALONG_Z, line: rect.maxX, from: rect.minZ, to: rect.maxZ, outward: 1 },
  ];
}

function across(rect: LduRect, axis: number): Interval {
  return axis === ALONG_X ? [rect.minZ, rect.maxZ] : [rect.minX, rect.maxX];
}

function along(rect: LduRect, axis: number): Interval {
  return axis === ALONG_X ? [rect.minX, rect.maxX] : [rect.minZ, rect.maxZ];
}

function coversOutward(other: LduRect, edge: TableEdge): boolean {
  const [low, high] = across(other, edge.axis);
  return edge.outward < 0
    ? low < edge.line && high >= edge.line
    : high > edge.line && low <= edge.line;
}

function meetsLine(obstacle: LduRect, edge: TableEdge): boolean {
  const [low, high] = across(obstacle, edge.axis);
  return low <= edge.line && edge.line <= high;
}

function subtract(intervals: ReadonlyArray<Interval>, cut: Interval): Interval[] {
  const [low, high] = cut;
  const kept: Interval[] = [];
  for (const [from, to] of intervals) {
    const before = Math.min(to, low);
    if (from < before) kept.push([from, before]);
    const after = Math.max(from, high);
    if (after < to) kept.push([after, to]);
  }
  return kept;
}

function merged(intervals: ReadonlyArray<Interval>): Interval[] {
  const sorted = intervals.toSorted((a, b) => a[0] - b[0]);
  const joined: Interval[] = [];
  for (const [from, to] of sorted) {
    const last = joined.at(-1);
    if (last !== undefined && from <= last[1])
      joined[joined.length - 1] = [last[0], Math.max(last[1], to)];
    else joined.push([from, to]);
  }
  return joined;
}

function within(intervals: ReadonlyArray<Interval>, keep: ReadonlyArray<Interval>): Interval[] {
  const kept: Interval[] = [];
  for (const [from, to] of intervals) {
    for (const [low, high] of keep) {
      const start = Math.max(from, low);
      const end = Math.min(to, high);
      if (start < end) kept.push([start, end]);
    }
  }
  return merged(kept);
}

export interface OpenFloor {
  readonly walls: ReadonlyArray<LduRect> | null;
  readonly closed: ReadonlyArray<LduRect>;
}

function onOpenFloor(intervals: Interval[], edge: TableEdge, open: OpenFloor): Interval[] {
  let kept = intervals;
  if (open.walls !== null) {
    const beyond = open.walls
      .filter((rect) => coversOutward(rect, edge))
      .map((rect) => along(rect, edge.axis));
    kept = within(kept, beyond);
  }
  for (const rect of open.closed) {
    if (coversOutward(rect, edge)) kept = subtract(kept, along(rect, edge.axis));
  }
  return kept;
}

export function freeTableEdges(
  surfaces: ReadonlyArray<LduRect>,
  obstacles: ReadonlyArray<LduRect>,
  openFloor: OpenFloor | null = null,
): Float64Array {
  const free: number[] = [];
  surfaces.forEach((table, i) => {
    for (const edge of tableEdgesOf(table)) {
      let open: Interval[] = edge.from < edge.to ? [[edge.from, edge.to]] : [];
      surfaces.forEach((other, j) => {
        if (j !== i && coversOutward(other, edge)) open = subtract(open, along(other, edge.axis));
      });
      for (const obstacle of obstacles) {
        if (meetsLine(obstacle, edge)) open = subtract(open, along(obstacle, edge.axis));
      }
      if (openFloor !== null) open = onOpenFloor(open, edge, openFloor);
      for (const [from, to] of open) free.push(edge.axis, edge.line, from, to);
    }
  });
  return Float64Array.from(free);
}

interface Seam {
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly firstBelow: boolean;
}

function seamBetween(a: LduRect, b: LduRect, axis: number): Seam | null {
  const [aLow, aHigh] = across(a, axis);
  const [bLow, bHigh] = across(b, axis);
  const firstBelow = aHigh === bLow;
  if (!firstBelow && bHigh !== aLow) return null;
  const [aFrom, aTo] = along(a, axis);
  const [bFrom, bTo] = along(b, axis);
  const from = Math.max(aFrom, bFrom);
  const to = Math.min(aTo, bTo);
  return from < to ? { line: firstBelow ? aHigh : bHigh, from, to, firstBelow } : null;
}

export function butts(a: LduRect, b: LduRect): boolean {
  return seamBetween(a, b, ALONG_X) !== null || seamBetween(a, b, ALONG_Z) !== null;
}

export function tableSeams(
  tables: ReadonlyArray<NamedSurface>,
  topOf: ArrayLike<number> | null = null,
  slackLdu = 0,
): TableSeams {
  const edges: number[] = [];
  const pairs: string[] = [];
  const sides: SeamSides[] = [];
  tables.forEach((a, i) => {
    tables.slice(i + 1).forEach((b, k) => {
      if (topOf !== null && topOf[i] === topOf[i + 1 + k]) return;
      for (const axis of [ALONG_X, ALONG_Z]) {
        const seam = seamBetween(a.surface, b.surface, axis);
        if (!seam) continue;
        edges.push(axis, seam.line, seam.from, seam.to, pairs.length);
        pairs.push(`"${a.name}" and "${b.name}"`);
        sides.push(seam.firstBelow ? { low: a.name, high: b.name } : { low: b.name, high: a.name });
      }
    });
  });
  return { edges: Float64Array.from(edges), pairs, sides, slackLdu: slackLdu > 0 ? slackLdu : 0 };
}

const movedBack = new WeakMap<Float64Array, Float64Array>();

export function seamsMovedBack(seams: Float64Array, x: number, z: number): Float64Array {
  const moved = movedBack.get(seams) ?? Float64Array.from(seams);
  movedBack.set(seams, moved);
  for (let seam = 0; seam < seams.length; seam += SEAM_FLOATS) {
    const alongX = seams[seam + EDGE_AXIS] === ALONG_X;
    moved[seam + EDGE_LINE] = (seams[seam + EDGE_LINE] ?? Number.NaN) - (alongX ? z : x);
    moved[seam + EDGE_FROM] = (seams[seam + EDGE_FROM] ?? Number.NaN) - (alongX ? x : z);
    moved[seam + EDGE_TO] = (seams[seam + EDGE_TO] ?? Number.NaN) - (alongX ? x : z);
  }
  return moved;
}
