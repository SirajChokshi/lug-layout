import { compareEndPoints } from "@brr/schema/world";
import type { EndMark, MarkedEnd, PlanRegion } from "./plan-region.ts";

export const NO_MARK = -1;
export const MARK_CONTINUES = 0;
export const MARK_DEAD_END = 1;

export interface TrackEndPoint {
  readonly x: number;
  readonly z: number;
}

const NO_ENDS: ReadonlyArray<MarkedEnd> = [];

export function markedEnds(region: PlanRegion): ReadonlyArray<MarkedEnd> {
  return region.footprint.markedEnds ?? NO_ENDS;
}

export function markCode(kind: EndMark): number {
  switch (kind) {
    case "continues":
      return MARK_CONTINUES;
    case "dead-end":
      return MARK_DEAD_END;
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled end mark ${String(unhandled)}`);
    }
  }
}

export class EndMarks {
  readonly count: number;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly kind: Uint8Array;

  constructor(marks: ReadonlyArray<MarkedEnd>) {
    const sorted = marks.toSorted(compareEndPoints);
    this.count = sorted.length;
    this.x = Float64Array.from(sorted, (mark) => mark.x);
    this.z = Float64Array.from(sorted, (mark) => mark.z);
    this.kind = Uint8Array.from(sorted, (mark) => markCode(mark.kind));
  }

  find(x: number, z: number): number {
    let low = 0;
    let high = this.count - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const mx = this.x[middle] ?? Number.NaN;
      const mz = this.z[middle] ?? Number.NaN;
      if (mx === x && mz === z) return middle;
      if (mx < x || (mx === x && mz < z)) low = middle + 1;
      else high = middle - 1;
    }
    return NO_MARK;
  }
}

export function withEndMarked(
  region: PlanRegion,
  end: TrackEndPoint,
  kind: EndMark | null,
): PlanRegion {
  const marks = markedEnds(region);
  const known = marks.find((mark) => mark.x === end.x && mark.z === end.z);
  if ((known?.kind ?? null) === kind) return region;
  const others = marks.filter((mark) => mark !== known);
  const next =
    kind === null ? others : [...others, { x: end.x, z: end.z, kind }].toSorted(compareEndPoints);
  const { markedEnds: _marked, ...footprint } = region.footprint;
  return {
    ...region,
    footprint: next.length === 0 ? footprint : { ...footprint, markedEnds: next },
  };
}
