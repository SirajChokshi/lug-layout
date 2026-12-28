import {
  CLOSURE_BUDGET,
  NO_OBSTACLE,
  PROJECTED_ARC,
  PROJECTED_DISTANCE,
  PROJECTED_TANGENT,
  PROJECTION_FLOATS,
  PROJECTION_QUERY_FLOATS,
  QUERY_FROM_ARC,
  QUERY_TANGENT_HALF_SPAN,
  QUERY_TO_ARC,
  QUERY_X,
  QUERY_Z,
  RUN_CROSSING,
  advance,
  continuingExit,
  layMoves,
  outlinesOverlap,
  poseLdu,
  runMoves,
  shortClearClosure,
  solveClosure,
  studlessTopOf,
  trackMove,
  type ClosureEngine,
  type ClosureResult,
  type ClosureSite,
  type FollowedRun,
  type KitOutlines,
  type RouteEnds,
  type StrokeGoal,
  type StrokePath,
  type StrokeRouter,
  type StrokeSite,
  type TrackClearance,
  type TrackMove,
  type TrackPieceDef,
  type TrackRun,
  type KernelBranchAim,
  type KernelBranchSide,
  type KernelStrokeLine,
  type KernelStrokeLines,
  type KernelFitMiss,
  type TrackFrame,
} from "@brr/domain";
import { PART_SUBJECT, type Reason, type Subject } from "@brr/schema/outcome";
import {
  planeHypot,
  HALF_TURN_16,
  STUD_LDU,
  ZETA16_ORDER,
  composePose16,
  normalizeHeading16,
  pose16,
  pose16Equals,
  posesJoin16,
  type Pose16,
} from "@brr/math";
import type { ClosureState, DragField, JoinWithheld } from "./track-drag.ts";
import { TRACK_REASON, type TrackBlock } from "./track-reasons.ts";

export const NO_FIT_MISS: ReadonlyArray<Reason> = [];

export interface SmartFit {
  readonly catalogIndex: number;
  readonly piece: TrackPieceDef;
  readonly placement: Pose16;
  readonly replaces: ReadonlySet<number>;
  readonly matched: RouteEnds;
  readonly carries: RouteEnds;
  readonly outline: Float64Array;
  readonly centreX: number;
  readonly centreZ: number;
  readonly block: TrackBlock | null;
  readonly onOneTable: boolean;
  readonly standing: boolean;
  readonly frame: TrackFrame;
}

export interface PlanPoint {
  readonly x: number;
  readonly z: number;
}

type SwitchHand = "left" | "right";

export interface SideMiss {
  readonly hand: SwitchHand | null;
  readonly block: TrackBlock | null;
}

const FAILED_CLOSURES: ReadonlySet<ClosureState> = new Set(["blocked", "impossible", "limit"]);

export interface SmartParts {
  partName(catalogIndex: number): string;
  crossingsNear(placement: number): ReadonlyArray<SmartFit>;
  turnoutsNear(placement: number): ReadonlyArray<SmartFit>;
  turnoutsAlong(placement: number): ReadonlyArray<SmartFit>;
  strokeLines(
    start: number,
    asked: Pick<KernelStrokeLines, "kind" | "fromArc" | "blockedArc" | "maxLengthLdu">,
    stroke: StrokePath,
    reachable: (placement: number) => boolean,
  ): KernelStrokeLine | null;
  onLaidTrack(x: number, z: number): boolean;
  dropsBranch(branched: boolean, aim: KernelBranchAim, finished: boolean): boolean;
  pieceAt(x: number, z: number): number | null;
  endAhead(placement: number, x: number, z: number): Pose16 | null;
  curved(placement: number): boolean;
  atDragHeight(placement: number): boolean;
  offCrossoverSpacing(a: number, b: number): boolean;
  fitMissed(anchor: Pose16, entry: Pose16): KernelFitMiss | null;
  branchSide(asked: KernelBranchSide): ReadonlyArray<number>;
  shortCrossingApproach(
    stroke: StrokePath,
    crossing: readonly [number, number, number, number, number, number, number, number, number],
  ): PlanPoint | "out-of-reach" | null;
  beside(placement: number): boolean;
  frameOf(placement: number): TrackFrame;
  planningIn(frame: TrackFrame): void;
}

export type NoFit = "no-exact" | "curved" | "spacing" | "along" | "too-close" | SideMiss;

type StepKind = "leave" | "cross" | "merge";

export interface Replacements {
  readonly pieces: Int32Array;
  readonly partAt: Int32Array;
}

export const NO_REPLACEMENTS: Replacements = {
  pieces: new Int32Array(0),
  partAt: new Int32Array(0),
};

export function replacementsBefore(replacements: Replacements, moves: number): Replacements {
  const kept: number[] = [];
  for (let i = 0; i < replacements.partAt.length; i++) {
    if ((replacements.partAt[i] ?? moves) < moves) kept.push(i);
  }
  if (kept.length === replacements.pieces.length) return replacements;
  if (kept.length === 0) return NO_REPLACEMENTS;
  return {
    pieces: Int32Array.from(kept, (i) => replacements.pieces[i] ?? 0),
    partAt: Int32Array.from(kept, (i) => replacements.partAt[i] ?? 0),
  };
}

export function levelThrough({ partAt }: Replacements): number {
  let last = -1;
  for (const at of partAt) last = Math.max(last, at);
  return last + 1;
}

export interface SmartStart {
  readonly pose: Pose16;
  readonly fixed: boolean;
  readonly owner: number;
  readonly strokeMovedBy: (xLdu: number, zLdu: number) => StrokePath;
}

export interface SmartRoute {
  readonly start: Pose16;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly blockedMove: TrackMove | null;
  readonly blocker: number;
  readonly closure: ClosureState;
  readonly withheld: JoinWithheld | null;
  readonly replaces: Replacements;
  readonly noFit: NoFit | null;
  readonly fitMiss: ReadonlyArray<Reason>;
  readonly fitGhost?: SmartFit | null;
  readonly reachable?: ReadonlyArray<TrackMove>;
  readonly goal: Pose16 | null;
  readonly fitted: boolean;
  readonly frame?: TrackFrame;
}

interface CarriedEnds {
  readonly entry: number;
  readonly exit: number;
  readonly entryPose: Pose16;
  readonly entryArc: number;
  readonly exitArc: number;
}

export interface Lead {
  readonly start: Pose16;
  readonly moves: ReadonlyArray<TrackMove>;
}

interface RunBack extends Lead {
  readonly laid: ReadonlyArray<TrackMove>;
  readonly blocker: number;
}

interface Crossed {
  readonly fit: SmartFit;
  readonly start: Pose16;
  readonly lead: ReadonlyArray<TrackMove>;
  readonly move: TrackMove | null;
  readonly exit: Pose16;
  readonly exitArc: number;
  readonly owner: number;
  readonly movedBy: PlanPoint | null;
}

interface Window {
  readonly fromArc: number;
  readonly toArc: number;
}

interface LineMet {
  readonly placement: number;
  readonly arc: number;
  readonly side: PlanPoint | null;
}

interface LeftLine extends LineMet {
  readonly last: number;
}

interface LeftThrough {
  readonly end: Pose16;
  readonly placement: number;
  readonly arc: number;
  readonly offCentre: PlanPoint;
}

interface CrossedAt {
  readonly crossed: Crossed | null;
  readonly missed: SideMiss | "too-close" | null;
  readonly miss: ReadonlyArray<Reason>;
  readonly ghost: SmartFit | null;
}

interface Ranked {
  readonly tried: ReadonlyArray<SmartFit>;
  readonly missed: SideMiss | "too-close" | null;
}

interface StepFrom {
  readonly met: LineMet;
  readonly anchor: Pose16;
  readonly fixed: boolean;
  readonly owner: number;
  readonly segment: FollowedRun;
  readonly fromArc: number;
}

interface LeadIn {
  readonly stroke: StrokePath;
  readonly field: DragField;
  readonly signature: string;
}

interface StepIn extends LeadIn {
  readonly movedBy: SmartStart["strokeMovedBy"];
}

interface Composed {
  readonly start: Pose16;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly replaces: Replacements;
  readonly anchor: Pose16;
  readonly owner: number;
}

const MAX_SMART_PARTS = 8;
const FITS_TRIED = 3;
const JOIN_BACKOFF_PIECES = 4;
const JOIN_SLACK_PIECES = 2;
const HEADING_RADIANS = (2 * Math.PI) / ZETA16_ORDER;
const HEADING_WEIGHT_PIECES_PER_RADIAN = 0.5;
const CACHED_SOLVES = 512;
const LEAD_CLOSURE_WORK = Number.MAX_SAFE_INTEGER;

function leadClosure(
  clear: ReturnType<ClosureEngine>,
  anchor: Pose16,
  entry: Pose16,
  site: ClosureSite,
  arcLeftLdu: number,
): TrackRun | null {
  const job = clear.begin(site.outlines.kit, anchor, entry, site, {
    run: null,
    fewestPieces: 0,
    withinTurns: [],
    arcLeftLdu,
  });
  try {
    for (;;) {
      const result = job.advance(LEAD_CLOSURE_WORK);
      if (result !== null) return result.kind === "exact" ? result.run : null;
    }
  } finally {
    job.drop();
  }
}
const NO_REPLACED: ReadonlySet<number> = new Set();
const NO_MOVES: ReadonlyArray<TrackMove> = [];

function poseKey(pose: Pose16): string {
  return `${normalizeHeading16(pose.heading)}:${pose.position.join(",")}`;
}

function movesKey(moves: ReadonlyArray<TrackMove>): string {
  return moves.map((move) => `${move.piece.id}:${move.from}>${move.to}`).join("/");
}

function flipped(pose: Pose16): Pose16 {
  return pose16(pose.position, pose.heading + HALF_TURN_16);
}

function angleBetween(a: number, b: number): number {
  const d = a - b;
  return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
}

function lateral(from: PlanPoint, to: PlanPoint, at: PlanPoint): number {
  return (to.x - from.x) * (at.z - from.z) - (to.z - from.z) * (at.x - from.x);
}

function headingOf(piece: TrackPieceDef, connector: number): number {
  return piece.connectors[connector]?.heading ?? 0;
}

function handOf({ piece, matched, carries }: SmartFit): SwitchHand | null {
  const [points, free] = carries;
  const onLine = matched[0] === points ? matched[1] : matched[0];
  const straight = continuingExit(piece, points);
  if (straight !== free && straight !== onLine) return null;
  const branch = straight === free ? onLine : free;
  const turn = normalizeHeading16(headingOf(piece, branch) - headingOf(piece, straight));
  if (turn === 0 || turn === HALF_TURN_16) return null;
  return turn < HALF_TURN_16 ? "right" : "left";
}

function isClear(fit: SmartFit): boolean {
  return fit.block === null;
}

function sameNoFit(a: NoFit | null, b: NoFit | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a === "string" || typeof b === "string") return false;
  return a.hand === b.hand && a.block === b.block;
}

interface ScoredFit {
  readonly fit: SmartFit;
  readonly distance: number;
  readonly cost: number;
  readonly beside: boolean;
}

function tableRanks(scored: ReadonlyArray<ScoredFit>): (entry: ScoredFit) => number {
  let bestStraddling: ScoredFit | null = null;
  for (const entry of scored) {
    if (entry.fit.onOneTable) continue;
    if (bestStraddling === null || entry.cost < bestStraddling.cost) bestStraddling = entry;
  }
  const reach = bestStraddling?.distance ?? Number.POSITIVE_INFINITY;
  return ({ fit, distance }) => (fit.onOneTable && distance <= reach ? 0 : 1);
}

function bestFits(scored: ReadonlyArray<ScoredFit>): ReadonlyArray<SmartFit> {
  const tableRank = tableRanks(scored);
  return scored
    .toSorted((a, b) => tableRank(a) - tableRank(b) || a.cost - b.cost)
    .slice(0, FITS_TRIED)
    .map(({ fit }) => fit);
}

function metBy(
  kind: StepKind,
  crossed: LineMet,
  left: LineMet | null,
  joined: LineMet | null,
): LineMet {
  switch (kind) {
    case "leave":
      return left ?? crossed;
    case "merge":
      return joined ?? crossed;
    case "cross":
      return crossed;
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled smart step ${String(unhandled)}`);
    }
  }
}

function headingError(kind: StepKind, outward: number, tangent: number): number {
  if (Number.isNaN(tangent)) return 0;
  switch (kind) {
    case "cross":
      return Math.min(angleBetween(outward, tangent), angleBetween(outward + Math.PI, tangent));
    case "leave":
      return angleBetween(outward, tangent);
    case "merge":
      return angleBetween(outward + Math.PI, tangent);
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled smart step ${String(unhandled)}`);
    }
  }
}

function headsAlong(from: Pose16, to: Pose16, tangent: number): boolean {
  if (Number.isNaN(tangent)) return true;
  const a = poseLdu(from);
  const b = poseLdu(to);
  return (b.x - a.x) * Math.cos(tangent) + (b.z - a.z) * Math.sin(tangent) >= 0;
}

function headsOut(end: Pose16, x: number, z: number): boolean {
  const outward = end.heading * HEADING_RADIANS;
  const ahead = x * Math.cos(outward) + z * Math.sin(outward);
  const aside = z * Math.cos(outward) - x * Math.sin(outward);
  return ahead > Math.abs(aside);
}

export function poseGapLdu(from: Pose16, to: Pose16): number {
  const a = poseLdu(from);
  const b = poseLdu(to);
  return planeHypot(b.x - a.x, b.z - a.z);
}

function reversedMove(outlines: KitOutlines, move: TrackMove): TrackMove | null {
  for (const frame of outlines.frames) {
    if (normalizeHeading16(frame.turn + move.turn) === 0) return frame.move;
  }
  return null;
}

export function runBack(
  router: StrokeRouter,
  onto: Pose16,
  back: StrokePath,
  site: StrokeSite,
): RunBack | null {
  const { moves, blocker } = router.follow(onto, back, site, null);
  let end = onto;
  for (const move of moves) end = advance(end, move);
  const forward: TrackMove[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const move = moves[i];
    const mirrored = move ? reversedMove(router.outlines, move) : null;
    if (!mirrored) return null;
    forward.push(mirrored);
  }
  const start = flipped(end);
  return posesJoin16(layMoves(start, forward).end, onto)
    ? { start, moves: forward, laid: moves, blocker }
    : null;
}

function sameMoves(a: ReadonlyArray<TrackMove>, b: ReadonlyArray<TrackMove>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameInts(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameReplacements(a: Replacements, b: Replacements): boolean {
  return sameInts(a.pieces, b.pieces) && sameInts(a.partAt, b.partAt);
}

function replacementsOf(
  pieces: ReadonlyArray<number>,
  partAt: ReadonlyArray<number>,
): Replacements {
  if (pieces.length === 0) return NO_REPLACEMENTS;
  return { pieces: Int32Array.from(pieces), partAt: Int32Array.from(partAt) };
}

function sameMisses(a: ReadonlyArray<Reason>, b: ReadonlyArray<Reason>): boolean {
  return (
    a.length === b.length &&
    a.every((miss, i) => {
      const other = b[i];
      return (
        other !== undefined &&
        miss.code === other.code &&
        miss.count === other.count &&
        miss.subjects[0]?.id === other.subjects[0]?.id
      );
    })
  );
}

function sameRoute(a: SmartRoute, b: SmartRoute): boolean {
  return (
    pose16Equals(a.start, b.start) &&
    sameMoves(a.moves, b.moves) &&
    sameMoves(a.reachable ?? NO_MOVES, b.reachable ?? NO_MOVES) &&
    a.blockedMove === b.blockedMove &&
    a.blocker === b.blocker &&
    a.closure === b.closure &&
    a.withheld === b.withheld &&
    sameNoFit(a.noFit, b.noFit) &&
    sameMisses(a.fitMiss, b.fitMiss) &&
    (a.goal === null ? b.goal === null : b.goal !== null && pose16Equals(a.goal, b.goal)) &&
    sameReplacements(a.replaces, b.replaces)
  );
}

function bounded<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= CACHED_SOLVES) cache.clear();
  cache.set(key, value);
  return value;
}

export class HeldRun {
  private readonly run: { -readonly [Key in keyof FollowedRun]: FollowedRun[Key] } = {
    moves: NO_MOVES,
    progressLdu: new Float64Array(0),
    blocked: null,
    blocker: NO_OBSTACLE,
    joined: false,
  };

  hold({ moves, progressLdu, blocked, blocker, joined }: FollowedRun): FollowedRun {
    const { run } = this;
    if (run.progressLdu.length !== progressLdu.length) {
      run.progressLdu = new Float64Array(progressLdu.length);
    }
    run.progressLdu.set(progressLdu);
    run.moves = moves;
    run.blocked = blocked;
    run.blocker = blocker;
    run.joined = joined;
    return run;
  }
}

export class SmartRun {
  private readonly heldSegment = new HeldRun();
  private readonly query = new Float64Array(PROJECTION_QUERY_FLOATS);
  private readonly projection = new Float64Array(PROJECTION_FLOATS);
  private readonly leads = new Map<string, TrackRun | null>();
  private readonly drawnLeads = new Map<string, ReadonlyArray<TrackMove> | null>();
  private readonly wholes = new Map<string, ClosureResult>();
  private readonly lifts = new Map<number, boolean>();
  private readonly crossedAt = new Map<string, CrossedAt>();
  private readonly fitsNear = new Map<string, ReadonlyArray<SmartFit>>();
  private readonly at = new Float64Array(2);
  private readonly headingWeightLdu: number;
  private solvedIn: DragField | null = null;
  private lastRoute: SmartRoute | null = null;
  private strayCheckedLdu = 0;
  private strayed = false;

  constructor(
    private readonly router: StrokeRouter,
    private readonly outlines: KitOutlines,
    private readonly parts: SmartParts,
    private readonly liftable: number,
    private readonly canLift: (placement: number) => boolean,
    private readonly closures: ClosureEngine,
  ) {
    this.headingWeightLdu = HEADING_WEIGHT_PIECES_PER_RADIAN * outlines.maxLengthLdu;
  }

  private fallback = false;
  private branching = false;

  frameAt(field: DragField, followed: FollowedRun): TrackFrame {
    const met = field.placementOf(followed.blocker);
    return this.parts.frameOf(met ?? -1);
  }

  planIn(
    frame: TrackFrame,
    start: SmartStart,
    stroke: StrokePath,
    field: DragField,
    followed: FollowedRun,
  ): SmartRoute | null {
    this.parts.planningIn(frame);
    try {
      const route = this.plan(start, stroke, field.inFrame(frame), followed, null);
      return route ? { ...route, frame } : null;
    } finally {
      this.parts.planningIn(this.parts.frameOf(-1));
    }
  }

  plan(
    start: SmartStart,
    stroke: StrokePath,
    field: DragField,
    followed: FollowedRun,
    goal: StrokeGoal | null,
  ): SmartRoute | null {
    const met = field.placementOf(followed.blocker);
    let route = this.planned(start, stroke, field, followed, goal);
    if (
      route &&
      FAILED_CLOSURES.has(route.closure) &&
      route.moves.length === 0 &&
      route.noFit !== "along" &&
      this.branching
    ) {
      this.fallback = true;
      this.crossedAt.clear();
      const sameSide = this.planned(start, stroke, field, followed, goal);
      this.fallback = false;
      this.crossedAt.clear();
      if (sameSide && sameSide.moves.length > 0) route = sameSide;
    }
    if (route && !route.fitted && met !== null && met >= this.liftable) route = null;
    const last = this.lastRoute;
    if (route && last && sameRoute(route, last)) return last;
    this.lastRoute = route;
    return route;
  }

  private planned(
    start: SmartStart,
    drawn: StrokePath,
    field: DragField,
    followed: FollowedRun,
    aimed: StrokeGoal | null,
  ): SmartRoute | null {
    const first =
      this.liftedAt(field, followed.blocker, NO_REPLACED) ??
      (aimed === null && followed.blocker === NO_OBSTACLE
        ? this.aimedAt(drawn, field, start.owner)
        : null);
    if (first === null) return null;
    if (!this.strays(drawn)) {
      return this.refused(
        start.pose,
        followed.blocker,
        field.clearance.count,
        "along",
        NO_FIT_MISS,
      );
    }
    if (field !== this.solvedIn) {
      this.leads.clear();
      this.drawnLeads.clear();
      this.wholes.clear();
      this.fitsNear.clear();
      this.crossedAt.clear();
      this.solvedIn = field;
    }
    const { clearance, support } = field;
    const base = clearance.count;
    const left = start.fixed ? null : this.strokeLines("leave", first, drawn, 0, 0);
    const extended = left && this.leftThrough(left, drawn);
    const goal = extended && aimed?.pose === extended.end ? null : aimed;
    let stroke = drawn;
    try {
      let anchor = start.pose;
      let owner = start.owner;
      let fixed = start.fixed;
      let fromArc = 0;
      let runStart = start.pose;
      const moves: TrackMove[] = [];
      const replaces = new Set<number>();
      const replaced: number[] = [];
      const replacedAt: number[] = [];
      let segment = followed;
      let blocked: number | null = first;
      if (extended) {
        anchor = extended.end;
        runStart = extended.end;
        owner = field.pieceOwner(extended.placement);
        fixed = true;
        fromArc = extended.arc;
        stroke = start.strokeMovedBy(-extended.offCentre.x, -extended.offCentre.z);
        const site: StrokeSite = { clearance, support, startOwner: owner };
        segment = this.heldSegment.hold(this.router.follow(anchor, stroke, site, goal, fromArc));
        blocked = this.liftedBlocker(field, segment, base, replaces);
      }
      const leaving = fixed ? null : left;
      this.branching = leaving !== null;
      let kind: StepKind | null = leaving === null ? null : "leave";
      let branched = false;
      for (let parts = 0; blocked !== null && parts < MAX_SMART_PARTS; parts++) {
        const blockArc = segment.progressLdu[segment.moves.length] ?? fromArc;
        const crossing: LineMet = { placement: blocked, arc: blockArc, side: null };
        if (goal === null && kind !== "leave" && this.comesAtEnd(blocked, stroke, blockArc)) {
          if (moves.length === 0) return null;
          break;
        }
        const joining = goal === null ? this.endsOn(crossing, stroke, fromArc, replaces) : null;
        kind ??= joining === null ? "cross" : "merge";
        if (kind === "merge" && moves.length === 0) this.branching = true;
        const met = metBy(kind, crossing, leaving, joining);
        const signature = `${poseKey(runStart)}|${movesKey(moves)}`;
        const stepped = this.step(
          kind,
          { met, anchor, fixed, owner, segment, fromArc },
          { stroke, movedBy: start.strokeMovedBy, field, signature },
        );
        const { crossed } = stepped;
        if (!crossed) {
          const noFit =
            stepped.missed ?? this.noFitAt(kind, met.placement, branched ? leaving : null);
          const miss = stepped.missed ? NO_FIT_MISS : stepped.miss;
          if (moves.length === 0 && kind !== "leave" && goal === null) {
            const stopped = this.stoppedShort(
              runStart,
              segment,
              base,
              noFit,
              miss,
              stepped.missed ? null : stepped.ghost,
            );
            if (stopped) return stopped;
          }
          return this.refused(
            runStart,
            segment.blocker,
            base,
            noFit,
            miss,
            stepped.missed ? null : stepped.ghost,
          );
        }
        if (!fixed) runStart = crossed.start;
        if (crossed.movedBy) stroke = start.strokeMovedBy(crossed.movedBy.x, crossed.movedBy.z);
        if (kind === "leave") branched = true;
        moves.push(...crossed.lead);
        if (crossed.move) moves.push(crossed.move);
        for (const placement of crossed.fit.replaces) {
          replaces.add(placement);
          replaced.push(placement);
          replacedAt.push(moves.length - 1);
        }
        if (kind === "merge") {
          return {
            start: runStart,
            moves,
            blockedMove: null,
            blocker: NO_OBSTACLE,
            closure: "exact",
            withheld: null,
            replaces: replacementsOf(replaced, replacedAt),
            noFit: null,
            fitMiss: NO_FIT_MISS,
            goal: crossed.exit,
            fitted: true,
          };
        }
        anchor = crossed.exit;
        owner = crossed.owner;
        fixed = true;
        fromArc = crossed.exitArc;
        kind = null;
        const site: StrokeSite = { clearance, support, startOwner: owner };
        segment = this.heldSegment.hold(this.router.follow(anchor, stroke, site, goal, fromArc));
        blocked = this.liftedBlocker(field, segment, base, replaces);
      }
      const aim = this.aimOf(goal, stroke);
      if (goal === null && this.parts.dropsBranch(branched, aim, false)) {
        return this.refused(runStart, segment.blocker, base, "no-exact", NO_FIT_MISS);
      }
      const finished = this.finish(
        { start: runStart, moves, replaces: replacementsOf(replaced, replacedAt), anchor, owner },
        segment,
        stroke,
        field,
        goal,
        base,
      );
      if (this.parts.dropsBranch(branched, aim, finished.closure === "exact")) {
        return this.refused(runStart, segment.blocker, base, "no-exact", NO_FIT_MISS);
      }
      return finished;
    } finally {
      clearance.truncate(base);
    }
  }

  forgetStroke(): void {
    this.drawnLeads.clear();
    this.crossedAt.clear();
    this.strayCheckedLdu = 0;
    this.strayed = false;
  }

  private strays(stroke: StrokePath): boolean {
    if (!this.strayed) this.strayed = this.leftTrack(stroke);
    return this.strayed;
  }

  private leftTrack(stroke: StrokePath): boolean {
    for (let arc = this.strayCheckedLdu; arc < stroke.length; arc += STUD_LDU) {
      stroke.pointAt(arc, this.at);
      if (!this.parts.onLaidTrack(this.at[0] ?? 0, this.at[1] ?? 0)) return true;
      this.strayCheckedLdu = arc + STUD_LDU;
    }
    stroke.pointAt(stroke.length, this.at);
    return !this.parts.onLaidTrack(this.at[0] ?? 0, this.at[1] ?? 0);
  }

  private aimOf(goal: StrokeGoal | null, stroke: StrokePath): KernelBranchAim {
    if (goal !== null) return "openEnd";
    stroke.pointAt(stroke.length, this.at);
    return this.parts.onLaidTrack(this.at[0] ?? 0, this.at[1] ?? 0) ? "laidTrack" : "openGround";
  }

  private noFitAt(kind: StepKind, through: number, left: LineMet | null): NoFit {
    const fits =
      kind === "cross" ? this.parts.crossingsNear(through) : this.parts.turnoutsNear(through);
    if (fits.length === 0 && this.parts.curved(through)) return "curved";
    if (
      kind === "merge" &&
      left !== null &&
      this.parts.offCrossoverSpacing(left.placement, through)
    ) {
      return "spacing";
    }
    return "no-exact";
  }

  private stoppedShort(
    start: Pose16,
    segment: FollowedRun,
    base: number,
    noFit: NoFit,
    fitMiss: ReadonlyArray<Reason>,
    fitGhost: SmartFit | null,
  ): SmartRoute | null {
    if (segment.moves.length === 0 || segment.joined) return null;
    return {
      start,
      moves: segment.moves,
      blockedMove: segment.blocked,
      blocker: this.mapped(segment.blocker, base),
      closure: null,
      withheld: null,
      fitted: false,
      replaces: NO_REPLACEMENTS,
      noFit,
      fitMiss,
      fitGhost,
      goal: null,
    };
  }

  private refused(
    start: Pose16,
    blocker: number,
    base: number,
    noFit: NoFit | null,
    fitMiss: ReadonlyArray<Reason>,
    fitGhost: SmartFit | null = null,
  ): SmartRoute {
    return {
      start,
      moves: NO_MOVES,
      blockedMove: null,
      blocker: this.mapped(blocker, base),
      closure: "blocked",
      withheld: null,
      replaces: NO_REPLACEMENTS,
      noFit,
      fitMiss,
      fitGhost,
      goal: null,
      fitted: false,
    };
  }

  private liftedBlocker(
    field: DragField,
    segment: FollowedRun,
    base: number,
    replaced: ReadonlySet<number>,
  ): number | null {
    return segment.blocker >= 0 && segment.blocker < base
      ? this.liftedAt(field, segment.blocker, replaced)
      : null;
  }

  private strokeLines(
    kind: KernelStrokeLines["kind"],
    start: number,
    stroke: StrokePath,
    fromArc: number,
    blockedArc: number,
  ): LeftLine | null {
    const found = this.parts.strokeLines(
      start,
      { kind, fromArc, blockedArc, maxLengthLdu: this.outlines.maxLengthLdu },
      stroke,
      (placement) => this.reachable(placement),
    );
    return found === null
      ? null
      : { placement: found.piece, arc: found.arc, side: found.side, last: found.last };
  }

  private leftThrough({ last, arc }: LeftLine, stroke: StrokePath): LeftThrough | null {
    stroke.pointAt(arc, this.at);
    const x = this.at[0] ?? 0;
    const z = this.at[1] ?? 0;
    const end = this.parts.endAhead(last, x, z);
    if (!end) return null;
    const at = poseLdu(end);
    const outward = end.heading * HEADING_RADIANS;
    const sideways = (z - at.z) * Math.cos(outward) - (x - at.x) * Math.sin(outward);
    const offCentre = { x: -sideways * Math.sin(outward), z: sideways * Math.cos(outward) };
    return { end, placement: last, arc, offCentre };
  }

  private comesAtEnd(placement: number, stroke: StrokePath, blockArc: number): boolean {
    const reach = this.outlines.maxLengthLdu;
    if (stroke.length - blockArc > reach) return false;
    stroke.pointAt(stroke.length, this.at);
    const x = this.at[0] ?? 0;
    const z = this.at[1] ?? 0;
    const end = this.parts.endAhead(placement, x, z);
    if (!end) return false;
    const at = poseLdu(end);
    if (planeHypot(x - at.x, z - at.z) > reach) return false;
    stroke.pointAt(stroke.length - reach / 2, this.at);
    const backX = this.at[0] ?? 0;
    const backZ = this.at[1] ?? 0;
    return (
      headsOut(end, x - at.x, z - at.z) &&
      headsOut(end, backX - at.x, backZ - at.z) &&
      headsOut(end, backX - x, backZ - z)
    );
  }

  private endsOn(
    blocked: LineMet,
    stroke: StrokePath,
    fromArc: number,
    replaced: ReadonlySet<number>,
  ): LineMet | null {
    const met = this.strokeLines("join", blocked.placement, stroke, fromArc, blocked.arc);
    if (met === null || replaced.has(met.placement)) return null;
    return this.reachable(met.placement) ? met : null;
  }

  private finish(
    composed: Composed,
    segment: FollowedRun,
    stroke: StrokePath,
    field: DragField,
    goal: StrokeGoal | null,
    base: number,
  ): SmartRoute {
    const { start, moves, replaces, anchor, owner } = composed;
    const route = (
      laid: ReadonlyArray<TrackMove>,
      blockedMove: TrackMove | null,
      blocker: number,
      closure: ClosureState,
      withheld: JoinWithheld | null,
    ): SmartRoute => ({
      start,
      moves: laid,
      blockedMove,
      blocker: this.mapped(blocker, base),
      closure,
      withheld,
      replaces: laid.length === 0 ? NO_REPLACEMENTS : replaces,
      noFit: null,
      fitMiss: NO_FIT_MISS,
      goal: null,
      fitted: true,
    });
    if (!goal)
      return route([...moves, ...segment.moves], segment.blocked, segment.blocker, null, null);
    const { clearance, support } = field;
    const site: StrokeSite = { clearance, support, startOwner: owner };
    if (segment.joined) {
      const top = this.router.studlessScan(anchor, segment.moves, site, goal.owner).blocker;
      if (top === NO_OBSTACLE)
        return route([...moves, ...segment.moves], null, NO_OBSTACLE, "exact", null);
      return route([...moves, ...segment.moves.slice(0, -1)], null, top, "blocked", "unsupported");
    }
    const signature = `${poseKey(start)}|${movesKey(moves)}`;
    const join = this.router.join(anchor, stroke, segment, goal, site, (closureSite) =>
      this.closeWhole(anchor, goal.pose, closureSite, signature),
    );
    if (goal.closesRun && join.kind !== "exact") {
      return route([...moves, ...segment.moves], segment.blocked, segment.blocker, null, null);
    }
    switch (join.kind) {
      case "exact":
        return route([...moves, ...join.moves], null, NO_OBSTACLE, "exact", null);
      case "blocked":
        if (studlessTopOf(join.blocker) !== NO_OBSTACLE) {
          return route(
            [...moves, ...segment.moves],
            segment.blocked,
            join.blocker,
            "blocked",
            "unsupported",
          );
        }
        return route(NO_MOVES, null, join.blocker, "blocked", null);
      case "impossible":
        return {
          ...route(NO_MOVES, null, NO_OBSTACLE, join.kind, null),
          reachable: [...moves, ...segment.moves],
        };
      case "limit":
        return route(NO_MOVES, null, NO_OBSTACLE, join.kind, null);
      default: {
        const unhandled: never = join;
        throw new Error(`unhandled join ${String(unhandled)}`);
      }
    }
  }

  private closeWhole(
    from: Pose16,
    goal: Pose16,
    site: ClosureSite,
    signature: string,
  ): ClosureResult {
    const key = `${signature}|${poseKey(from)}>${poseKey(goal)}|${site.startOwner}|${site.goalOwner}`;
    const known = this.wholes.get(key);
    if (known) return known;
    return bounded(
      this.wholes,
      key,
      solveClosure(this.outlines.kit, from, goal, CLOSURE_BUDGET, site, this.closures()),
    );
  }

  private mapped(blocker: number, base: number): number {
    return blocker >= base ? RUN_CROSSING : blocker;
  }

  private liftedAt(
    field: DragField,
    blocker: number,
    replaced: ReadonlySet<number>,
  ): number | null {
    const placement = field.placementOf(blocker);
    if (placement === null || replaced.has(placement)) return null;
    return this.reachable(placement) ? placement : null;
  }

  private reachable(placement: number): boolean {
    return placement < this.liftable
      ? this.parts.atDragHeight(placement) && this.liftableCached(placement)
      : this.parts.beside(placement);
  }

  private aimedAt(stroke: StrokePath, field: DragField, startOwner: number): number | null {
    if (!this.strays(stroke)) return null;
    stroke.pointAt(stroke.length, this.at);
    const placement = this.parts.pieceAt(this.at[0] ?? 0, this.at[1] ?? 0);
    if (placement === null || field.pieceOwner(placement) === startOwner) return null;
    return this.levelAt(placement);
  }

  private levelAt(placement: number): number | null {
    if (placement >= this.liftable || !this.parts.atDragHeight(placement)) return null;
    return this.liftableCached(placement) ? placement : null;
  }

  private liftableCached(placement: number): boolean {
    const known = this.lifts.get(placement);
    if (known !== undefined) return known;
    const lifts = this.canLift(placement);
    this.lifts.set(placement, lifts);
    return lifts;
  }

  private step(kind: StepKind, from: StepFrom, within: StepIn): CrossedAt {
    const { stroke } = within;
    const { maxLengthLdu } = this.outlines;
    const blockArc = from.segment.progressLdu[from.segment.moves.length] ?? from.fromArc;
    const window =
      kind === "merge"
        ? {
            fromArc: Math.max(from.fromArc, blockArc - maxLengthLdu),
            toArc: Math.min(stroke.length, from.met.arc + maxLengthLdu),
          }
        : {
            fromArc: from.fromArc,
            toArc: Math.max(blockArc + 2 * maxLengthLdu, from.met.arc + maxLengthLdu),
          };
    const settled = stroke.fixedLength > window.toArc + maxLengthLdu;
    const key = `${kind}|${within.signature}|${from.met.placement}|${poseKey(from.anchor)}|${from.fixed}|${from.owner}|${movesKey(from.segment.moves)}|${window.toArc}`;
    const { clearance } = within.field;
    const known = settled ? this.crossedAt.get(key) : undefined;
    if (known) {
      this.readded(known.crossed, clearance);
      return known;
    }
    const stepped = this.stepFresh(kind, from, window, within);
    if (settled) bounded(this.crossedAt, key, stepped);
    return stepped;
  }

  private readded(crossed: Crossed | null, clearance: TrackClearance): void {
    if (!crossed) return;
    const id = clearance.add(crossed.fit.outline);
    if (id !== crossed.owner)
      throw new Error("a remembered smart part no longer fits the same clearance");
    this.addMoves(clearance, crossed.start, crossed.lead);
  }

  private standing(kind: StepKind, from: StepFrom, fit: SmartFit, within: StepIn): Crossed | null {
    const { stroke, field } = within;
    const { clearance } = field;
    const first = this.connectorPose(fit, fit.carries[0]);
    const second = this.connectorPose(fit, fit.carries[1]);
    const window: Window = { fromArc: from.fromArc, toArc: stroke.length };
    const firstArc = this.arcOf(stroke, first, window);
    const secondArc = this.arcOf(stroke, second, window);
    const swap = kind === "cross" && secondArc < firstArc;
    const entry = swap ? second : first;
    const exit = swap ? first : second;
    const entryArc = swap ? secondArc : firstArc;
    const exitArc = kind === "leave" ? 0 : swap ? firstArc : secondArc;
    const id = clearance.add(fit.outline);
    if (kind === "leave") {
      const outward = flipped(exit);
      const ahead = this.router.follow(
        outward,
        stroke,
        { clearance, support: field.support, startOwner: id },
        null,
        exitArc,
      );
      if (ahead.moves.length === 0) {
        clearance.truncate(id);
        return null;
      }
      return {
        fit,
        start: outward,
        lead: NO_MOVES,
        move: null,
        exit: outward,
        exitArc,
        owner: id,
        movedBy: null,
      };
    }
    const ends: CarriedEnds = {
      entry: fit.carries[0],
      exit: fit.carries[1],
      entryPose: entry,
      entryArc,
      exitArc,
    };
    const lead = this.leadOf(kind, from, fit, ends, id, within);
    if (!lead) {
      clearance.truncate(id);
      return null;
    }
    this.addMoves(clearance, lead.start, lead.moves);
    return {
      fit,
      start: lead.start,
      lead: lead.moves,
      move: null,
      exit: kind === "merge" ? entry : flipped(exit),
      exitArc,
      owner: id,
      movedBy: null,
    };
  }

  private stepFresh(kind: StepKind, from: StepFrom, window: Window, within: StepIn): CrossedAt {
    const { stroke: drawn, movedBy: strokeMovedBy, field, signature } = within;
    const { clearance } = field;
    const { tried, missed } = this.ranked(kind, from.met, drawn, window);
    for (const fit of tried) {
      if (fit.standing) {
        const crossed = this.standing(kind, from, fit, within);
        if (crossed) return { crossed, missed: null, miss: NO_FIT_MISS, ghost: null };
        continue;
      }
      if (![...fit.replaces].every((placement) => this.liftableCached(placement))) continue;
      const met = this.carriedEnds(
        kind,
        fit,
        drawn,
        this.fallback && kind !== "cross"
          ? { fromArc: window.fromArc, toArc: drawn.length }
          : window,
      );
      const movedBy = kind === "cross" && !from.fixed ? this.offStroke(drawn, fit, window) : null;
      const stroke = movedBy ? strokeMovedBy(movedBy.x, movedBy.z) : drawn;
      const chosen = movedBy ? this.carriedEnds(kind, fit, stroke, window) : met;
      const shift =
        kind === "cross" && !from.fixed ? this.shortCrossingApproach(fit, chosen, drawn) : null;
      if (shift === "out-of-reach") continue;
      const ends: CarriedEnds = shift
        ? { ...chosen, entryArc: stroke.length, exitArc: stroke.length }
        : chosen;
      const id = clearance.add(fit.outline);
      const lead = this.leadOf(kind, from, fit, ends, id, {
        stroke: shift ? strokeMovedBy(shift.x, shift.z) : stroke,
        field,
        signature,
      });
      const move = lead ? trackMove(fit.piece, ends.entry, ends.exit) : null;
      const laid = lead && move ? layMoves(lead.start, [...lead.moves, move]) : null;
      const placed = laid?.placed[laid.placed.length - 1];
      if (!lead || !move || !laid || !placed || !pose16Equals(placed.placement, fit.placement)) {
        clearance.truncate(id);
        continue;
      }
      this.addMoves(clearance, lead.start, lead.moves);
      return {
        crossed: {
          fit,
          start: lead.start,
          lead: lead.moves,
          move,
          exit: laid.end,
          exitArc: ends.exitArc,
          owner: id,
          movedBy,
        },
        missed: null,
        miss: NO_FIT_MISS,
        ghost: null,
      };
    }
    const measured = kind === "cross" && from.fixed ? this.fitMiss(from.anchor, tried) : null;
    return {
      crossed: null,
      missed,
      miss: measured?.reasons ?? NO_FIT_MISS,
      ghost: measured?.fit ?? null,
    };
  }

  private fitMiss(
    anchor: Pose16,
    fits: ReadonlyArray<SmartFit>,
  ): { readonly reasons: ReadonlyArray<Reason>; readonly fit: SmartFit | null } {
    let best: ReadonlyArray<Reason> = NO_FIT_MISS;
    let nearest: SmartFit | null = null;
    let bestNudge = Number.POSITIVE_INFINITY;
    for (const fit of fits) {
      for (const connector of fit.carries) {
        const missed = this.parts.fitMissed(anchor, this.connectorPose(fit, connector));
        if (missed === null) continue;
        const aside = Math.abs(missed.aside);
        const nudge = aside + missed.along;
        if (nudge >= bestNudge) continue;
        bestNudge = nudge;
        const subjects: Subject[] = [
          { kind: PART_SUBJECT, id: fit.piece.id, name: this.parts.partName(fit.catalogIndex) },
        ];
        const reasons: Reason[] = [];
        if (aside !== 0) {
          const code = missed.aside > 0 ? TRACK_REASON.fitRight : TRACK_REASON.fitLeft;
          reasons.push({ code, subjects, count: aside });
        }
        if (missed.along !== 0) {
          const code = missed.nearer ? TRACK_REASON.fitNearer : TRACK_REASON.fitFurther;
          reasons.push({ code, subjects, count: missed.along });
        }
        best = reasons;
        nearest = fit;
      }
    }
    return { reasons: best, fit: nearest };
  }

  private leadOf(
    kind: StepKind,
    from: StepFrom,
    fit: SmartFit,
    ends: CarriedEnds,
    id: number,
    { stroke, field, signature }: LeadIn,
  ): Lead | null {
    if (kind === "leave") return { start: flipped(ends.entryPose), moves: NO_MOVES };
    if (from.fixed) {
      return this.leadFrom(from, fit, ends, id, { stroke, field, signature });
    }
    return this.leadBack(ends, id, stroke, field);
  }

  private ranked(
    kind: StepKind,
    { placement: blocked, side }: LineMet,
    stroke: StrokePath,
    window: Window,
  ): Ranked {
    const crossing = kind === "cross";
    const along = this.fallback && !crossing;
    const nearKey = `${crossing ? "cross" : along ? "along" : "turnout"}:${blocked}`;
    let near = this.fitsNear.get(nearKey);
    if (!near) {
      near = crossing
        ? this.parts.crossingsNear(blocked)
        : along
          ? this.parts.turnoutsAlong(blocked)
          : this.parts.turnoutsNear(blocked);
      this.fitsNear.set(nearKey, near);
    }
    const scored = near.map((fit): ScoredFit => {
      this.project(stroke, fit.centreX, fit.centreZ, window);
      const tangent = this.projection[PROJECTED_TANGENT] ?? Number.NaN;
      const distance = this.projection[PROJECTED_DISTANCE] ?? Number.POSITIVE_INFINITY;
      const outward = this.headingOut(fit, fit.carries[1]);
      const error = headingError(kind, outward, tangent);
      const cost = distance + this.headingWeightLdu * error;
      const arc = this.projection[PROJECTED_ARC] ?? window.fromArc;
      return { fit, distance, cost, beside: crossing && this.goesOnBeside(fit, stroke, arc) };
    });
    if (crossing) {
      const clear = scored.filter(({ fit }) => isClear(fit));
      const run = clear.every(({ beside }) => beside) ? clear[0]?.fit : undefined;
      return run && !this.getsAcross(run, stroke, window)
        ? { tried: [], missed: "too-close" }
        : { tried: bestFits(clear), missed: null };
    }
    const toward = side === null ? [] : scored.filter(({ fit }) => this.leavesToward(fit, side));
    const tried =
      this.fallback && side !== null
        ? this.sameSideBranches(kind, stroke, side, scored)
        : bestFits(toward.filter(({ fit }) => isClear(fit)));
    if (side === null || tried.length > 0 || scored.length === 0) return { tried, missed: null };
    const best = toward.toSorted((a, b) => a.cost - b.cost)[0]?.fit;
    return { tried, missed: { hand: best ? handOf(best) : null, block: best?.block ?? null } };
  }

  private sameSideBranches(
    kind: StepKind,
    stroke: StrokePath,
    side: PlanPoint,
    scored: ReadonlyArray<ScoredFit>,
  ): ReadonlyArray<SmartFit> {
    stroke.pointAt(0, this.at);
    const [x0, z0] = [this.at[0] ?? 0, this.at[1] ?? 0];
    stroke.pointAt(stroke.length, this.at);
    const travel = { x: (this.at[0] ?? 0) - x0, z: (this.at[1] ?? 0) - z0 };
    const kept = this.parts.branchSide({
      side,
      travel,
      merges: kind === "merge",
      choices: scored.map(({ fit, cost }) => ({
        lineFrom: poseLdu(this.connectorPose(fit, fit.matched[0])),
        lineTo: poseLdu(this.connectorPose(fit, fit.matched[1])),
        free: poseLdu(this.connectorPose(fit, fit.carries[1])),
        entry: poseLdu(this.connectorPose(fit, fit.carries[0])),
        exit: poseLdu(this.connectorPose(fit, fit.carries[1])),
        cost,
        clear: isClear(fit),
      })),
    });
    return kept.flatMap((at) => scored[at]?.fit ?? []);
  }

  private leavesToward(fit: SmartFit, side: PlanPoint): boolean {
    const from = poseLdu(this.connectorPose(fit, fit.matched[0]));
    const to = poseLdu(this.connectorPose(fit, fit.matched[1]));
    const free = poseLdu(this.connectorPose(fit, fit.carries[1]));
    const stroke = Math.sign(lateral(from, to, side));
    return stroke !== 0 && stroke === Math.sign(lateral(from, to, free));
  }

  private carriedEnds(
    kind: StepKind,
    fit: SmartFit,
    stroke: StrokePath,
    window: Window,
  ): CarriedEnds {
    const [a, b] = fit.carries;
    const poseA = this.connectorPose(fit, a);
    const poseB = this.connectorPose(fit, b);
    const arcA = this.arcOf(stroke, poseA, window);
    const arcB = this.arcOf(stroke, poseB, window);
    const tangent = this.projection[PROJECTED_TANGENT] ?? Number.NaN;
    const forward =
      kind === "leave" ||
      (kind === "cross" && (arcA === arcB ? headsAlong(poseA, poseB, tangent) : arcA < arcB));
    return forward
      ? { entry: a, exit: b, entryPose: poseA, entryArc: arcA, exitArc: arcB }
      : { entry: b, exit: a, entryPose: poseB, entryArc: arcB, exitArc: arcA };
  }

  private shortCrossingApproach(
    fit: SmartFit,
    ends: CarriedEnds,
    stroke: StrokePath,
  ): PlanPoint | "out-of-reach" | null {
    const from = poseLdu(this.connectorPose(fit, fit.matched[0]));
    const to = poseLdu(this.connectorPose(fit, fit.matched[1]));
    const entry = poseLdu(ends.entryPose);
    const exit = poseLdu(this.connectorPose(fit, ends.exit));
    return this.parts.shortCrossingApproach(stroke, [
      from.x,
      from.z,
      to.x,
      to.z,
      entry.x,
      entry.z,
      exit.x,
      exit.z,
      ends.exitArc,
    ]);
  }

  private offStroke(stroke: StrokePath, fit: SmartFit, window: Window): PlanPoint | null {
    this.project(stroke, fit.centreX, fit.centreZ, window);
    const tangent = this.projection[PROJECTED_TANGENT] ?? Number.NaN;
    const outward = this.headingOut(fit, fit.carries[1]);
    if (headingError("cross", outward, tangent) > HEADING_RADIANS / 2) return null;
    stroke.pointAt(this.projection[PROJECTED_ARC] ?? window.fromArc, this.at);
    return { x: fit.centreX - (this.at[0] ?? 0), z: fit.centreZ - (this.at[1] ?? 0) };
  }

  private goesOnBeside(fit: SmartFit, stroke: StrokePath, fromArc: number): boolean {
    const span = this.outlines.maxLengthLdu / 2;
    const to = Math.min(stroke.length, fromArc + span);
    stroke.pointAt(to - span, this.at);
    const from = { x: this.at[0] ?? 0, z: this.at[1] ?? 0 };
    stroke.pointAt(to, this.at);
    const onto = { x: this.at[0] ?? 0, z: this.at[1] ?? 0 };
    if (from.x === onto.x && from.z === onto.z) return false;
    const lineFrom = poseLdu(this.connectorPose(fit, fit.matched[0]));
    const lineTo = poseLdu(this.connectorPose(fit, fit.matched[1]));
    const before = lateral(lineFrom, lineTo, from);
    const after = lateral(lineFrom, lineTo, onto);
    if (before * after > 0 && Math.abs(after) > Math.abs(before)) return true;
    const onward = Math.atan2(onto.z - from.z, onto.x - from.x);
    const across = headingError("cross", this.headingOut(fit, fit.carries[1]), onward);
    const along = headingError("cross", this.headingOut(fit, fit.matched[1]), onward);
    return across - along > HEADING_RADIANS / 2;
  }

  private getsAcross(fit: SmartFit, stroke: StrokePath, { fromArc, toArc }: Window): boolean {
    const from = poseLdu(this.connectorPose(fit, fit.matched[0]));
    const to = poseLdu(this.connectorPose(fit, fit.matched[1]));
    const end = Math.min(stroke.length, toArc);
    const samples = Math.ceil((end - fromArc) / STUD_LDU);
    let first = 0;
    for (let i = 0; i <= samples; i++) {
      stroke.pointAt(Math.min(end, fromArc + i * STUD_LDU), this.at);
      const side = Math.sign(lateral(from, to, { x: this.at[0] ?? 0, z: this.at[1] ?? 0 }));
      if (first === 0) first = side;
      else if (side === -first) return true;
    }
    return false;
  }

  private headingOut(fit: SmartFit, connector: number): number {
    return (fit.placement.heading + headingOf(fit.piece, connector)) * HEADING_RADIANS;
  }

  private connectorPose(fit: SmartFit, connector: number): Pose16 {
    const local = fit.piece.connectors[connector];
    if (!local) throw new RangeError(`${fit.piece.id} has no connector ${connector}`);
    return composePose16(fit.placement, local);
  }

  private arcOf(stroke: StrokePath, pose: Pose16, window: Window): number {
    const at = poseLdu(pose);
    this.project(stroke, at.x, at.z, window);
    return this.projection[PROJECTED_ARC] ?? window.fromArc;
  }

  private project(stroke: StrokePath, x: number, z: number, window: Window): void {
    const query = this.query;
    query[QUERY_X] = x;
    query[QUERY_Z] = z;
    query[QUERY_FROM_ARC] = window.fromArc;
    query[QUERY_TO_ARC] = window.toArc;
    query[QUERY_TANGENT_HALF_SPAN] = this.outlines.maxLengthLdu / 2;
    this.router.bindStroke(stroke);
    stroke.project(query, this.projection);
  }

  private leadFrom(
    { anchor, owner, segment, fromArc }: StepFrom,
    fit: SmartFit,
    ends: CarriedEnds,
    goalOwner: number,
    { stroke, field, signature }: LeadIn,
  ): Lead | null {
    const { outlines } = this;
    const { clearance, support } = field;
    const mark = clearance.count;
    const poses: Pose16[] = [anchor];
    try {
      let pose = anchor;
      let clear = segment.moves.length;
      for (let i = 0; i < segment.moves.length; i++) {
        const move = segment.moves[i];
        if (!move) continue;
        const frame = outlines.frameFor(move);
        const entry = poseLdu(pose);
        if (
          clear === segment.moves.length &&
          outlinesOverlap(
            outlines.outline(frame, pose.heading),
            entry.x,
            entry.z,
            fit.outline,
            0,
            0,
          )
        ) {
          clear = i;
        }
        outlines.addTo(clearance, frame, pose.heading, entry.x, entry.z);
        pose = advance(pose, move);
        poses.push(pose);
      }
      const prefix = movesKey(segment.moves);
      const lowest = Math.max(0, clear - JOIN_BACKOFF_PIECES);
      for (let k = clear; k >= lowest; k--) {
        clearance.truncate(mark + k);
        const from = poses[k];
        if (!from) continue;
        const remaining = Math.max(0, ends.entryArc - (segment.progressLdu[k] ?? 0));
        const maxPieces = Math.ceil(remaining / outlines.minLengthLdu) + JOIN_SLACK_PIECES;
        const startOwner = k === 0 ? owner : mark + k - 1;
        const key = `${signature}|${poseKey(anchor)}|${prefix}#${k}>${poseKey(ends.entryPose)}#${maxPieces}`;
        let run = this.leads.get(key);
        if (run === undefined) {
          run = bounded(
            this.leads,
            key,
            shortClearClosure(
              from,
              ends.entryPose,
              { clearance, support, outlines, startOwner, goalOwner },
              maxPieces,
              this.closures(),
            ),
          );
        }
        if (run)
          return {
            start: anchor,
            moves: [...segment.moves.slice(0, k), ...runMoves(outlines.kit, run)],
          };
      }
      clearance.truncate(mark);
      const drawnKey = `${signature}|${poseKey(anchor)}>${poseKey(ends.entryPose)}|${prefix}|${ends.entryArc}`;
      let drawn = this.drawnLeads.get(drawnKey);
      if (drawn === undefined) {
        const upTo = stroke.reversedUntil(ends.entryArc).reversedUntil(ends.entryArc);
        const goal: StrokeGoal = { pose: ends.entryPose, owner: goalOwner, closesRun: false };
        const site: StrokeSite = { clearance, support, startOwner: owner };
        drawn = bounded(
          this.drawnLeads,
          drawnKey,
          this.router.drawnJoin(anchor, upTo, site, goal, fromArc),
        );
      }
      const window: Window = { fromArc, toArc: ends.entryArc };
      const strays = this.furthest(anchor, segment.moves, stroke, window);
      const allowed = Math.max(outlines.maxLengthLdu, strays);
      if (drawn && this.furthest(anchor, drawn, stroke, window) <= allowed) {
        return { start: anchor, moves: drawn };
      }
      if (strays <= outlines.maxLengthLdu) return null;
      const arcLeftLdu = Math.max(0, ends.entryArc - (segment.progressLdu[0] ?? 0));
      const key = `${signature}|${poseKey(anchor)}>${poseKey(ends.entryPose)}|whole#${arcLeftLdu}`;
      let whole = this.leads.get(key);
      if (whole === undefined) {
        whole = bounded(
          this.leads,
          key,
          leadClosure(
            this.closures(),
            anchor,
            ends.entryPose,
            { clearance, support, outlines, startOwner: owner, goalOwner },
            arcLeftLdu,
          ),
        );
      }
      const moves = whole && runMoves(outlines.kit, whole);
      return moves && this.furthest(anchor, moves, stroke, window) <= strays
        ? { start: anchor, moves }
        : null;
    } finally {
      clearance.truncate(mark);
    }
  }

  private furthest(
    anchor: Pose16,
    moves: ReadonlyArray<TrackMove>,
    stroke: StrokePath,
    window: Window,
  ): number {
    let pose = anchor;
    let furthest = 0;
    for (const move of moves) {
      pose = advance(pose, move);
      const at = poseLdu(pose);
      this.project(stroke, at.x, at.z, window);
      stroke.pointAt(this.projection[PROJECTED_ARC] ?? window.fromArc, this.at);
      const away = planeHypot(at.x - (this.at[0] ?? 0), at.z - (this.at[1] ?? 0));
      furthest = Math.max(furthest, away);
    }
    return furthest;
  }

  private leadBack(
    ends: CarriedEnds,
    owner: number,
    stroke: StrokePath,
    { clearance, support }: DragField,
  ): Lead | null {
    const site: StrokeSite = { clearance, support, startOwner: owner };
    return runBack(this.router, ends.entryPose, stroke.reversedUntil(ends.entryArc), site);
  }

  private addMoves(
    clearance: TrackClearance,
    start: Pose16,
    moves: ReadonlyArray<TrackMove>,
  ): void {
    let pose = start;
    for (const move of moves) {
      const entry = poseLdu(pose);
      this.outlines.addTo(clearance, this.outlines.frameFor(move), pose.heading, entry.x, entry.z);
      pose = advance(pose, move);
    }
  }
}
