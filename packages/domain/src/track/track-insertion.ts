import {
  HALF_TURN_16,
  STUD_LDU,
  attachPose16,
  composePose16,
  normalizeHeading16,
  planeHypot,
  pose16,
  pose16Equals,
  rotateZeta16,
  subtractZeta16,
  zeta16ImaginarySign,
  zeta16RealSign,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import { WORLD_TRACK_FRAME, type TrackFrame } from "./end-gaps.ts";
import type { TrackArrangement } from "./track-arrangement.ts";
import { NO_END, type TrackGraph } from "./track-graph.ts";
import type { TrackLayout } from "./track-layout.ts";

export type InsertionEnds = readonly [atRunEntry: number, atRunExit: number];

export interface TrackInsertion {
  readonly placement: Pose16;
  readonly yPlates: number;
  readonly replaces: ReadonlySet<number>;
  readonly joins: number;
  readonly ends: InsertionEnds;
  readonly otherRuns: number;
  readonly offJointStuds: number | null;
}

interface RunLink {
  readonly placement: number;
  readonly entry: number;
  readonly exit: number;
}

const RUN_REACH = 16;
const RUN_PIECE_ENDS = 2;
const SPAN_CHECK_LDU = 1;

export function trackInsertions(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  arrangement: TrackArrangement,
): ReadonlyArray<TrackInsertion> {
  const links = runThrough(graph, layout, liftable, through);
  const at = links.findIndex((link) => link.placement === through);
  if (at < 0) return [];
  const connectors = arrangement.ends;
  const spans = endSpans(connectors);
  const [only, second] = arrangement.pieces;
  const yPlates = layout.yPlates(through);
  const found: TrackInsertion[] = [];
  for (let first = 0; first <= at; first++) {
    const entry = links[first]?.entry ?? NO_END;
    const outward = endPose(graph, layout, entry);
    const mate = pose16(outward.position, outward.heading + HALF_TURN_16);
    for (let held = 0; held < connectors.length; held++) {
      const local = connectors[held];
      if (!local) continue;
      const placement = attachPose16(local, mate);
      for (let last = at; last < links.length; last++) {
        const exit = links[last]?.exit ?? NO_END;
        const span = planeHypot(
          (graph.endXLdu[exit] ?? 0) - (graph.endXLdu[entry] ?? 0),
          (graph.endZLdu[exit] ?? 0) - (graph.endZLdu[entry] ?? 0),
        );
        const target = endPose(graph, layout, exit);
        for (let other = 0; other < connectors.length; other++) {
          const far = connectors[other];
          if (other === held || !far) continue;
          if (Math.abs((spans[held * connectors.length + other] ?? 0) - span) > SPAN_CHECK_LDU) {
            continue;
          }
          if (!pose16Equals(composePose16(placement, far), target)) continue;
          const along = replacedBy(links, first, last);
          if (along.size === 1 && !second && layout.piece(through) === only?.piece) continue;
          const others = otherRunsReplaced(graph, layout, liftable, placement, connectors, [
            held,
            other,
          ]);
          if (others === null) continue;
          if ([...others.replaces].some((placementIndex) => along.has(placementIndex))) continue;
          found.push({
            placement,
            yPlates,
            replaces: new Set([...along, ...others.replaces].toSorted((a, b) => a - b)),
            joins: joined(graph, entry) + joined(graph, exit) + others.joins,
            ends: [held, other],
            otherRuns: others.runs,
            offJointStuds:
              others.replaces.size > 0
                ? null
                : offJointStuds(graph, layout, liftable, yPlates, placement, connectors, [
                    held,
                    other,
                  ]),
          });
        }
      }
    }
  }
  return found;
}

interface OtherRuns {
  readonly replaces: ReadonlySet<number>;
  readonly joins: number;
  readonly runs: number;
}

const NO_OTHER_RUNS: OtherRuns = { replaces: new Set(), joins: 0, runs: 0 };

function otherRunsReplaced(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  placement: Pose16,
  connectors: ReadonlyArray<Pose16>,
  matched: ReadonlyArray<number>,
): OtherRuns | null {
  const unmatched: number[] = [];
  for (let c = 0; c < connectors.length; c++) {
    if (matched.includes(c)) continue;
    const local = connectors[c];
    if (!local) return null;
    const end = laidEndAt(graph, layout, liftable, composePose16(placement, local));
    if (end !== NO_END) unmatched.push(end);
  }
  if (unmatched.length === 0) return NO_OTHER_RUNS;
  const replaces = new Set<number>();
  let joins = 0;
  let runs = 0;
  while (unmatched.length > 0) {
    const start = unmatched.shift() ?? NO_END;
    const stretch = stretchFrom(graph, layout, liftable, start, unmatched);
    if (stretch === null) return null;
    unmatched.splice(unmatched.indexOf(stretch.end), 1);
    for (const piece of stretch.pieces) replaces.add(piece);
    joins += joined(graph, start) + joined(graph, stretch.end);
    runs++;
  }
  return { replaces, joins, runs };
}

function offJointStuds(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  yPlates: number,
  placement: Pose16,
  connectors: ReadonlyArray<Pose16>,
  matched: ReadonlyArray<number>,
): number | null {
  let nearest: number | null = null;
  for (let c = 0; c < connectors.length; c++) {
    const local = connectors[c];
    if (!local || matched.includes(c)) continue;
    const off = offJointOf(graph, layout, liftable, yPlates, composePose16(placement, local));
    if (off !== null && (nearest === null || off < nearest)) nearest = off;
  }
  return nearest;
}

function offJointOf(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  yPlates: number,
  pose: Pose16,
): number | null {
  const { xLdu, zLdu } = lduOf(pose);
  for (let placement = 0; placement < liftable; placement++) {
    const start = graph.endStart[placement] ?? 0;
    if (!betweenEnds(graph, layout, start, xLdu, zLdu)) continue;
    if (!inRun(graph, layout, liftable, placement, yPlates)) continue;
    const off = studsFromNearerEnd(
      endPose(graph, layout, start),
      endPose(graph, layout, start + 1),
      pose,
    );
    if (off !== null) return off;
  }
  return null;
}

function studsFromNearerEnd(near: Pose16, far: Pose16, pose: Pose16): number | null {
  if (normalizeHeading16(far.heading - near.heading) !== HALF_TURN_16) return null;
  if (normalizeHeading16(pose.heading - far.heading) % HALF_TURN_16 !== 0) return null;
  const span = rotateZeta16(subtractZeta16(far.position, near.position), -far.heading);
  const at = rotateZeta16(subtractZeta16(pose.position, near.position), -far.heading);
  if (zeta16ImaginarySign(span) !== 0 || zeta16ImaginarySign(at) !== 0) return null;
  if (zeta16RealSign(at) <= 0 || zeta16RealSign(subtractZeta16(span, at)) <= 0) return null;
  const studs = zeta16ToStuds(at).x;
  return Math.min(studs, zeta16ToStuds(span).x - studs);
}

function laidEndAt(graph: TrackGraph, layout: TrackLayout, liftable: number, pose: Pose16): number {
  const { xLdu, zLdu } = lduOf(pose);
  for (let end = 0; end < graph.endPlacement.length; end++) {
    const placement = graph.endPlacement[end] ?? 0;
    if (placement >= liftable) continue;
    const frame = frameOf(graph, layout, end);
    if (Math.abs((graph.endXLdu[end] ?? 0) - frame.xLdu - xLdu) > SPAN_CHECK_LDU) continue;
    if (Math.abs((graph.endZLdu[end] ?? 0) - frame.zLdu - zLdu) > SPAN_CHECK_LDU) continue;
    if (pose16Equals(endPose(graph, layout, end), pose)) return end;
  }
  return NO_END;
}

function lduOf(pose: Pose16): { readonly xLdu: number; readonly zLdu: number } {
  const studs = zeta16ToStuds(pose.position);
  return { xLdu: studs.x * STUD_LDU, zLdu: studs.z * STUD_LDU };
}

function frameOf(graph: TrackGraph, layout: TrackLayout, end: number): TrackFrame {
  const id = graph.endFrame[end] ?? WORLD_TRACK_FRAME.id;
  return id === WORLD_TRACK_FRAME.id
    ? WORLD_TRACK_FRAME
    : layout.frame(graph.endPlacement[end] ?? 0);
}

function betweenEnds(
  graph: TrackGraph,
  layout: TrackLayout,
  start: number,
  xLdu: number,
  zLdu: number,
): boolean {
  const frame = frameOf(graph, layout, start);
  const ax = (graph.endXLdu[start] ?? 0) - frame.xLdu;
  const bx = (graph.endXLdu[start + 1] ?? 0) - frame.xLdu;
  const az = (graph.endZLdu[start] ?? 0) - frame.zLdu;
  const bz = (graph.endZLdu[start + 1] ?? 0) - frame.zLdu;
  return (
    xLdu >= Math.min(ax, bx) - SPAN_CHECK_LDU &&
    xLdu <= Math.max(ax, bx) + SPAN_CHECK_LDU &&
    zLdu >= Math.min(az, bz) - SPAN_CHECK_LDU &&
    zLdu <= Math.max(az, bz) + SPAN_CHECK_LDU
  );
}

function stretchFrom(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  start: number,
  candidates: ReadonlyArray<number>,
): { readonly end: number; readonly pieces: ReadonlyArray<number> } | null {
  const links = runThrough(graph, layout, liftable, graph.endPlacement[start] ?? 0);
  const from = links.findIndex((link) => link.entry === start || link.exit === start);
  if (from < 0) return null;
  const forward = links[from]?.entry === start;
  for (const end of candidates) {
    const to = links.findIndex((link) => (forward ? link.exit : link.entry) === end);
    if (to < 0 || (forward ? to < from : to > from)) continue;
    const [low, high] = forward ? [from, to] : [to, from];
    return { end, pieces: links.slice(low, high + 1).map((link) => link.placement) };
  }
  return null;
}

function runThrough(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
): ReadonlyArray<RunLink> {
  const yPlates = layout.yPlates(through);
  if (!inRun(graph, layout, liftable, through, yPlates)) return [];
  const start = graph.endStart[through] ?? 0;
  const seen = new Set([through]);
  const ahead = walk(graph, layout, liftable, start + 1, yPlates, seen);
  const behind = walk(graph, layout, liftable, start, yPlates, seen);
  return [
    ...behind
      .toReversed()
      .map(({ placement, entry, exit }) => ({ placement, entry: exit, exit: entry })),
    { placement: through, entry: start, exit: start + 1 },
    ...ahead,
  ];
}

function walk(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  from: number,
  yPlates: number,
  seen: Set<number>,
): RunLink[] {
  const links: RunLink[] = [];
  let end = from;
  while (links.length < RUN_REACH) {
    const entry = graph.endPartner[end] ?? NO_END;
    if (entry === NO_END) break;
    const placement = graph.endPlacement[entry] ?? 0;
    if (seen.has(placement) || !inRun(graph, layout, liftable, placement, yPlates)) break;
    const start = graph.endStart[placement] ?? 0;
    const exit = entry === start ? start + 1 : start;
    links.push({ placement, entry, exit });
    seen.add(placement);
    end = exit;
  }
  return links;
}

function inRun(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  placement: number,
  yPlates: number,
): boolean {
  const ends = (graph.endStart[placement + 1] ?? 0) - (graph.endStart[placement] ?? 0);
  return (
    placement < liftable &&
    ends === RUN_PIECE_ENDS &&
    layout.rise(placement) === 0 &&
    layout.yPlates(placement) === yPlates
  );
}

function endSpans(ends: ReadonlyArray<Pose16>): Float64Array {
  const studs = ends.map((end) => zeta16ToStuds(end.position));
  const spans = new Float64Array(ends.length * ends.length);
  studs.forEach((a, i) =>
    studs.forEach((b, j) => {
      spans[i * ends.length + j] = planeHypot(b.x - a.x, b.z - a.z) * STUD_LDU;
    }),
  );
  return spans;
}

function endPose(graph: TrackGraph, layout: TrackLayout, end: number): Pose16 {
  return layout.connectorPose(graph.endPlacement[end] ?? 0, graph.endConnector[end] ?? 0);
}

function joined(graph: TrackGraph, end: number): number {
  return (graph.endPartner[end] ?? NO_END) === NO_END ? 0 : 1;
}

function replacedBy(
  links: ReadonlyArray<RunLink>,
  first: number,
  last: number,
): ReadonlySet<number> {
  return new Set(
    links
      .slice(first, last + 1)
      .map((link) => link.placement)
      .toSorted((a, b) => a - b),
  );
}
