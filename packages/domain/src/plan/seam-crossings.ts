import {
  coverFloats,
  coverSeams,
  coverSet,
  stagedAt,
  type CoverageKernel,
  type CoverSet,
} from "../kernel-cover.ts";
import { EDGE_FLOATS, SEAM_FLOATS, type TableSeams } from "./plan-table-edges.ts";
import { RECT_FLOATS } from "./plan-shape.ts";

export interface AskedSeams extends TableSeams {
  readonly lines: CoverSet;
}

export function askedSeams(seams: TableSeams, kernel: CoverageKernel): AskedSeams {
  const { edges } = seams;
  const lines = edges.filter((_, i) => i % SEAM_FLOATS < EDGE_FLOATS);
  return { ...seams, lines: coverSet(lines, kernel) };
}

export function crossesAnySeam(
  { lines, slackLdu }: AskedSeams,
  rects: Float64Array,
  count: number,
): boolean {
  if (count === 0 || lines.surfaceEdges.length === 0) return false;
  return coverSeams(lines, rects, count, slackLdu) > 0;
}

export function crossedSeams(seams: AskedSeams, footing: Float64Array): ReadonlySet<number> {
  const crossed = new Set<number>();
  const count = footing.length / RECT_FLOATS;
  if (count === 0 || seams.edges.length === 0) return crossed;
  const found = coverSeams(seams.lines, footing, count, seams.slackLdu);
  const floats = coverFloats(seams.lines);
  const from = stagedAt(seams.lines);
  for (let i = 0; i < found; i++) crossed.add((floats[from + i] ?? Number.NaN) * SEAM_FLOATS);
  return crossed;
}
