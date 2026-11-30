import { parseExactRational, type ExactRational } from "@brr/math";

export interface PlanPoint {
  readonly x: number;
  readonly z: number;
}

export interface ExactPlanPoint {
  readonly x: ExactRational;
  readonly z: ExactRational;
}

export interface Interval {
  readonly from: ExactRational;
  readonly to: ExactRational;
}

export interface RationalPoint {
  readonly x: unknown;
  readonly z: unknown;
}

export function exactPlanPoint(point: RationalPoint): ExactPlanPoint {
  return { x: parseExactRational(point.x), z: parseExactRational(point.z) };
}

export function interval([from, to]: readonly [unknown, unknown]): Interval {
  return { from: parseExactRational(from), to: parseExactRational(to) };
}
