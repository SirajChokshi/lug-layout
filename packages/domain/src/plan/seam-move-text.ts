import { STUD_LDU } from "@brr/math";
import type { PlanPlacement } from "./plan-rules.ts";
import { ALONG_X, type SeamSides } from "./plan-table-edges.ts";

export const BESIDE_FLOATS = 2;
export const BESIDE_MODEL = 0;
export const BESIDE_SIDES = 1;
export const NOTHING_BESIDE = new Float64Array(0);

export function flushSide(axis: number, towards: number): number {
  return 1 << ((axis === ALONG_X ? 0 : 2) + (towards < 0 ? 0 : 1));
}

interface SeamMoves {
  readonly towardLow: number;
  readonly towardHigh: number;
}

export interface Beside {
  readonly sides: number;
  readonly what: "it" | "its modules";
}

export function besideOf(models: ReadonlyArray<PlanPlacement>, what: Beside["what"]): Beside {
  const moving = new Set(models.map((model) => model.source));
  let sides = 0;
  for (const { beside = NOTHING_BESIDE } of models) {
    for (let k = 0; k < beside.length; k += BESIDE_FLOATS) {
      if (!moving.has(beside[k + BESIDE_MODEL] ?? Number.NaN))
        sides |= beside[k + BESIDE_SIDES] ?? 0;
    }
  }
  return { sides, what };
}

const studsText = (studs: number): string => `${studs} ${studs === 1 ? "stud" : "studs"}`;

export function seamMovesText(
  verb: string,
  moves: SeamMoves,
  sides: SeamSides,
  axis: number,
  beside: Beside,
): string | null {
  const pushes = (towards: number): boolean => (beside.sides & flushSide(axis, towards)) !== 0;
  const [nearest, other] = [
    { studs: -moves.towardLow / STUD_LDU, table: sides.low, pushes: pushes(-1) },
    { studs: moves.towardHigh / STUD_LDU, table: sides.high, pushes: pushes(1) },
  ]
    .filter((move) => Number.isFinite(move.studs))
    .toSorted((a, b) => a.studs - b.studs || Number(a.pushes) - Number(b.pushes));
  if (nearest === undefined) return null;
  const first = `${verb} ${studsText(nearest.studs)} toward "${nearest.table}"`;
  const along = nearest.pushes ? `, along with what's beside ${beside.what} there` : "";
  if (other === undefined || other.pushes) return `${first}${along}`;
  const studs = nearest.studs === 1 ? studsText(other.studs) : `${other.studs}`;
  return `${first}${along}${nearest.pushes ? "," : ""} or ${studs} toward "${other.table}"`;
}
