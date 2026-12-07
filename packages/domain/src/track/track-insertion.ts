import {
  HALF_TURN_16,
  attachPose16,
  composePose16,
  conjugateZeta16,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  subtractZeta16,
  zeta16ImaginarySign,
  zeta16RealSign,
  zeta16ToStuds,
  type Pose16,
  type Zeta16,
} from "@brr/math";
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
const NOTHING: ReadonlyArray<number> = [];

interface ExactIndex {
  readonly poses: ReadonlyArray<Pose16>;
  readonly endsAt: ReadonlyMap<string, ReadonlyArray<number>>;
  readonly piecesAlong: ReadonlyMap<string, ReadonlyArray<number>>;
}

const exactIndexes = new WeakMap<TrackGraph, ExactIndex>();

function poseKey({ position, heading }: Pose16): string {
  return `${normalizeHeading16(heading)}:${position.join(",")}`;
}

function lineKey(heading: number, position: Zeta16): string {
  const along = normalizeHeading16(heading) % HALF_TURN_16;
  const turned = rotateZeta16(position, -along);
  return `${along}:${subtractZeta16(turned, conjugateZeta16(turned)).join(",")}`;
}

function listed(lists: Map<string, number[]>, key: string, value: number): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

function exactIndex(graph: TrackGraph, layout: TrackLayout): ExactIndex {
  const known = exactIndexes.get(graph);
  if (known) return known;
  const poses: Pose16[] = [];
  const endsAt = new Map<string, number[]>();
  for (let end = 0; end < graph.endPlacement.length; end++) {
    const pose = layout.connectorPose(graph.endPlacement[end] ?? 0, graph.endConnector[end] ?? 0);
    poses.push(pose);
    listed(endsAt, poseKey(pose), end);
  }
  const piecesAlong = new Map<string, number[]>();
  for (let placement = 0; placement < graph.placementCount; placement++) {
    const start = graph.endStart[placement] ?? 0;
    const near = poses[start];
    const far = poses[start + 1];
    if ((graph.endStart[placement + 1] ?? 0) - start !== RUN_PIECE_ENDS || !near || !far) continue;
    listed(piecesAlong, lineKey(far.heading, near.position), placement);
  }
  const index = { poses, endsAt, piecesAlong };
  exactIndexes.set(graph, index);
  return index;
}

export function prepareInsertions(graph: TrackGraph, layout: TrackLayout): void {
  exactIndex(graph, layout);
}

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
  const index = exactIndex(graph, layout);
  const [only, second] = arrangement.pieces;
  const yPlates = layout.yPlates(through);
  const found: TrackInsertion[] = [];
  const exitsAt = new Map<string, number[]>();
  for (let last = at; last < links.length; last++) {
    const target = index.poses[links[last]?.exit ?? NO_END];
    if (target) listed(exitsAt, poseKey(target), last);
  }
  for (let first = 0; first <= at; first++) {
    const entry = links[first]?.entry ?? NO_END;
    const outward = index.poses[entry];
    if (!outward) continue;
    const mate = pose16(outward.position, outward.heading + HALF_TURN_16);
    for (let held = 0; held < connectors.length; held++) {
      const local = connectors[held];
      if (!local) continue;
      const placement = attachPose16(local, mate);
      const placedEnds = connectors.map((far) => composePose16(placement, far));
      for (const { last, other } of exitsMatched(exitsAt, placedEnds, held)) {
        const exit = links[last]?.exit ?? NO_END;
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
  return found;
}

interface ExitMatch {
  readonly last: number;
  readonly other: number;
}

function exitsMatched(
  exitsAt: ReadonlyMap<string, ReadonlyArray<number>>,
  placedEnds: ReadonlyArray<Pose16>,
  held: number,
): ReadonlyArray<ExitMatch> {
  const matches: ExitMatch[] = [];
  placedEnds.forEach((placedFar, other) => {
    if (other === held) return;
    for (const last of exitsAt.get(poseKey(placedFar)) ?? NOTHING) matches.push({ last, other });
  });
  return matches.toSorted((a, b) => a.last - b.last || a.other - b.other);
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
  const { poses, piecesAlong } = exactIndex(graph, layout);
  for (const placement of piecesAlong.get(lineKey(pose.heading, pose.position)) ?? NOTHING) {
    if (!inRun(graph, layout, liftable, placement, yPlates)) continue;
    const start = graph.endStart[placement] ?? 0;
    const near = poses[start];
    const far = poses[start + 1];
    const off = near && far ? studsFromNearerEnd(near, far, pose) : null;
    if (off !== null) return off;
  }
  return null;
}

export type StraightThrough =
  | { readonly kind: "level"; readonly studs: number }
  | { readonly kind: "ramp" };

const RAMP_STRAIGHT: StraightThrough = { kind: "ramp" };

export function straightThrough(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
): StraightThrough | null {
  const links = runThrough(graph, layout, liftable, through);
  const at = links.findIndex((link) => link.placement === through);
  const { poses } = exactIndex(graph, layout);
  if (at < 0) {
    return climbingStraight(graph, layout, liftable, poses, through) ? RAMP_STRAIGHT : null;
  }
  const line = straightLineOf(poses, links[at]);
  if (line === null) return null;
  let first = at;
  while (first > 0 && straightLineOf(poses, links[first - 1]) === line) first--;
  let last = at;
  while (last + 1 < links.length && straightLineOf(poses, links[last + 1]) === line) last++;
  const from = poses[links[first]?.entry ?? NO_END];
  const to = poses[links[last]?.exit ?? NO_END];
  if (!from || !to) return null;
  const span = rotateZeta16(subtractZeta16(to.position, from.position), -to.heading);
  return { kind: "level", studs: zeta16ToStuds(span).x };
}

function climbingStraight(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  poses: ReadonlyArray<Pose16>,
  placement: number,
): boolean {
  const start = graph.endStart[placement] ?? 0;
  return (
    placement < liftable &&
    (graph.endStart[placement + 1] ?? 0) - start === RUN_PIECE_ENDS &&
    layout.rise(placement) !== 0 &&
    straightLineOf(poses, { placement, entry: start, exit: start + 1 }) !== null
  );
}

function straightLineOf(poses: ReadonlyArray<Pose16>, link: RunLink | undefined): string | null {
  const entry = link ? poses[link.entry] : undefined;
  const exit = link ? poses[link.exit] : undefined;
  if (!entry || !exit) return null;
  if (normalizeHeading16(exit.heading - entry.heading) !== HALF_TURN_16) return null;
  const span = rotateZeta16(subtractZeta16(exit.position, entry.position), -exit.heading);
  if (zeta16ImaginarySign(span) !== 0 || zeta16RealSign(span) <= 0) return null;
  return lineKey(exit.heading, entry.position);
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
  for (const end of exactIndex(graph, layout).endsAt.get(poseKey(pose)) ?? NOTHING) {
    if ((graph.endPlacement[end] ?? 0) < liftable) return end;
  }
  return NO_END;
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
