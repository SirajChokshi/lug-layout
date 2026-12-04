import { NO_END, type TrackGraph, type TrackLayout } from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { heightText, type LabelView } from "./size-labels.ts";

const GROUND_PLATES = 0;
const HOVER_ID = "height:hover";

export interface TrackHeightProfile {
  readonly layout: Pick<TrackLayout, "count" | "yPlates" | "rise">;
  readonly graph: Pick<
    TrackGraph,
    "endStart" | "endPartner" | "endPlacement" | "endYPlates" | "endXLdu" | "endZLdu"
  >;
  readonly topLdu: number;
}

interface Span {
  readonly low: number;
  readonly high: number;
}

function lowPlates(layout: TrackHeightProfile["layout"], p: number): number {
  return Math.min(layout.yPlates(p), layout.yPlates(p) + layout.rise(p));
}

function highPlates(layout: TrackHeightProfile["layout"], p: number): number {
  return Math.max(layout.yPlates(p), layout.yPlates(p) + layout.rise(p));
}

function rootOf(roots: Int32Array, p: number): number {
  let root = p;
  while ((roots[root] ?? root) !== root) root = roots[root] ?? root;
  let at = p;
  while (at !== root) {
    const next = roots[at] ?? root;
    roots[at] = root;
    at = next;
  }
  return root;
}

function continues(
  { layout, graph }: TrackHeightProfile,
  p: number,
  end: number,
  q: number,
  partner: number,
): boolean {
  const flatP = layout.rise(p) === 0;
  const flatQ = layout.rise(q) === 0;
  if (flatP || flatQ) return flatP && flatQ;
  const upP = graph.endYPlates[end] === highPlates(layout, p);
  const upQ = graph.endYPlates[partner] === highPlates(layout, q);
  return upP !== upQ;
}

function spanText({ low, high }: Span): string {
  return low === high ? heightText(high * PLATE_LDU) : `Ramp ${low}–${high} plates`;
}

function centreOf(graph: TrackHeightProfile["graph"], p: number): readonly [number, number] {
  const first = graph.endStart[p] ?? 0;
  const last = graph.endStart[p + 1] ?? first;
  let x = 0;
  let z = 0;
  for (let e = first; e < last; e++) {
    x += graph.endXLdu[e] ?? 0;
    z += graph.endZLdu[e] ?? 0;
  }
  const ends = Math.max(last - first, 1);
  return [x / ends, z / ends];
}

function labelAt(profile: TrackHeightProfile, p: number, span: Span, id: string | null): LabelView {
  const [x, z] = centreOf(profile.graph, p);
  const text = spanText(span);
  const pieceMid = (lowPlates(profile.layout, p) + highPlates(profile.layout, p)) / 2;
  return {
    id: id ?? `height:${text}:${x}:${z}`,
    kind: "height",
    text,
    x,
    y: profile.topLdu + pieceMid * PLATE_LDU,
    z,
  };
}

function middleMember(profile: TrackHeightProfile, members: ReadonlyArray<number>): number {
  let sumX = 0;
  let sumZ = 0;
  for (const p of members) {
    const [x, z] = centreOf(profile.graph, p);
    sumX += x;
    sumZ += z;
  }
  const meanX = sumX / members.length;
  const meanZ = sumZ / members.length;
  let best = members[0] ?? 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const p of members) {
    const [x, z] = centreOf(profile.graph, p);
    const distance = (x - meanX) ** 2 + (z - meanZ) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = p;
    }
  }
  return best;
}

export function stretchLabels(
  profile: TrackHeightProfile,
  focus: ReadonlySet<number> | null,
): ReadonlyArray<LabelView> {
  const { layout, graph } = profile;
  const count = layout.count;
  const focused = (p: number): boolean => focus === null || focus.has(p);
  const roots = new Int32Array(count);
  for (let p = 0; p < count; p++) roots[p] = p;
  for (let p = 0; p < count; p++) {
    if (!focused(p)) continue;
    const last = graph.endStart[p + 1] ?? 0;
    for (let end = graph.endStart[p] ?? 0; end < last; end++) {
      const partner = graph.endPartner[end] ?? NO_END;
      if (partner === NO_END) continue;
      const q = graph.endPlacement[partner] ?? p;
      if (q === p || !focused(q) || !continues(profile, p, end, q, partner)) continue;
      const a = rootOf(roots, p);
      const b = rootOf(roots, q);
      if (a < b) roots[b] = a;
      else if (b < a) roots[a] = b;
    }
  }
  const stretches = new Map<number, number[]>();
  for (let p = 0; p < count; p++) {
    if (!focused(p)) continue;
    const root = rootOf(roots, p);
    const members = stretches.get(root);
    if (members) members.push(p);
    else stretches.set(root, [p]);
  }
  const labels: LabelView[] = [];
  for (const members of stretches.values()) {
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (const p of members) {
      low = Math.min(low, lowPlates(layout, p));
      high = Math.max(high, highPlates(layout, p));
    }
    if (high <= GROUND_PLATES) continue;
    labels.push(labelAt(profile, middleMember(profile, members), { low, high }, null));
  }
  return labels;
}

export function pieceHeightLabel(profile: TrackHeightProfile, p: number): LabelView | null {
  const { layout } = profile;
  if (p < 0 || p >= layout.count) return null;
  const span = { low: lowPlates(layout, p), high: highPlates(layout, p) };
  return span.high <= GROUND_PLATES ? null : labelAt(profile, p, span, HOVER_ID);
}
