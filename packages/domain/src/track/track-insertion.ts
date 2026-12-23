import {
  HALF_TURN_16,
  conjugateZeta16,
  normalizeHeading16,
  pose16,
  zeta16,
  rotateZeta16,
  subtractZeta16,
  zeta16ImaginarySign,
  zeta16RealSign,
  zeta16ToStuds,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { NETWORK_POSE_WORDS, writeNetworkPose, type LayoutKernel } from "../layout-kernel.ts";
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
  readonly line: Pose16;
  readonly bypass: -1 | 0 | 1;
}

interface RunLink {
  readonly placement: number;
  readonly entry: number;
  readonly exit: number;
}

const RUN_REACH = 16;
const RUN_PIECE_ENDS = 2;
const PREPARE = 0;
const QUERY = 1;
const COEFFICIENT_WORDS = 2;
const ZETA_COEFFICIENTS = 8;
interface ExactIndex {
  readonly poses: ReadonlyArray<Pose16>;
  readonly endsAt: ReadonlyMap<string, ReadonlyArray<number>>;
  readonly piecesAlong: ReadonlyMap<string, ReadonlyArray<number>>;
}

const exactIndexes = new WeakMap<TrackGraph, ExactIndex>();
const prepared = new WeakMap<LayoutKernel, TrackGraph>();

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
  const piecesAlong = new Map<string, number[]>();
  for (let end = 0; end < graph.endPlacement.length; end++) {
    const pose = layout.connectorPose(graph.endPlacement[end] ?? 0, graph.endConnector[end] ?? 0);
    poses.push(pose);
    listed(endsAt, poseKey(pose), end);
  }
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

function stagedLayout(graph: TrackGraph, layout: TrackLayout): Uint32Array {
  let ends = 0;
  for (let p = 0; p < layout.count; p++) {
    ends += (graph.endStart[p + 1] ?? 0) - (graph.endStart[p] ?? 0);
  }
  const words = new Uint32Array(
    1 + layout.count * (4 + NETWORK_POSE_WORDS) + ends * (NETWORK_POSE_WORDS + 1),
  );
  let at = 0;
  words[at++] = layout.count;
  for (let p = 0; p < layout.count; p++) {
    words[at++] = layout.piece(p);
    words[at++] = layout.yPlates(p) >>> 0;
    words[at++] = layout.rise(p) >>> 0;
    writeNetworkPose(words, at, layout.pose(p));
    at += NETWORK_POSE_WORDS;
    const start = graph.endStart[p] ?? 0;
    const end = graph.endStart[p + 1] ?? start;
    words[at++] = end - start;
    for (let e = start; e < end; e++) {
      writeNetworkPose(words, at, layout.connectorPose(p, graph.endConnector[e] ?? 0));
      at += NETWORK_POSE_WORDS;
      words[at++] = (graph.endPartner[e] ?? NO_END) >>> 0;
    }
  }
  return words;
}

function stagedArrangement(arrangement: TrackArrangement): Uint32Array {
  const words = new Uint32Array(
    2 +
      arrangement.ends.length * NETWORK_POSE_WORDS +
      arrangement.pieces.length * (1 + NETWORK_POSE_WORDS),
  );
  let at = 0;
  words[at++] = arrangement.ends.length;
  for (const end of arrangement.ends) {
    writeNetworkPose(words, at, end);
    at += NETWORK_POSE_WORDS;
  }
  words[at++] = arrangement.pieces.length;
  for (const piece of arrangement.pieces) {
    words[at++] = piece.piece;
    writeNetworkPose(words, at, piece.placement);
    at += NETWORK_POSE_WORDS;
  }
  return words;
}

function readPose(words: Int32Array, at: number): Pose16 {
  const position = Array.from({ length: ZETA_COEFFICIENTS }, (_, k) => {
    const low = BigInt(words[at + COEFFICIENT_WORDS * k] ?? 0) & 0xffffffffn;
    const high = BigInt(words[at + COEFFICIENT_WORDS * k + 1] ?? 0);
    return BigInt.asIntN(64, (high << 32n) | low);
  });
  return pose16(zeta16(position), words[at + NETWORK_POSE_WORDS - 1] ?? 0);
}

function readFloat(words: Int32Array, at: number): number {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setInt32(0, words[at] ?? 0, true);
  bits.setInt32(4, words[at + 1] ?? 0, true);
  return bits.getFloat64(0, true);
}

export function prepareInsertions(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
): void {
  exactIndex(graph, layout);
  kernel.trackInsertions(PREPARE, 0, 0, stagedLayout(graph, layout));
  prepared.set(kernel, graph);
}

export function trackInsertions(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  arrangement: TrackArrangement,
): ReadonlyArray<TrackInsertion> {
  if (prepared.get(kernel) !== graph) prepareInsertions(kernel, graph, layout);
  const { count, words } = kernel.trackInsertions(
    QUERY,
    through,
    liftable,
    stagedArrangement(arrangement),
  );
  const found: TrackInsertion[] = [];
  let at = 0;
  for (let k = 0; k < count; k++) {
    const placement = readPose(words, at);
    at += NETWORK_POSE_WORDS;
    const yPlates = words[at++] ?? 0;
    const joins = words[at++] ?? 0;
    const entry = words[at++] ?? 0;
    const exit = words[at++] ?? 0;
    const otherRuns = words[at++] ?? 0;
    const hasOff = words[at++] ?? 0;
    const off = readFloat(words, at);
    at += 2;
    const line = readPose(words, at);
    at += NETWORK_POSE_WORDS;
    const bypass = (words[at++] ?? 0) as -1 | 0 | 1;
    const replaced = words[at++] ?? 0;
    const replaces = new Set<number>();
    for (let r = 0; r < replaced; r++) replaces.add(words[at++] ?? 0);
    found.push({
      placement,
      yPlates,
      replaces,
      joins,
      ends: [entry, exit],
      otherRuns,
      offJointStuds: hasOff === 1 ? off : null,
      line,
      bypass,
    });
  }
  return found;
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
