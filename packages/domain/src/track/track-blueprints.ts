import {
  HALF_TURN_16,
  POSE16_IDENTITY,
  QUARTER_TURN_16,
  ZETA16_ORDER,
  ZETA16_ZERO,
  isLatticePose16,
  normalizeHeading16,
  pose16,
  pose16Equals,
  rotateZeta16,
  subtractZeta16,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { solveClosure, type SearchBudget } from "./closure.ts";
import type { DrawingKit } from "./drawing-kit.ts";
import type { TrackRoute } from "./track-layout.ts";
import {
  connectorPose,
  continuingExit,
  layMoves,
  trackMove,
  type PlacedPiece,
  type TrackMove,
  type TrackPieceDef,
} from "./track-pose.ts";
import { runMoves, type TrackRun } from "./track-solver.ts";

export interface Turnout {
  readonly piece: TrackPieceDef;
  readonly points: number;
  readonly straight: number;
  readonly branch: number;
}

export type RouteEnds = readonly [number, number];

export interface Crossing {
  readonly piece: TrackPieceDef;
  readonly routes: readonly [RouteEnds, RouteEnds];
}

const MAX_MAIN_STRAIGHTS = 16;
const MAX_CROSSOVER_MOVES = 4;

export function crossingOf(
  piece: TrackPieceDef,
  routes: ReadonlyArray<TrackRoute>,
): Crossing | null {
  for (let a = 0; a < routes.length; a++) {
    for (let b = a + 1; b < routes.length; b++) {
      const first = routes[a];
      const second = routes[b];
      if (!first || !second) continue;
      const shared = [second.from, second.to].some((end) => end === first.from || end === first.to);
      if (shared) continue;
      return {
        piece,
        routes: [
          [first.from, first.to],
          [second.from, second.to],
        ],
      };
    }
  }
  return null;
}

export function turnoutOf(piece: TrackPieceDef, routes: ReadonlyArray<TrackRoute>): Turnout | null {
  for (const { from } of routes) {
    const exits = routes.filter((route) => route.from === from).map((route) => route.to);
    const straight = continuingExit(piece, from);
    const branch = exits.find((exit) => exit !== straight);
    if (exits.length !== 2 || straight === null || branch === undefined) continue;
    if (!exits.includes(straight)) continue;
    return { piece, points: from, straight, branch };
  }
  return null;
}

export function ovalBlueprint(kit: DrawingKit, straights: number): ReadonlyArray<PlacedPiece> {
  const side = [
    ...repeated(kit.straight, straights),
    ...repeated(kit.left, HALF_TURN_16 / kit.left.turn),
  ];
  const { placed, end } = layMoves(POSE16_IDENTITY, [...side, ...side]);
  return pose16Equals(end, POSE16_IDENTITY) ? placed : [];
}

export function passingSidingBlueprint(
  kit: DrawingKit,
  turnout: Turnout,
  mirror: Turnout,
  size: number,
  budget: SearchBudget,
): ReadonlyArray<PlacedPiece> {
  let sidings = 0;
  for (let between = 0; between <= MAX_MAIN_STRAIGHTS; between++) {
    const { placed } = layMoves(POSE16_IDENTITY, [
      trackMove(turnout.piece, turnout.points, turnout.straight),
      ...repeated(kit.straight, between),
      trackMove(mirror.piece, mirror.straight, mirror.points),
    ]);
    const [first] = placed;
    const last = placed[placed.length - 1];
    if (!first || !last) return [];
    const from = connectorPose(first, turnout.branch);
    const result = solveClosure(kit, from, connectorPose(last, mirror.branch), budget);
    if (result.kind !== "exact" || curvesOf(result.run) > 2 * divergence(turnout)) continue;
    if (sidings++ < size) continue;
    return [...placed, ...layMoves(from, runMoves(kit, result.run)).placed];
  }
  return [];
}

export function reversingLoopBlueprint(
  kit: DrawingKit,
  turnout: Turnout,
  budget: SearchBudget,
): ReadonlyArray<PlacedPiece> {
  const { placed } = layMoves(POSE16_IDENTITY, [
    trackMove(turnout.piece, turnout.points, turnout.straight),
  ]);
  const [points] = placed;
  if (!points) return [];
  const from = connectorPose(points, turnout.straight);
  const result = solveClosure(kit, from, connectorPose(points, turnout.branch), budget);
  return result.kind === "exact"
    ? [...placed, ...layMoves(from, runMoves(kit, result.run)).placed]
    : [];
}

export function crossoverBlueprint(kit: DrawingKit, turnout: Turnout): ReadonlyArray<PlacedPiece> {
  return laidCrossover(kit, turnout)?.placed ?? [];
}

export function doubleOvalBlueprint(
  kit: DrawingKit,
  turnout: Turnout,
  mirror: Turnout,
  straights: number,
): ReadonlyArray<PlacedPiece> {
  const apart = straightsBetweenLines(kit, turnout);
  const quarter = QUARTER_TURN_16 / kit.left.turn;
  if (apart === null || apart !== straightsBetweenLines(kit, mirror)) return [];
  if (!Number.isInteger(quarter)) return [];
  const inner = ovalBlueprint(kit, straights);
  if (inner.length === 0) return [];
  const turn = repeated(kit.left, quarter);
  const side = [
    ...repeated(kit.straight, straights + 2 * apart),
    ...turn,
    ...repeated(kit.straight, 2 * apart),
    ...turn,
  ];
  const behind = straightsFrom(ZETA16_ZERO, HALF_TURN_16, kit, apart);
  const start = pose16(
    straightsFrom(behind, -QUARTER_TURN_16, kit, apart),
    POSE16_IDENTITY.heading,
  );
  const { placed, end } = layMoves(start, [...side, ...side]);
  return pose16Equals(end, start) ? [...inner, ...placed] : [];
}

interface LaidCrossover {
  readonly placed: ReadonlyArray<PlacedPiece>;
  readonly firstLine: Pose16;
  readonly secondLine: Pose16;
}

function laidCrossover(kit: DrawingKit, turnout: Turnout): LaidCrossover | null {
  const { placed, end: alongFirst } = layMoves(POSE16_IDENTITY, [
    trackMove(turnout.piece, turnout.points, turnout.straight),
  ]);
  const [first] = placed;
  if (!first) return null;
  const from = connectorPose(first, turnout.branch);
  const into = trackMove(turnout.piece, turnout.branch, turnout.points);
  for (let length = 0; length <= MAX_CROSSOVER_MOVES; length++) {
    for (const between of movesOfLength(kit, length)) {
      const { placed: rest, end } = layMoves(from, [...between, into]);
      if (end.heading !== alongFirst.heading || !isLatticePose16(end)) continue;
      return { placed: [first, ...rest], firstLine: alongFirst, secondLine: end };
    }
  }
  return null;
}

function straightsBetweenLines(kit: DrawingKit, turnout: Turnout): number | null {
  const crossover = laidCrossover(kit, turnout);
  if (!crossover) return null;
  const { firstLine, secondLine } = crossover;
  const offset = subtractZeta16(secondLine.position, firstLine.position);
  const across = pose16(rotateZeta16(offset, -firstLine.heading), POSE16_IDENTITY.heading);
  if (!isLatticePose16(across)) return null;
  const signed = across.position[QUARTER_TURN_16] ?? 0n;
  const studs = signed < 0n ? -signed : signed;
  if (studs === 0n || studs % kit.straightStuds !== 0n) return null;
  return Number(studs / kit.straightStuds);
}

function straightsFrom(from: Zeta16, heading: number, kit: DrawingKit, count: number): Zeta16 {
  return layMoves(pose16(from, heading), repeated(kit.straight, count)).end.position;
}

function movesOfLength(kit: DrawingKit, length: number): ReadonlyArray<ReadonlyArray<TrackMove>> {
  if (length === 0) return [[]];
  const shorter = movesOfLength(kit, length - 1);
  return [kit.straight, kit.left, kit.right].flatMap((move) =>
    shorter.map((moves) => [move, ...moves]),
  );
}

function repeated(move: TrackMove, count: number): ReadonlyArray<TrackMove> {
  return Array.from({ length: count }, () => move);
}

function divergence({ piece, straight, branch }: Turnout): number {
  const steps = normalizeHeading16(
    (piece.connectors[branch]?.heading ?? 0) - (piece.connectors[straight]?.heading ?? 0),
  );
  return Math.min(steps, ZETA16_ORDER - steps);
}

function curvesOf(run: TrackRun): number {
  let curves = 0;
  for (const segment of run.segments) if (segment.kind === "turn") curves += segment.curves;
  return curves;
}
