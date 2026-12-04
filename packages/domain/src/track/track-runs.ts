import { NO_END, type TrackGraph } from "./track-graph.ts";

const UNLISTED = -1;

export function trackRuns(graph: TrackGraph, pieces: ReadonlyArray<number>): Int32Array {
  const listedAt = new Int32Array(graph.placementCount).fill(UNLISTED);
  pieces.forEach((piece, listed) => {
    if (piece >= 0 && piece < listedAt.length) listedAt[piece] = listed;
  });
  const run = Int32Array.from(pieces, (_, listed) => listed);
  const root = (listed: number): number => {
    let at = listed;
    while ((run[at] ?? at) !== at) at = run[at] ?? at;
    for (let step = listed; step !== at;) {
      const up = run[step] ?? at;
      run[step] = at;
      step = up;
    }
    return at;
  };
  for (let end = 0; end < graph.endCount; end++) {
    const partner = graph.endPartner[end] ?? NO_END;
    if (partner === NO_END) continue;
    const a = listedAt[graph.endPlacement[end] ?? UNLISTED] ?? UNLISTED;
    const b = listedAt[graph.endPlacement[partner] ?? UNLISTED] ?? UNLISTED;
    if (a === UNLISTED || b === UNLISTED) continue;
    const ra = root(a);
    const rb = root(b);
    if (ra !== rb) run[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  for (let listed = 0; listed < run.length; listed++) run[listed] = root(listed);
  return run;
}
