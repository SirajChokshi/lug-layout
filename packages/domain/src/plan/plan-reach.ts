import {
  ALONG_X,
  EDGE_AXIS,
  EDGE_FLOATS,
  EDGE_FROM,
  EDGE_LINE,
  EDGE_TO,
} from "./plan-table-edges.ts";

const POINT_FLOATS = 2;
const ENDS_PER_EDGE = 2;

export interface ReachContext {
  readonly limitLdu: number;
  readonly free: Float64Array;
  readonly ends: Float64Array;
  readonly strips: Float64Array;
}

export function reachContext(free: Float64Array, limitLdu: number): ReachContext {
  const edges = free.length / EDGE_FLOATS;
  const ends = new Float64Array(edges * ENDS_PER_EDGE * POINT_FLOATS);
  const strips = new Float64Array(edges * ENDS_PER_EDGE * POINT_FLOATS);
  for (let e = 0; e < edges; e++) {
    const at = e * EDGE_FLOATS;
    const line = free[at + EDGE_LINE] ?? NaN;
    const from = free[at + EDGE_FROM] ?? NaN;
    const to = free[at + EDGE_TO] ?? NaN;
    const end = e * ENDS_PER_EDGE * POINT_FLOATS;
    const low = line - limitLdu;
    const high = line + limitLdu;
    if (free[at + EDGE_AXIS] === ALONG_X) {
      ends.set([from, line, to, line], end);
      strips.set([from, low, to, high], end);
    } else {
      ends.set([line, from, line, to], end);
      strips.set([low, from, high, to], end);
    }
  }
  return { limitLdu, free, ends, strips };
}
