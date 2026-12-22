const ISO_5455_MANTISSAS = [1, 2, 5] as const;
const DECADE = 10;
const LARGEST_DENOMINATOR = 10_000;

function isoDenominators(): ReadonlyArray<number> {
  const denominators: number[] = [];
  for (let decade = 1; decade <= LARGEST_DENOMINATOR; decade *= DECADE) {
    for (const mantissa of ISO_5455_MANTISSAS) {
      const denominator = mantissa * decade;
      if (denominator <= LARGEST_DENOMINATOR) denominators.push(denominator);
    }
  }
  return denominators;
}

export const ISO_SCALE_DENOMINATORS: ReadonlyArray<number> = isoDenominators();

export const TILED_SCALE_DENOMINATORS: ReadonlyArray<number> = ISO_SCALE_DENOMINATORS.filter(
  (denominator) => denominator <= 100,
);

export function largestFittingScale(fits: (denominator: number) => boolean): number {
  for (const denominator of ISO_SCALE_DENOMINATORS) {
    if (fits(denominator)) return denominator;
  }
  return LARGEST_DENOMINATOR;
}

import { MM_PER_STUD } from "@brr/math";

const MIN_GRID_GAP_MM = 3;
const MAJOR_GRID_STUDS = 8;

export interface StudGridSteps {
  readonly minor: number;
  readonly major: number;
}

export function studGridSteps(denominator: number): StudGridSteps | null {
  const mmPerStud = MM_PER_STUD / denominator;
  if (MAJOR_GRID_STUDS * mmPerStud < MIN_GRID_GAP_MM) return null;
  let minor = 1;
  while (minor * mmPerStud < MIN_GRID_GAP_MM) minor *= 2;
  return { minor, major: MAJOR_GRID_STUDS };
}

function everyStuds(studs: number): string {
  return studs === 1 ? "every stud" : `every ${studs} studs`;
}

export function studGridText(denominator: number): string | null {
  const steps = studGridSteps(denominator);
  if (steps === null) return null;
  const { minor, major } = steps;
  return minor === major
    ? `stud grid ${everyStuds(major)}`
    : `stud grid ${everyStuds(minor)}, heavy ${everyStuds(major)}`;
}

export function scaleText(denominator: number): string {
  return `1:${denominator.toLocaleString("en-US")}`;
}
