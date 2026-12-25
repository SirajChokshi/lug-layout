import { STUD_LDU } from "@brr/math";
import type { LduRect } from "./plan-region.ts";
import type { ReachContext } from "./plan-reach.ts";
import { RECT_STRIDE } from "./rect-cut.ts";

const REACH_ARC_STEP_LDU = STUD_LDU / 2;
const REACH_ARC_MAX_COLUMNS = 512;

const POINT_FLOATS = 2;

export interface ReachBands {
  readonly within: Float64Array;
  readonly beyond: Float64Array;
}

interface Disk {
  readonly x: number;
  readonly z: number;
}

const NO_DISKS: ReadonlyArray<Disk> = [];

function disksOf(reach: ReachContext): ReadonlyArray<Disk> {
  const seen = new Set<string>();
  const disks: Disk[] = [];
  for (let e = 0; e < reach.ends.length; e += POINT_FLOATS) {
    const x = reach.ends[e] ?? Number.NaN;
    const z = reach.ends[e + 1] ?? Number.NaN;
    const key = `${x},${z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    disks.push({ x, z });
  }
  return disks;
}

function diskMeets(table: LduRect, disk: Disk, limitLdu: number): boolean {
  const dx = Math.max(table.minX - disk.x, disk.x - table.maxX, 0);
  const dz = Math.max(table.minZ - disk.z, disk.z - table.maxZ, 0);
  return dx * dx + dz * dz < limitLdu * limitLdu;
}

function diskHolds(table: LduRect, disk: Disk, limitLdu: number): boolean {
  const dx = Math.max(Math.abs(table.minX - disk.x), Math.abs(table.maxX - disk.x));
  const dz = Math.max(Math.abs(table.minZ - disk.z), Math.abs(table.maxZ - disk.z));
  return dx * dx + dz * dz <= limitLdu * limitLdu;
}

function arcColumns(limitLdu: number): number {
  return Math.min(REACH_ARC_MAX_COLUMNS, Math.ceil((Math.PI * limitLdu) / REACH_ARC_STEP_LDU));
}

function columnBreaks(
  table: LduRect,
  reach: ReachContext,
  disks: ReadonlyArray<Disk>,
): ReadonlyArray<number> {
  const { strips, limitLdu } = reach;
  const breaks = [table.minX, table.maxX];
  const inside = (x: number): boolean => table.minX < x && x < table.maxX;
  for (let s = 0; s < strips.length; s += RECT_STRIDE) {
    for (const x of [strips[s] ?? Number.NaN, strips[s + 2] ?? Number.NaN]) {
      if (inside(x)) breaks.push(x);
    }
  }
  const columns = arcColumns(limitLdu);
  for (const disk of disks) {
    for (let k = 0; k <= columns; k++) {
      const x = disk.x - limitLdu * Math.cos((Math.PI * k) / columns);
      if (inside(x)) breaks.push(x);
    }
  }
  return [...new Set(breaks)].toSorted((a, b) => a - b);
}

function stripsOver(table: LduRect, strips: Float64Array): Float64Array {
  const over: number[] = [];
  for (let s = 0; s < strips.length; s += RECT_STRIDE) {
    const minX = strips[s] ?? Number.NaN;
    const minZ = strips[s + 1] ?? Number.NaN;
    const maxX = strips[s + 2] ?? Number.NaN;
    const maxZ = strips[s + 3] ?? Number.NaN;
    if (minX >= table.maxX || maxX <= table.minX) continue;
    if (minZ >= table.maxZ || maxZ <= table.minZ) continue;
    over.push(minX, minZ, maxX, maxZ);
  }
  return Float64Array.from(over);
}

function diskUnderStrip(
  table: LduRect,
  disk: Disk,
  limitLdu: number,
  strips: Float64Array,
): boolean {
  const minX = Math.max(table.minX, disk.x - limitLdu);
  const minZ = Math.max(table.minZ, disk.z - limitLdu);
  const maxX = Math.min(table.maxX, disk.x + limitLdu);
  const maxZ = Math.min(table.maxZ, disk.z + limitLdu);
  for (let s = 0; s < strips.length; s += RECT_STRIDE) {
    if (
      (strips[s] ?? Number.NaN) <= minX &&
      (strips[s + 1] ?? Number.NaN) <= minZ &&
      (strips[s + 2] ?? Number.NaN) >= maxX &&
      (strips[s + 3] ?? Number.NaN) >= maxZ
    ) {
      return true;
    }
  }
  return false;
}

function halfChord(limitLdu: number, dx: number): number {
  const left = limitLdu * limitLdu - dx * dx;
  return left > 0 ? Math.sqrt(left) : 0;
}

function coveredIn(
  table: LduRect,
  reach: ReachContext,
  disks: ReadonlyArray<Disk>,
  x0: number,
  x1: number,
): number[] {
  const { strips, limitLdu } = reach;
  const spans: Array<readonly [number, number]> = [];
  for (let s = 0; s < strips.length; s += RECT_STRIDE) {
    if ((strips[s] ?? Number.NaN) > x0 || (strips[s + 2] ?? Number.NaN) < x1) continue;
    spans.push([strips[s + 1] ?? Number.NaN, strips[s + 3] ?? Number.NaN]);
  }
  for (const disk of disks) {
    const half = Math.min(halfChord(limitLdu, x0 - disk.x), halfChord(limitLdu, x1 - disk.x));
    if (half > 0) spans.push([disk.z - half, disk.z + half]);
  }
  const merged: number[] = [];
  for (const [low, high] of spans.toSorted((a, b) => a[0] - b[0])) {
    const from = Math.max(low, table.minZ);
    const to = Math.min(high, table.maxZ);
    if (!(from < to)) continue;
    const last = merged.length - 1;
    if (last > 0 && from <= (merged[last] ?? Number.NaN)) {
      merged[last] = Math.max(merged[last] ?? Number.NaN, to);
    } else {
      merged.push(from, to);
    }
  }
  return merged;
}

function uncoveredIn(table: LduRect, covered: ReadonlyArray<number>): number[] {
  const gaps: number[] = [];
  let at = table.minZ;
  for (let i = 0; i < covered.length; i += 2) {
    const from = covered[i] ?? Number.NaN;
    if (at < from) gaps.push(at, from);
    at = covered[i + 1] ?? Number.NaN;
  }
  if (at < table.maxZ) gaps.push(at, table.maxZ);
  return gaps;
}

function sameSpans(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

class BandColumns {
  readonly rects: number[] = [];
  private spans: ReadonlyArray<number> = [];
  private first = 0;

  add(x0: number, x1: number, spans: ReadonlyArray<number>, continuesColumn: boolean): void {
    if (continuesColumn && sameSpans(spans, this.spans)) {
      for (let r = this.first; r < this.rects.length; r += RECT_STRIDE) this.rects[r + 2] = x1;
      return;
    }
    this.spans = spans;
    this.first = this.rects.length;
    for (let i = 0; i < spans.length; i += 2) {
      this.rects.push(x0, spans[i] ?? Number.NaN, x1, spans[i + 1] ?? Number.NaN);
    }
  }
}

export function reachBands(reach: ReachContext, tables: ReadonlyArray<LduRect>): ReachBands {
  const within = new BandColumns();
  const beyond = new BandColumns();
  const disks = disksOf(reach);
  const { limitLdu } = reach;
  for (const table of tables) {
    if (!(table.minX < table.maxX && table.minZ < table.maxZ)) continue;
    const near = disks.filter((disk) => diskMeets(table, disk, limitLdu));
    if (near.some((disk) => diskHolds(table, disk, limitLdu))) {
      within.add(table.minX, table.maxX, [table.minZ, table.maxZ], false);
      continue;
    }
    const over = { ...reach, strips: stripsOver(table, reach.strips) };
    const hidden = near.every((disk) => diskUnderStrip(table, disk, limitLdu, over.strips));
    const felt = hidden ? NO_DISKS : near;
    const breaks = columnBreaks(table, reach, felt);
    for (let c = 0; c + 1 < breaks.length; c++) {
      const x0 = breaks[c] ?? Number.NaN;
      const x1 = breaks[c + 1] ?? Number.NaN;
      const covered = coveredIn(table, over, felt, x0, x1);
      within.add(x0, x1, covered, c > 0);
      beyond.add(x0, x1, uncoveredIn(table, covered), c > 0);
    }
  }
  return { within: Float64Array.from(within.rects), beyond: Float64Array.from(beyond.rects) };
}
