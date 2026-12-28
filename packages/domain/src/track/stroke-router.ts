import {
  HALF_TURN_16,
  ZETA16_COEFFICIENT_COUNT,
  addZeta16,
  normalizeHeading16,
  pose16,
  subtractZeta16,
  writeZeta16Numbers,
  zeta16,
  type Pose16,
} from "@brr/math";
import {
  TRACK_DRAG_CLEARS,
  TRACK_DRAG_FOLLOW,
  TRACK_DRAG_GOAL,
  TRACK_DRAG_JOIN,
  TRACK_DRAG_STUDLESS,
  TRACK_DRAG_SUPPORT,
  askedFrame,
  stageTrackCoefficients,
  type TrackDrag,
} from "../kernel-track-drag.ts";
import { shortClearClosure, type ClosureSite, type SupportSite } from "./clear-closure.ts";
import type { ClosureEngine, ClosureResult } from "./closure.ts";
import { BASIS_X, BASIS_Z, coefficientNumbers, type KitOutlines } from "./kit-outlines.ts";
import type { StrokePath } from "./stroke-path.ts";
import { NO_OBSTACLE, ObstacleSkips, poseLdu, type TrackClearance } from "./track-clearance.ts";
import { advance, type TrackMove } from "./track-pose.ts";
import { runMoves } from "./track-solver.ts";

export interface StrokeSite {
  readonly clearance: TrackClearance;
  readonly support: SupportSite;
  readonly startOwner: number;
}

export interface StrokeGoal {
  readonly pose: Pose16;
  readonly owner: number;
  readonly closesRun?: boolean;
}

function goalOwnerIn(goal: StrokeGoal, runMark: number): number {
  return goal.closesRun ? runMark : goal.owner;
}

export interface StudlessScan {
  readonly supportedPieces: number;
  readonly blocker: number;
}

export interface FollowedRun {
  readonly moves: ReadonlyArray<TrackMove>;
  readonly progressLdu: Float64Array;
  readonly blocked: TrackMove | null;
  readonly blocker: number;
  readonly joined: boolean;
}

export type StrokeJoin =
  | { readonly kind: "exact"; readonly moves: ReadonlyArray<TrackMove> }
  | { readonly kind: "impossible" }
  | { readonly kind: "blocked"; readonly blocker: number }
  | { readonly kind: "limit" }
  | { readonly kind: "searching" };

export type WholeClosure = (site: ClosureSite) => ClosureResult | null;

export type SettledWholeClosure = (site: ClosureSite) => ClosureResult;

export type SettledStrokeJoin = Exclude<StrokeJoin, { readonly kind: "searching" }>;

const JOIN_SLACK_PIECES = 2;
const JOIN_BACKOFF_PIECES = 4;
const NO_MOVES: ReadonlyArray<TrackMove> = [];
const entryDigits = new Float64Array(ZETA16_COEFFICIENT_COUNT);

export class StrokeRouter {
  readonly startReachLdu: number;
  private entryBuffer = new Float64Array(0);
  private readonly keptMoves = [NO_MOVES, NO_MOVES];
  private readonly joinLimits = new Int32Array(JOIN_BACKOFF_PIECES + 1);
  private lastJoin: StrokeJoin | null = null;
  private lastJoinStart: Pose16 | null = null;
  private lastJoinStroke: StrokePath | null = null;
  private lastJoinPoints = 0;
  private lastJoinLength = 0;
  private lastJoinMoves: ReadonlyArray<TrackMove> | null = null;
  private lastJoinGoal: StrokeGoal | null = null;
  private lastJoinSite: StrokeSite | null = null;
  private lastScan: StudlessScan | null = null;
  private lastScanStart: Pose16 | null = null;
  private lastScanMoves: ReadonlyArray<TrackMove> | null = null;
  private lastScanSite: StrokeSite | null = null;
  private lastScanGoalOwner = NO_OBSTACLE;
  private lastScanClosesRun = false;
  private readonly retrySkips = new ObstacleSkips();

  constructor(
    readonly outlines: KitOutlines,
    private readonly closures: ClosureEngine,
  ) {
    this.startReachLdu = outlines.maxLengthLdu / 2;
  }

  kitHandle(engine: TrackDrag): number {
    const { outlines } = this;
    this.entryBuffer = engine.kitEntries(outlines, this.kitEntries);
    return engine.kit(outlines, this.kitOf);
  }
  private readonly kitOf = () => ({ ...this.outlines, basisX: BASIS_X, basisZ: BASIS_Z });
  private readonly kitEntries = () =>
    this.outlines.frames.flatMap((frame) => {
      const entry = frame.move.piece.connectors[frame.move.from];
      if (!entry || !writeZeta16Numbers(entry.position, entryDigits, 0))
        throw new RangeError(`${frame.move.piece.id} has no connector ${frame.move.from}`);
      return [...entryDigits, entry.heading];
    });
  private engine: TrackDrag | null = null;

  bindStroke(stroke: StrokePath): void {
    if (this.engine === null) throw new Error("the layout engine didn't load");
    stroke.bind(this.engine);
  }

  private bindSite(site: StrokeSite, stroke: StrokePath | null = null): TrackDrag {
    this.closures().prepare(site.clearance, site.support.studlessTops, 0);
    this.engine = site.clearance.mirror.boundStroke(stroke);
    return this.engine;
  }

  follow(
    start: Pose16,
    stroke: StrokePath,
    site: StrokeSite,
    goal: StrokeGoal | null = null,
    fromArcLdu = 0,
    op = TRACK_DRAG_FOLLOW,
  ): FollowedRun {
    const engine = this.bindSite(site, stroke);
    const kit = this.kitHandle(engine);
    const clearance = site.clearance.engineHandle();
    const tops = site.support.studlessTops.engineHandle();
    const frames = this.outlines.frames;
    const fixed = 2 * ZETA16_COEFFICIENT_COUNT + 3 + this.entryBuffer.length;
    const floats = engine.floatSpace(fixed + 3 * stroke.points);
    floats.set(engine.poseNumbers(start.position), 0);
    stageTrackCoefficients(
      floats,
      ZETA16_COEFFICIENT_COUNT,
      goal
        ? coefficientNumbers(subtractZeta16(goal.pose.position, start.position))
        : NO_COEFFICIENTS,
    );
    engine.stageArc(2 * ZETA16_COEFFICIENT_COUNT, fromArcLdu, site.support.offset);
    floats.set(this.entryBuffer, 2 * ZETA16_COEFFICIENT_COUNT + 3);
    stroke.copyInto(floats, fixed);
    const words = engine.wordSpace(3);
    words[0] = (goal ? TRACK_DRAG_GOAL : 0) | (site.support.clears ? TRACK_DRAG_CLEARS : 0);
    words[1] = frames.length;
    words[2] = stroke.points;
    const handle = engine.call(
      op,
      kit,
      clearance,
      tops,
      start.heading,
      goal ? normalizeHeading16(goal.pose.heading + HALF_TURN_16) : 0,
      site.startOwner,
      goal ? goalOwnerIn(goal, site.clearance.count) : NO_OBSTACLE,
      3,
      fixed + 3 * stroke.points,
    );
    const status = this.settled(engine, handle, start, site.support);
    const out = engine.out();
    const done = engine.followed(status, out);
    const run = engine.followedRun<TrackMove>();
    run.moves = this.chosenMoves(out, done.count, op);
    run.progressLdu = done.progressLdu;
    run.blocked = frames[done.blocked]?.move ?? null;
    run.blocker = done.blocker;
    run.joined = done.joined;
    return run;
  }

  private settled(engine: TrackDrag, handle: number, start: Pose16, support: SupportSite): number {
    const { frames } = this.outlines;
    try {
      for (;;) {
        const status = engine.stepPastClears(handle, frames, support.clears, this.retrySkips);
        if (status !== TRACK_DRAG_SUPPORT) return status;
        const out = engine.out();
        const offset = zeta16(engine.supportOffset(out));
        const pose = pose16(addZeta16(start.position, offset), out[1] ?? 0);
        engine.kernel.closureAnswer(
          handle,
          support.supported(askedFrame(frames, out[0] ?? 0), pose),
        );
      }
    } finally {
      engine.drop(handle);
    }
  }

  drawnJoin(
    start: Pose16,
    stroke: StrokePath,
    site: StrokeSite,
    goal: StrokeGoal,
    fromArcLdu = 0,
  ): ReadonlyArray<TrackMove> | null {
    const run = this.follow(start, stroke, site, goal, fromArcLdu, TRACK_DRAG_JOIN);
    return run.joined ? run.moves : null;
  }

  private chosenMoves(out: Int32Array, count: number, op: number): ReadonlyArray<TrackMove> {
    const { frames } = this.outlines;
    for (let kept = 0; kept < this.keptMoves.length; kept++) {
      const last = this.keptMoves[kept] ?? NO_MOVES;
      let same = last.length === count;
      for (let i = 0; same && i < count; i++) same = last[i] === frames[out[4 + i] ?? 0]?.move;
      if (same) return last;
    }
    const moves: TrackMove[] = [];
    for (let i = 0; i < count; i++) {
      const frame = frames[out[4 + i] ?? 0];
      if (frame) moves.push(frame.move);
    }
    if (op === TRACK_DRAG_FOLLOW) this.keptMoves.copyWithin(1, 0)[0] = moves;
    return moves;
  }

  join(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal,
    site: StrokeSite,
    closeWhole: SettledWholeClosure,
  ): SettledStrokeJoin;
  join(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal,
    site: StrokeSite,
    closeWhole: WholeClosure,
  ): StrokeJoin;
  join(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal,
    site: StrokeSite,
    closeWhole: WholeClosure,
  ): StrokeJoin {
    if (followed.joined) return { kind: "exact", moves: followed.moves };
    const { supportedPieces } = this.studlessScan(start, followed.moves, site, NO_OBSTACLE);
    const backoffFrom = Math.min(followed.moves.length, supportedPieces);
    const last = this.lastJoin;
    if (
      last !== null &&
      start === this.lastJoinStart &&
      stroke === this.lastJoinStroke &&
      stroke.points === this.lastJoinPoints &&
      stroke.length === this.lastJoinLength &&
      followed.moves === this.lastJoinMoves &&
      goal === this.lastJoinGoal &&
      site === this.lastJoinSite
    ) {
      return last;
    }
    this.backoffLimits(stroke, followed, backoffFrom);
    const joined = this.searchJoin(start, stroke, followed, goal, site, closeWhole, backoffFrom);
    if (joined.kind === "searching") {
      this.lastJoin = null;
      return joined;
    }
    this.lastJoin = joined;
    this.lastJoinStart = start;
    this.lastJoinStroke = stroke;
    this.lastJoinPoints = stroke.points;
    this.lastJoinLength = stroke.length;
    this.lastJoinMoves = followed.moves;
    this.lastJoinGoal = goal;
    this.lastJoinSite = site;
    return joined;
  }

  private backoffLimits(stroke: StrokePath, followed: FollowedRun, backoffFrom: number): void {
    const backoffTo = Math.max(1, backoffFrom - JOIN_BACKOFF_PIECES);
    let count = 0;
    for (let k = backoffFrom; k >= backoffTo; k--) {
      const remaining = Math.max(0, stroke.length - (followed.progressLdu[k] ?? 0));
      this.joinLimits[count++] =
        Math.ceil(remaining / this.outlines.minLengthLdu) + JOIN_SLACK_PIECES;
    }
  }

  private stageRun(engine: TrackDrag, start: Pose16, moves: ReadonlyArray<TrackMove>): number {
    const words = engine.wordSpace(1 + moves.length);
    words[0] = moves.length;
    for (let i = 0; i < moves.length; i++) {
      const move = moves[i];
      if (!move) throw new RangeError(`move ${i} is missing`);
      words[1 + i] = this.outlines.frames.indexOf(this.outlines.frameFor(move));
    }
    const floats = engine.floatSpace(ZETA16_COEFFICIENT_COUNT);
    stageTrackCoefficients(floats, 0, start.position);
    return 1 + moves.length;
  }

  private searchJoin(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal,
    site: StrokeSite,
    closeWhole: WholeClosure,
    backoffFrom: number,
  ): StrokeJoin {
    const { outlines } = this;
    const { kit } = outlines;
    const { clearance, support } = site;
    const mark = clearance.count;
    const backoffTo = Math.max(1, backoffFrom - JOIN_BACKOFF_PIECES);
    const poses: Pose16[] = [start];
    try {
      let pose = start;
      for (const move of followed.moves) {
        const entry = poseLdu(pose);
        outlines.addTo(clearance, outlines.frameFor(move), pose.heading, entry.x, entry.z);
        pose = advance(pose, move);
        poses.push(pose);
      }
      for (let k = backoffFrom; k >= backoffTo; k--) {
        clearance.truncate(mark + k);
        const from = poses[k];
        if (!from) continue;
        const run = shortClearClosure(
          from,
          goal.pose,
          { ...site, outlines, startOwner: mark + k - 1, goalOwner: goalOwnerIn(goal, mark) },
          this.joinLimits[backoffFrom - k] ?? 0,
          this.closures(),
        );
        if (run)
          return { kind: "exact", moves: [...followed.moves.slice(0, k), ...runMoves(kit, run)] };
      }
      clearance.truncate(mark);
      const drawn = this.drawnJoin(start, stroke, site, goal, followed.progressLdu[0]);
      if (drawn) return { kind: "exact", moves: drawn };
      if (goal.closesRun) return { kind: "impossible" };
      const whole = closeWhole({
        clearance,
        support,
        outlines,
        startOwner: site.startOwner,
        goalOwner: goal.owner,
      });
      if (whole === null) return SEARCHING;
      switch (whole.kind) {
        case "exact":
          return { kind: "exact", moves: runMoves(kit, whole.run) };
        case "impossible":
        case "blocked":
        case "limit":
          return whole;
        default: {
          const unhandled: never = whole;
          throw new Error(`unhandled closure ${String(unhandled)}`);
        }
      }
    } finally {
      clearance.truncate(mark);
    }
  }

  studlessScan(
    start: Pose16,
    moves: ReadonlyArray<TrackMove>,
    site: StrokeSite,
    goalOwner: number,
    closesRun = false,
  ): StudlessScan {
    const last = this.lastScan;
    if (
      last !== null &&
      start === this.lastScanStart &&
      moves === this.lastScanMoves &&
      site === this.lastScanSite &&
      goalOwner === this.lastScanGoalOwner &&
      closesRun === this.lastScanClosesRun
    ) {
      return last;
    }
    const scan = this.scanStudless(start, moves, site, goalOwner, closesRun);
    this.lastScan = scan;
    this.lastScanStart = start;
    this.lastScanMoves = moves;
    this.lastScanSite = site;
    this.lastScanGoalOwner = goalOwner;
    this.lastScanClosesRun = closesRun;
    return scan;
  }

  private scanStudless(
    start: Pose16,
    moves: ReadonlyArray<TrackMove>,
    site: StrokeSite,
    goalOwner: number,
    closesRun: boolean,
  ): StudlessScan {
    const engine = this.bindSite(site);
    const kit = this.kitHandle(engine);
    const clearance = site.clearance.engineHandle();
    const tops = site.support.studlessTops.engineHandle();
    const mark = site.clearance.count;
    const wordCount = this.stageRun(engine, start, moves);
    const handle = engine.call(
      TRACK_DRAG_STUDLESS,
      kit,
      clearance,
      tops,
      start.heading,
      0,
      site.startOwner,
      closesRun ? mark : goalOwner,
      wordCount,
      ZETA16_COEFFICIENT_COUNT,
    );
    return engine.scanned(this.settled(engine, handle, start, site.support), engine.out());
  }
}

const SEARCHING: StrokeJoin = { kind: "searching" };
const NO_COEFFICIENTS = new Float64Array(ZETA16_COEFFICIENT_COUNT);
