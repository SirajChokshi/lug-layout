import { parseExactRational, type ExactRational } from "@brr/math";

export interface Interval {
  readonly from: ExactRational;
  readonly to: ExactRational;
}

export function interval([from, to]: readonly [unknown, unknown]): Interval {
  return { from: parseExactRational(from), to: parseExactRational(to) };
}
