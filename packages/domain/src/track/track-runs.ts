import { NO_END, type TrackGraph } from "./track-graph.ts";

export function trackRuns(graph: TrackGraph): Int32Array {
  const run = new Int32Array(graph.placementCount);
  for (let placement = 0; placement < run.length; placement++) run[placement] = placement;
  const root = (placement: number): number => {
    let at = placement;
    while ((run[at] ?? at) !== at) at = run[at] ?? at;
    for (let step = placement; step !== at;) {
      const up = run[step] ?? at;
      run[step] = at;
      step = up;
    }
    return at;
  };
  for (let end = 0; end < graph.endCount; end++) {
    const partner = graph.endPartner[end] ?? NO_END;
    if (partner === NO_END) continue;
    const a = root(graph.endPlacement[end] ?? 0);
    const b = root(graph.endPlacement[partner] ?? 0);
    if (a !== b) run[Math.max(a, b)] = Math.min(a, b);
  }
  for (let placement = 0; placement < run.length; placement++) run[placement] = root(placement);
  return run;
}
