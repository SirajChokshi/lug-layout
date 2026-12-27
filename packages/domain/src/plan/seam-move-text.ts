import { STUD_LDU } from "@brr/math";
import type { SeamSides } from "./plan-table-edges.ts";
import { besideOn } from "./seam-meetings.ts";

interface SeamMoves {
  readonly towardLow: number;
  readonly towardHigh: number;
}

const THERE = ", along with what's beside it there";
const ON_THAT_SIDE = ", along with what's beside it on that side";

const studsText = (studs: number): string => `${studs} ${studs === 1 ? "stud" : "studs"}`;

export function seamMovesText(
  verb: string,
  moves: SeamMoves,
  sides: SeamSides,
  axis: number,
  beside: number,
): string | null {
  const [nearest, other] = [
    { studs: -moves.towardLow / STUD_LDU, table: sides.low, takes: besideOn(beside, axis, -1) },
    { studs: moves.towardHigh / STUD_LDU, table: sides.high, takes: besideOn(beside, axis, 1) },
  ]
    .filter((move) => Number.isFinite(move.studs))
    .toSorted((a, b) => a.studs - b.studs);
  if (nearest === undefined) return null;
  const first = `${verb} ${studsText(nearest.studs)} toward "${nearest.table}"`;
  if (other === undefined) return nearest.takes ? `${first}${THERE}` : first;
  const studs = nearest.studs === 1 ? studsText(other.studs) : `${other.studs}`;
  const second = `or ${studs} toward "${other.table}"`;
  if (nearest.takes && other.takes) return `${first} ${second}${ON_THAT_SIDE}`;
  if (nearest.takes) return `${first}${THERE}, ${second}`;
  return `${first} ${second}${other.takes ? THERE : ""}`;
}
