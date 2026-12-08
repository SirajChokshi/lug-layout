import { compareIsolatedLoops, comparePieceBoxes } from "@brr/schema/world";
import type { IsolatedLoop, PieceBox, PlanRegion } from "./plan-region.ts";

export const NO_LOOP = -1;

export interface ReversingLoop {
  readonly pieces: ReadonlyArray<PieceBox>;
  readonly isolated: boolean;
}

const NO_LOOPS: ReadonlyArray<IsolatedLoop> = [];

export function isolatedLoops(region: PlanRegion): ReadonlyArray<IsolatedLoop> {
  return region.footprint.isolatedLoops ?? NO_LOOPS;
}

export function loopKey(pieces: ReadonlyArray<PieceBox>): string {
  return pieces.map((box) => box.join(",")).join(";");
}

export class LoopMarks {
  readonly count: number;
  private readonly index: ReadonlyMap<string, number>;

  constructor(loops: ReadonlyArray<IsolatedLoop>) {
    this.count = loops.length;
    this.index = new Map(loops.map((loop, i) => [loopKey(loop.pieces), i]));
  }

  find(pieces: ReadonlyArray<PieceBox>): number {
    return this.index.get(loopKey(pieces)) ?? NO_LOOP;
  }
}

export function withLoopIsolated(
  region: PlanRegion,
  pieces: ReadonlyArray<PieceBox>,
  isolated: boolean,
): PlanRegion {
  const key = loopKey(pieces);
  const loops = isolatedLoops(region);
  const known = loops.some((loop) => loopKey(loop.pieces) === key);
  if (known === isolated) return region;
  const next = isolated
    ? [...loops, { pieces: pieces.toSorted(comparePieceBoxes) }].toSorted(compareIsolatedLoops)
    : loops.filter((loop) => loopKey(loop.pieces) !== key);
  const { isolatedLoops: _isolated, ...footprint } = region.footprint;
  return {
    ...region,
    footprint: next.length === 0 ? footprint : { ...footprint, isolatedLoops: next },
  };
}
