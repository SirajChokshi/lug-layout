import type { PieceKind } from "@brr/schema/bundle";
import {
  NO_OBSTACLE,
  RUN_CROSSING,
  StrokePath,
  TrackClearance,
  studlessTopOf,
  type ClosureResult,
  type ObstacleSkips,
  type ClosureSite,
  type FollowedRun,
  type MoveFrame,
  type SupportSite,
  type StrokeGoal,
  type StrokeRouter,
  type StrokeSite,
  type TrackMove,
  type TrackFrame,
} from "@brr/domain";
import {
  HALF_TURN_16,
  QUARTER_TURN_16,
  STUD_LDU,
  ZETA16_ORDER,
  normalizeHeading16,
  pose16,
  pose16Equals,
  zeta16,
  type Pose16,
  planeHypot,
  planeHypotInto,
} from "@brr/math";
import {
  HeldRun,
  NO_FIT_MISS,
  NO_REPLACEMENTS,
  poseGapLdu,
  runBack,
  type Lead,
  type NoFit,
  type Replacements,
  type SideMiss,
  type SmartFit,
  type SmartRoute,
  type SmartRun,
} from "./smart-run.ts";
import {
  MOVE_BY_X,
  MOVE_BY_Z,
  MOVE_LDU,
  MOVE_TO_X,
  MOVE_TO_Z,
  POINTER_MOVE_FLOATS,
  PulledBack,
  STROKE_POINT_FLOATS,
  headsAlong,
} from "./pulled-back.ts";
import { OBSTACLE_RECT_FLOATS, type TrackObstacles } from "./track-obstacles.ts";
import { trackPieceSubject } from "../outcomes/reason-subjects.ts";
import type { Reason } from "@brr/schema/outcome";
import { TRACK_REASON, type TrackBlock } from "./track-reasons.ts";
import { reasonText } from "../outcomes/reason-text.ts";

export type LiftRefusalOf = (placement: number) => TrackBlock | null;

export type ClosureState = "exact" | TrackRefusal | null;
export type TrackRefusal = "impossible" | "blocked" | "limit" | "pending" | "too-steep";
export type DragRefusal = Exclude<TrackRefusal, "pending">;
export type JoinWithheld = "unsupported" | "pending";

const CROSSES_RUN: TrackBlock = { code: TRACK_REASON.crossesRun, subjects: [] };
const NO_NAME = (): string | null => null;
const NO_ADOPTION = (): void => undefined;

export type SmartSkip =
  | { readonly kind: "off" }
  | { readonly kind: "model"; readonly label: string };

export const SMART_OFF: SmartSkip = { kind: "off" };

export type SmartSkipOf = (field: DragField, blocker: number) => SmartSkip | null;

export interface PieceCount {
  readonly kind: PieceKind;
  readonly count: number;
}

export interface NamedPieceCount extends PieceCount {
  readonly part: string;
}

export interface RailMismatch {
  readonly piece: string;
  readonly part: string;
  readonly run: string;
  readonly pieceRailsLdu: string | null;
  readonly runRailsLdu: string | null;
  readonly mixedSystems: boolean;
}

export const NO_RAIL_MISMATCHES: ReadonlyArray<RailMismatch> = [];

export interface SmartPieces {
  readonly inserted: ReadonlyArray<NamedPieceCount>;
  readonly leads: ReadonlyArray<PieceCount>;
  readonly lifted: ReadonlyArray<PieceCount>;
  readonly mismatched: ReadonlyArray<RailMismatch>;
}

const NO_PART_FITS = "no part fits there exactly";
const STRAIGHT_TRACK_ONLY = "switches and crossings fit only on straight track";
const NOT_CROSSOVER_SPACING = "the lines aren't a crossover's spacing apart";
const ALONG_TRACK = "the stroke follows the track laid there";
const TOO_CLOSE = "the stroke runs too close to the track laid there";

function sideMissText({ hand, block }: SideMiss): string {
  if (hand === null) return "no switch toward the stroke fits here";
  const wanted = `a ${hand} switch toward the stroke`;
  return block === null ? `${wanted} doesn't fit here` : `${wanted} ${reasonText(block)}`;
}

export function noFitText(noFit: NoFit): string {
  if (typeof noFit !== "string") return sideMissText(noFit);
  switch (noFit) {
    case "no-exact":
      return NO_PART_FITS;
    case "curved":
      return STRAIGHT_TRACK_ONLY;
    case "spacing":
      return NOT_CROSSOVER_SPACING;
    case "along":
      return ALONG_TRACK;
    case "too-close":
      return TOO_CLOSE;
    default: {
      const unhandled: never = noFit;
      throw new Error(`unhandled no-fit reason ${String(unhandled)}`);
    }
  }
}

export interface TrackDragView {
  readonly pieces: number;
  readonly straights: number;
  readonly curves: number;
  readonly smart: SmartPieces | null;
  readonly mixedJoins: ReadonlyArray<RailMismatch>;
  readonly missStuds: number;
  readonly closure: ClosureState;
  readonly blocked: TrackBlock | null;
  readonly withheld: JoinWithheld | null;
  readonly fromOpenEnd: boolean;
  readonly smartSkip: SmartSkip | null;
  readonly solveMs: number;
  readonly replaces: number;
  readonly noFit: NoFit | null;
  readonly fitMiss: ReadonlyArray<Reason>;
}

const SOLVE_MS = 0;
const MISS_STUDS = 1;
const READOUT_SLOTS = 2;
type DragShape = Omit<TrackDragView, "missStuds" | "solveMs">;

const READOUTS = new WeakMap<TrackDragView, Float64Array>();

interface WritableReadout {
  solveMs: number;
  missStuds: number;
}

function liveView(shape: DragShape, readout: Float64Array): TrackDragView {
  const view: DragShape & WritableReadout = { ...shape, solveMs: 0, missStuds: 0 };
  Object.defineProperties(view, {
    solveMs: { enumerable: true, get: () => readout[SOLVE_MS] ?? 0 },
    missStuds: { enumerable: true, get: () => readout[MISS_STUDS] ?? 0 },
  });
  READOUTS.set(view, readout);
  return view;
}

export function derivedDragView(view: TrackDragView, change: Partial<DragShape>): TrackDragView {
  const readout = READOUTS.get(view);
  const shape = { ...view, ...change };
  return readout ? liveView(shape, readout) : shape;
}

export interface DragTargetView {
  readonly end: number;
  readonly joins: boolean;
}

export interface EnteredEnd {
  readonly end: number;
  readonly arcLdu: number;
}

export interface DragEnds {
  near(xLdu: number, zLdu: number, except: number | null, joined: number | null): number | null;
  entered(stroke: StrokePath, except: number | null): EnteredEnd | null;
  retraced(stroke: StrokePath, start: Pose16, reachLdu: number): boolean;
  level(end: number): boolean;
  onTrack(xLdu: number, zLdu: number): boolean;
  catches(end: Pose16, xLdu: number, zLdu: number, joined: boolean): boolean;
  pose(end: number): Pose16;
  placement(end: number): number | undefined;
}

interface RunEndStuds {
  readonly endXStuds: number;
  readonly endZStuds: number;
}

export type RunEndOf = (start: Pose16, moves: ReadonlyArray<TrackMove>) => RunEndStuds;

export type WholeClosureOf = (
  start: Pose16,
  goal: Pose16,
  field: DragField,
  startOwner: number,
  goalOwner: number,
) => ClosureResult | null;

export interface DragPress {
  readonly hitX: number;
  readonly hitZ: number;
  readonly latticeX: number;
  readonly latticeZ: number;
}

export interface DragRoute {
  readonly start: Pose16 | null;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly blockedMove: TrackMove | null;
  readonly closure: ClosureState;
  readonly goal: Pose16 | null;
  readonly goalEnd: number | null;
  readonly smartSkip: SmartSkip | null;
  readonly blocked: TrackBlock | null;
  readonly withheld: JoinWithheld | null;
  readonly replaces: Replacements;
  readonly noFit: NoFit | null;
  readonly fitMiss: ReadonlyArray<Reason>;
  readonly fitGhost: SmartFit | null;
  readonly frame: TrackFrame;
  readonly reachable: ReadonlyArray<TrackMove>;
}

const QUARTER_TURN_RADIANS = Math.PI / 2;
const MIN_START_DRAG_LDU = STUD_LDU;
const STROKE_SPACING_LDU = STUD_LDU / 2;
const FRAME_ROUNDING_MARGIN_LDU = 1e-6;
const ROUNDING_BAND_INNER_SQ = (STROKE_SPACING_LDU - FRAME_ROUNDING_MARGIN_LDU) ** 2;
const ROUNDING_BAND_OUTER_SQ = (STROKE_SPACING_LDU + FRAME_ROUNDING_MARGIN_LDU) ** 2;
const NO_RUN_FRAME: TrackFrame = { id: 0, xLdu: 0, zLdu: 0 };
const NO_MOVES: ReadonlyArray<TrackMove> = [];
const NOTHING_FOLLOWED: FollowedRun = {
  moves: NO_MOVES,
  progressLdu: new Float64Array(0),
  blocked: null,
  blocker: NO_OBSTACLE,
  joined: false,
};
const LOOP_BACK_PIECES = 4;

interface MovedStroke {
  readonly xLdu: number;
  readonly zLdu: number;
  readonly stroke: StrokePath;
  points: number;
  lastX: number;
  lastZ: number;
}

export type SupportedPiece = (
  frame: MoveFrame,
  pose: Pose16,
  studlessTops: TrackClearance,
  runFrame?: TrackFrame,
) => boolean;

const CROSSES_UNNAMED_PIECE: TrackBlock = { code: TRACK_REASON.crossesPiece, subjects: [] };

export class DragField {
  readonly clearance = new TrackClearance();
  readonly flatTops = new TrackClearance();
  readonly support: SupportSite;
  private readonly pieceBlocks = new Map<number, TrackBlock>();
  private readonly rectBlocks = new Map<number, TrackBlock>();
  private readonly outlineBlocks = new Map<number, TrackBlock>();
  private readonly pieceIds: Int32Array;
  private readonly placementOfId: Int32Array;
  private readonly rectBase: number;
  private readonly solidRectOf: Int32Array;
  private readonly studlessRectOf: Int32Array;

  private readonly framed = new Map<number, DragField>();
  adopt: (field: DragField) => void = NO_ADOPTION;

  constructor(
    private readonly outlines: ReadonlyArray<Float64Array | null>,
    private readonly obstacles: TrackObstacles,
    private readonly supportedPiece: SupportedPiece,
    private readonly pieceName: (placement: number) => string | null = NO_NAME,
    readonly runFrame: TrackFrame = NO_RUN_FRAME,
  ) {
    const supported = supportedPiece;
    const studlessTops = new TrackClearance();
    this.support = {
      studlessTops,
      offset: runFrame,
      clears: null,
      supported: (frame, pose) => supported(frame, pose, studlessTops),
    };
    this.pieceIds = new Int32Array(outlines.length).fill(NO_OBSTACLE);
    const placementOfId: number[] = [];
    outlines.forEach((outline, placement) => {
      if (!outline) return;
      const id = this.clearance.add(outline);
      this.pieceIds[placement] = id;
      placementOfId[id] = placement;
    });
    this.rectBase = this.clearance.count;
    this.placementOfId = Int32Array.from({ length: this.rectBase }, (_, id) => {
      return placementOfId[id] ?? NO_OBSTACLE;
    });
    const { rects, unseated } = obstacles;
    const solid: number[] = [];
    const studless: number[] = [];
    for (let rect = 0; rect * OBSTACLE_RECT_FLOATS < rects.length; rect++) {
      const at = rect * OBSTACLE_RECT_FLOATS;
      const onStudlessTop = unseated[rect] === 1;
      (onStudlessTop ? studless : solid).push(rect);
      (onStudlessTop ? studlessTops : this.clearance).addRect(
        rects[at] ?? 0,
        rects[at + 1] ?? 0,
        rects[at + 2] ?? 0,
        rects[at + 3] ?? 0,
      );
    }
    this.solidRectOf = Int32Array.from(solid);
    this.studlessRectOf = Int32Array.from(studless);
    for (const outline of obstacles.outlines) this.clearance.add(outline);
    const { flatTops } = obstacles;
    for (let at = 0; at < flatTops.length; at += OBSTACLE_RECT_FLOATS) {
      this.flatTops.addRect(
        flatTops[at] ?? 0,
        flatTops[at + 1] ?? 0,
        flatTops[at + 2] ?? 0,
        flatTops[at + 3] ?? 0,
      );
    }
  }

  inFrame(frame: TrackFrame): DragField {
    const known = this.framed.get(frame.id);
    if (known) return known;
    const dx = -frame.xLdu;
    const dz = -frame.zLdu;
    const shift = (values: Float64Array): Float64Array => {
      const out = Float64Array.from(values);
      for (let i = 0; i < out.length; i += 2) {
        out[i] = (out[i] ?? 0) + dx;
        out[i + 1] = (out[i + 1] ?? 0) + dz;
      }
      return out;
    };
    const supported = this.supportedPiece;
    const field = new DragField(
      this.outlines.map((outline) => (outline ? shift(outline) : null)),
      {
        ...this.obstacles,
        rects: shift(this.obstacles.rects),
        outlines: this.obstacles.outlines.map(shift),
        flatTops: shift(this.obstacles.flatTops),
      },
      (move, pose) => supported(move, pose, this.support.studlessTops, frame),
      this.pieceName,
      frame,
    );
    field.adopt = this.adopt;
    this.adopt(field);
    this.framed.set(frame.id, field);
    return field;
  }

  pieceOwner(placement: number | undefined): number {
    return placement === undefined ? NO_OBSTACLE : (this.pieceIds[placement] ?? NO_OBSTACLE);
  }

  flatTopOwner(flatTop: number): number {
    return this.obstacles.flatTopOwners[flatTop] ?? NO_OBSTACLE;
  }

  get tracks(): number {
    return this.rectBase;
  }

  placementOf(blocker: number): number | null {
    if (!this.isTrack(blocker)) return null;
    return this.placementOfId[blocker] ?? null;
  }

  ownedIds(placements: ReadonlySet<number>, owners: ReadonlySet<number>): Int32Array {
    const ids: number[] = [];
    for (const placement of placements) {
      const id = this.pieceOwner(placement);
      if (id !== NO_OBSTACLE) ids.push(id);
    }
    if (owners.size > 0) {
      this.solidRectOf.forEach((rect, k) => {
        if (owners.has(this.obstacles.owners[rect] ?? NO_OBSTACLE)) ids.push(this.rectBase + k);
      });
      const outlineBase = this.rectBase + this.solidRectOf.length;
      this.obstacles.outlineOwners.forEach((owner, k) => {
        if (owners.has(owner)) ids.push(outlineBase + k);
      });
    }
    return Int32Array.from(ids);
  }

  pushOwnerIds(owner: number, into: ObstacleSkips): void {
    const owners = this.obstacles.owners;
    for (let k = 0; k < this.solidRectOf.length; k++) {
      if ((owners[this.solidRectOf[k] ?? -1] ?? NO_OBSTACLE) === owner)
        into.push(this.rectBase + k);
    }
    const outlines = this.obstacles.outlineOwners;
    const outlineBase = this.rectBase + this.solidRectOf.length;
    for (let k = 0; k < outlines.length; k++) {
      if (outlines[k] === owner) into.push(outlineBase + k);
    }
  }

  get ownerCount(): number {
    return this.clearance.count;
  }

  writeOwners(out: Int32Array, at: number): number {
    for (let id = 0; id < this.rectBase; id++) out[at + id] = NO_OBSTACLE;
    for (let k = 0; k < this.solidRectOf.length; k++) {
      out[at + this.rectBase + k] = this.obstacles.owners[this.solidRectOf[k] ?? -1] ?? NO_OBSTACLE;
    }
    const outlines = this.obstacles.outlineOwners;
    const outlineBase = this.rectBase + this.solidRectOf.length;
    for (let k = 0; k < outlines.length; k++)
      out[at + outlineBase + k] = outlines[k] ?? NO_OBSTACLE;
    return outlineBase + outlines.length;
  }

  get flatTopOwners(): Int32Array {
    return this.obstacles.flatTopOwners;
  }

  ownerOf(blocker: number): number {
    if (blocker < this.rectBase) return NO_OBSTACLE;
    const rect = blocker - this.rectBase;
    if (rect < this.solidRectOf.length) {
      return this.obstacles.owners[this.solidRectOf[rect] ?? -1] ?? NO_OBSTACLE;
    }
    return this.obstacles.outlineOwners[rect - this.solidRectOf.length] ?? NO_OBSTACLE;
  }

  solidOwner(blocker: number): number {
    const rect = blocker - this.rectBase;
    if (blocker < 0 || rect < 0 || rect >= this.solidRectOf.length) return NO_OBSTACLE;
    return this.obstacles.owners[this.solidRectOf[rect] ?? -1] ?? NO_OBSTACLE;
  }

  isTrack(blocker: number): boolean {
    return blocker >= 0 && blocker < this.rectBase;
  }

  describe(blocker: number): TrackBlock | null {
    if (blocker === RUN_CROSSING) return CROSSES_RUN;
    const top = studlessTopOf(blocker);
    if (top !== NO_OBSTACLE) return this.modelBlock(this.studlessRectOf[top] ?? -1);
    if (blocker < 0) return null;
    if (blocker < this.rectBase) return this.pieceBlock(this.placementOf(blocker));
    const rect = blocker - this.rectBase;
    if (rect < this.solidRectOf.length) return this.modelBlock(this.solidRectOf[rect] ?? -1);
    const owner = this.obstacles.outlineOwners[rect - this.solidRectOf.length] ?? -1;
    let block = this.outlineBlocks.get(owner);
    if (!block) {
      block = this.ownedBlock(TRACK_REASON.runsInto, owner);
      this.outlineBlocks.set(owner, block);
    }
    return block;
  }

  private pieceBlock(index: number | null): TrackBlock {
    if (index === null) return CROSSES_UNNAMED_PIECE;
    const name = this.pieceName(index);
    const known = this.pieceBlocks.get(index);
    if (known && (known.subjects[0]?.name ?? null) === name) return known;
    const block = { code: TRACK_REASON.crossesPiece, subjects: [trackPieceSubject(index, name)] };
    this.pieceBlocks.set(index, block);
    return block;
  }

  private modelBlock(rect: number): TrackBlock {
    let block = this.rectBlocks.get(rect);
    if (!block) {
      const owner = this.obstacles.owners[rect] ?? -1;
      const code =
        this.obstacles.unseated[rect] === 1 ? TRACK_REASON.onStudlessTop : TRACK_REASON.runsInto;
      block = this.ownedBlock(code, owner);
      this.rectBlocks.set(rect, block);
    }
    return block;
  }

  private ownedBlock(
    code: typeof TRACK_REASON.onStudlessTop | typeof TRACK_REASON.runsInto,
    owner: number,
  ): TrackBlock {
    const blocker = this.obstacles.blockers[owner];
    return { code, subjects: blocker ? [blocker] : [] };
  }
}

function strokeUntil(stroke: StrokePath, arcLdu: number): StrokePath {
  return stroke.reversedUntil(arcLdu).reversedUntil(arcLdu);
}

export class TrackDrag {
  private stroke: StrokePath;
  private readonly wholeClosures = new Map<Pose16, Map<Pose16, ClosureResult>>();
  private readonly runStarts: Array<Pose16 | null> = Array.from(
    { length: ZETA16_ORDER },
    () => null,
  );
  private readonly at = new Float64Array(2);
  private readonly missSpan = new Float64Array(2);
  private readonly heldRun = new HeldRun();
  private readonly move = new Float64Array(POINTER_MOVE_FLOATS);
  private readonly pulledBack = new PulledBack();
  private field: DragField;
  private site: StrokeSite;
  private seatsPending: boolean;
  private start: Pose16 | null;
  private moves: ReadonlyArray<TrackMove> = NO_MOVES;
  private reachable: ReadonlyArray<TrackMove> = NO_MOVES;
  private blockedMove: TrackMove | null = null;
  private blocker = NO_OBSTACLE;
  private closure: ClosureState = null;
  private withheld: JoinWithheld | null = null;
  private target: number | null = null;
  private goal: Pose16 | null = null;
  private readout = new Float64Array(READOUT_SLOTS);
  private viewRoute: DragRoute | null = null;
  private owesRoute = false;
  private searchingJoin = false;
  private everLaid = false;
  private hitX: number;
  private hitZ: number;
  private drawnX: number;
  private drawnZ: number;
  private revised = 0;
  private lastGoal: StrokeGoal | null = null;
  private solvingStart: Pose16 | null = null;
  private solvingGoal: StrokeGoal | null = null;
  private unjoinedFrom: ReadonlyArray<TrackMove> | null = null;
  private unjoinedMoves: ReadonlyArray<TrackMove> = NO_MOVES;
  private lastRoute: DragRoute | null = null;
  private routeField: DragField | null = null;
  private routeBlocker = NO_OBSTACLE;
  private lastView: TrackDragView | null = null;
  private viewRevision = -1;
  private lastTargetView: DragTargetView | null = null;
  private runStart: Pose16 | null = null;
  private smartRoute: SmartRoute | null = null;
  private routeSmart: SmartRoute | null = null;
  private smartSkip: SmartSkip | null = null;
  private moved: MovedStroke | null = null;
  private framedMoved: MovedStroke | null = null;
  private skipBlocker = NO_OBSTACLE;
  private skipField: DragField | null = null;
  private skipFound: SmartSkip | null = null;
  private hits = new Float64Array(16);
  private hitCount = 0;
  private replaceableHitLast = false;
  private logsEveryHit = false;
  private anchorX: number;
  private anchorZ: number;
  private framedStroke: StrokePath | null = null;
  private framedMovedFrame: TrackFrame = NO_RUN_FRAME;
  private framedStrokeId = 0;
  private framedStrokeX = 0;
  private framedStrokeZ = 0;

  constructor(
    private readonly wholeClosure: WholeClosureOf,
    private readonly router: StrokeRouter,
    private readonly ends: DragEnds,
    private readonly runEnd: RunEndOf,
    private readonly press: DragPress,
    readonly fromEnd: number | null,
    field: DragField,
    seatsPending: boolean,
    private readonly smart: SmartRun | null = null,
    private readonly skipOf: SmartSkipOf | null = null,
    private readonly liftRefusal: LiftRefusalOf | null = null,
  ) {
    this.stroke = new StrokePath(press.hitX, press.hitZ, STROKE_SPACING_LDU);
    this.hitX = press.hitX;
    this.hitZ = press.hitZ;
    this.drawnX = press.hitX;
    this.drawnZ = press.hitZ;
    this.anchorX = press.hitX;
    this.anchorZ = press.hitZ;
    this.start = fromEnd === null ? null : ends.pose(fromEnd);
    this.field = field;
    this.seatsPending = seatsPending;
    this.site = this.siteOf(field);
  }

  reseat(field: DragField, seatsPending: boolean): void {
    this.revised++;
    this.field = field;
    this.seatsPending = seatsPending;
    this.site = this.siteOf(field);
    this.wholeClosures.clear();
  }

  private siteOf(field: DragField): StrokeSite {
    const start = this.fromEnd === null ? undefined : this.ends.placement(this.fromEnd);
    const { clearance, support } = field;
    const startOwner = field.pieceOwner(start);
    return { clearance, support, startOwner };
  }

  private owner(end: number): number {
    return this.field.pieceOwner(this.ends.placement(end));
  }

  get searching(): boolean {
    return this.searchingJoin;
  }

  get routeOwed(): boolean {
    return this.owesRoute;
  }

  get currentField(): DragField {
    return this.field;
  }

  private readonly strokeMovedBy = (xLdu: number, zLdu: number): StrokePath => {
    if (xLdu === 0 && zLdu === 0) return this.routed(this.stroke);
    this.moved = this.movedStroke(this.moved, xLdu, zLdu);
    return this.routed(this.moved.stroke);
  };

  private readonly framedStrokeMovedBy = (xLdu: number, zLdu: number): StrokePath => {
    const frame = this.framedMovedFrame;
    if (xLdu === 0 && zLdu === 0) return this.routed(this.strokeIn(frame));
    this.framedMoved = this.movedStroke(this.framedMoved, xLdu - frame.xLdu, zLdu - frame.zLdu);
    return this.routed(this.framedMoved.stroke);
  };

  private movedStroke(known: MovedStroke | null, xLdu: number, zLdu: number): MovedStroke {
    let moved = known;
    const folded = moved ? moved.points - 1 : -1;
    const replaced =
      moved !== null &&
      folded >= 0 &&
      ((this.hits[folded * 2] ?? 0) !== moved.lastX ||
        (this.hits[folded * 2 + 1] ?? 0) !== moved.lastZ);
    if (!moved || moved.xLdu !== xLdu || moved.zLdu !== zLdu || replaced) {
      const stroke = new StrokePath(
        this.press.hitX + xLdu,
        this.press.hitZ + zLdu,
        STROKE_SPACING_LDU,
      );
      moved = { xLdu, zLdu, stroke, points: 0, lastX: 0, lastZ: 0 };
    }
    for (; moved.points < this.hitCount; moved.points++) {
      moved.lastX = this.hits[moved.points * 2] ?? 0;
      moved.lastZ = this.hits[moved.points * 2 + 1] ?? 0;
      moved.stroke.extend(moved.lastX + xLdu, moved.lastZ + zLdu);
    }
    return moved;
  }

  extend(hitX: number, hitZ: number): void {
    this.hitX = hitX;
    this.hitZ = hitZ;
    this.move[MOVE_TO_X] = hitX;
    this.move[MOVE_TO_Z] = hitZ;
    this.move[MOVE_BY_X] = hitX - this.drawnX;
    this.move[MOVE_BY_Z] = hitZ - this.drawnZ;
    planeHypotInto(this.move, MOVE_BY_X, this.move, MOVE_LDU);
    this.draw(hitX, hitZ);
    this.reroute();
  }

  private draw(hitX: number, hitZ: number): void {
    const { at, move, pulledBack, stroke } = this;
    const reach = this.router.startReachLdu;
    const movedLdu = move[MOVE_LDU] ?? 0;
    if (movedLdu >= STUD_LDU && pulledBack.along(stroke, move, reach)) {
      this.pullBack();
      if (pulledBack.pastStart) this.record(hitX, hitZ);
    } else {
      stroke.pointAt(stroke.length, at);
      const tipX = at[0] ?? 0;
      const tipZ = at[1] ?? 0;
      const besideLdu = Math.max(STUD_LDU, planeHypot(this.drawnX - tipX, this.drawnZ - tipZ));
      if (movedLdu < besideLdu) {
        stroke.pointAt(stroke.length - reach, at);
        const goesOn = headsAlong(move, tipX - (at[0] ?? 0), tipZ - (at[1] ?? 0));
        if (besideLdu > STUD_LDU || movedLdu === 0 || !goesOn) return;
      }
      this.record(hitX, hitZ);
    }
    this.drawnX = hitX;
    this.drawnZ = hitZ;
  }

  private pullBack(): void {
    const { press, pulledBack } = this;
    const kept = strokeUntil(this.stroke, pulledBack.to[0] ?? 0);
    pulledBack.read(kept);
    this.stroke = new StrokePath(press.hitX, press.hitZ, STROKE_SPACING_LDU);
    this.anchorX = press.hitX;
    this.anchorZ = press.hitZ;
    this.hitCount = 0;
    this.replaceableHitLast = false;
    this.moved = null;
    this.framedMoved = null;
    this.framedStroke = null;
    this.smart?.forgetStroke();
    for (let i = 1; i < kept.points; i++) {
      const at = i * STROKE_POINT_FLOATS;
      this.record(pulledBack.points[at] ?? 0, pulledBack.points[at + 1] ?? 0);
    }
  }

  private record(hitX: number, hitZ: number): void {
    const points = this.stroke.points;
    const driftX = hitX - this.anchorX;
    const driftZ = hitZ - this.anchorZ;
    const driftSq = driftX * driftX + driftZ * driftZ;
    this.stroke.extend(hitX, hitZ);
    const placed = this.stroke.points !== points;
    if (placed) {
      this.anchorX = hitX;
      this.anchorZ = hitZ;
    }
    if (driftSq > ROUNDING_BAND_INNER_SQ && driftSq < ROUNDING_BAND_OUTER_SQ) {
      this.logsEveryHit = true;
    }
    const replaceable = !placed && !this.logsEveryHit;
    if (!replaceable || !this.replaceableHitLast) this.hitCount++;
    this.replaceableHitLast = replaceable;
    const at = (this.hitCount - 1) * 2;
    if (at + 1 >= this.hits.length) {
      const grown = new Float64Array(this.hits.length * 2);
      grown.set(this.hits);
      this.hits = grown;
    }
    this.hits[at] = hitX;
    this.hits[at + 1] = hitZ;
    const framed = this.framedStroke;
    if (framed) framed.extend(hitX - this.framedStrokeX, hitZ - this.framedStrokeZ);
  }

  get laidAny(): boolean {
    return this.everLaid;
  }

  private armRamp: ((field: DragField, target: number | null) => void) | null = null;

  armRamps(arm: (field: DragField, target: number | null) => void): void {
    this.armRamp = arm;
  }

  reroute(): void {
    this.owesRoute = true;
    this.findRoute();
    this.owesRoute = false;
  }

  private findRoute(): void {
    const { hitX, hitZ } = this;
    this.revised++;
    this.searchingJoin = false;
    if (this.fromEnd === null) this.start = this.newRunStart();
    const start = this.start;
    if (!start) {
      this.layNothing();
      return;
    }
    const joined = this.closure === "exact" ? this.target : null;
    const near = this.ends.near(hitX, hitZ, this.fromEnd, joined);
    const entered = this.ends.entered(this.stroke, this.fromEnd);
    const target = entered?.end ?? near;
    this.strokeEndLdu = entered && entered.end !== near ? entered.arcLdu : null;
    const stroke = this.routed(this.stroke);
    this.armRamp?.(this.field, target);
    const goal = target === null ? this.ownStartGoal(start, hitX, hitZ) : this.goalAt(target);
    this.target = target;
    this.goal = goal?.pose ?? null;
    this.withheld = null;
    let followed = this.heldRun.hold(this.router.follow(start, stroke, this.site, goal));
    const back = goal && !followed.joined ? this.backFrom(start, stroke, goal) : null;
    const planned = back ? null : this.smartPlan(start, stroke, followed, goal);
    const drawn =
      planned && goal && planned.closure !== "exact"
        ? this.router.drawnJoin(start, stroke, this.site, goal)
        : null;
    const smart = drawn ? null : planned;
    this.smartRoute = smart;
    this.runStart = back?.start ?? smart?.start ?? start;
    if (smart) {
      this.goal = goal?.closesRun && smart.closure !== "exact" ? null : (smart.goal ?? this.goal);
      this.closure = smart.closure;
      this.moves = smart.moves;
      this.blockedMove = smart.blockedMove;
      this.blocker = smart.blocker;
      this.withheld = smart.withheld;
    } else if (back || drawn) {
      this.joined(back?.moves ?? drawn ?? NO_MOVES);
    } else if (!goal) {
      this.keepFollowed(followed);
    } else if (this.seatsPending) {
      this.withhold("pending", this.unjoined(followed), NO_OBSTACLE);
    } else {
      this.joinOrWithhold(start, stroke, followed, goal);
      if (goal.closesRun && this.closure !== "exact") {
        followed = this.heldRun.hold(this.router.follow(start, stroke, this.site, null));
        this.keepFollowed(followed);
      }
    }
    this.smartSkip = this.skipAt(smart ? smart.blocker : followed.blocker);
    this.reachable =
      this.closure !== "impossible" || this.goal === null
        ? NO_MOVES
        : (smart?.reachable ?? this.unjoined(followed).moves);
    if (this.moves.length > 0) this.everLaid = true;
    const end = this.runEnd(this.runStart, this.moves);
    const miss = this.missSpan;
    miss[0] = end.endXStuds - hitX / STUD_LDU;
    miss[1] = end.endZStuds - hitZ / STUD_LDU;
    planeHypotInto(miss, 0, this.readout, MISS_STUDS);
  }

  private skipAt(blocker: number): SmartSkip | null {
    if (!this.skipOf || this.seatsPending) return null;
    if (blocker !== this.skipBlocker || this.field !== this.skipField) {
      this.skipBlocker = blocker;
      this.skipField = this.field;
      this.skipFound = this.skipOf(this.field, blocker);
    }
    return this.skipFound;
  }

  private smartPlan(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal | null,
  ): SmartRoute | null {
    if (!this.smart || this.seatsPending) return null;
    const frame = this.smart.frameAt(this.field, followed);
    if (frame.id !== 0) {
      this.framedMovedFrame = frame;
      return this.smart.planIn(
        frame,
        {
          pose: start,
          fixed: this.fromEnd !== null,
          owner: this.site.startOwner,
          strokeMovedBy: this.framedStrokeMovedBy,
        },
        this.routed(this.strokeIn(frame)),
        this.field,
        followed,
      );
    }
    return this.smart.plan(
      {
        pose: start,
        fixed: this.fromEnd !== null,
        owner: this.site.startOwner,
        strokeMovedBy: this.strokeMovedBy,
      },
      stroke,
      this.field,
      followed,
      goal,
    );
  }

  private strokeIn(frame: TrackFrame): StrokePath {
    const known = this.framedStroke;
    if (known && this.framedStrokeId === frame.id) return known;
    const shifted = new StrokePath(
      this.press.hitX - frame.xLdu,
      this.press.hitZ - frame.zLdu,
      STROKE_SPACING_LDU,
    );
    for (let i = 0; i < this.hitCount; i++) {
      shifted.extend(
        (this.hits[i * 2] ?? 0) - frame.xLdu,
        (this.hits[i * 2 + 1] ?? 0) - frame.zLdu,
      );
    }
    this.framedStroke = shifted;
    this.framedStrokeId = frame.id;
    this.framedStrokeX = frame.xLdu;
    this.framedStrokeZ = frame.zLdu;
    return shifted;
  }

  private goalAt(target: number): StrokeGoal {
    const pose = this.ends.pose(target);
    const owner = this.owner(target);
    const last = this.lastGoal;
    if (last && last.pose === pose && last.owner === owner) return last;
    const goal: StrokeGoal = { pose, owner };
    this.lastGoal = goal;
    return goal;
  }

  private layNothing(): void {
    this.keepFollowed(NOTHING_FOLLOWED);
    this.target = null;
    this.runStart = null;
    this.smartRoute = null;
    this.smartSkip = null;
    this.reachable = NO_MOVES;
  }

  private keepFollowed(followed: FollowedRun): void {
    this.goal = null;
    this.withheld = null;
    this.closure = null;
    this.moves = followed.moves;
    this.blockedMove = followed.blocked;
    this.blocker = followed.blocker;
  }

  private ownStartGoal(start: Pose16, hitX: number, hitZ: number): StrokeGoal | null {
    if (this.fromEnd !== null) return null;
    if (this.stroke.length < LOOP_BACK_PIECES * 2 * this.router.startReachLdu) return null;
    const pose = pose16(start.position, start.heading + HALF_TURN_16);
    const piece = 2 * this.router.startReachLdu;
    const last = this.lastGoal;
    const joined = this.closure === "exact" && last?.closesRun === true;
    if (
      !this.ends.catches(pose, hitX, hitZ, joined) &&
      !this.ends.retraced(this.stroke, pose, piece)
    ) {
      return null;
    }
    if (last?.closesRun && pose16Equals(last.pose, pose)) return last;
    const goal: StrokeGoal = { pose, owner: NO_OBSTACLE, closesRun: true };
    this.lastGoal = goal;
    return goal;
  }

  private unjoined(followed: FollowedRun): FollowedRun {
    if (!followed.joined) return followed;
    if (followed.moves !== this.unjoinedFrom) {
      this.unjoinedFrom = followed.moves;
      this.unjoinedMoves = followed.moves.slice(0, -1);
    }
    return {
      ...followed,
      moves: this.unjoinedMoves,
      progressLdu: followed.progressLdu.slice(0, -1),
      joined: false,
    };
  }

  private joinOrWithhold(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal,
  ): void {
    if (followed.joined) {
      this.joinLanded(start, stroke, followed, goal);
      return;
    }
    this.solvingStart = start;
    this.solvingGoal = goal;
    const join = this.router.join(start, stroke, followed, goal, this.site, this.closeWhole);
    if (join.kind === "searching") {
      this.search(followed);
      return;
    }
    if (join.kind === "blocked" && studlessTopOf(join.blocker) !== NO_OBSTACLE) {
      this.withhold("unsupported", followed, join.blocker);
      return;
    }
    this.closure = join.kind;
    this.moves = join.kind === "exact" ? join.moves : NO_MOVES;
    this.blockedMove = null;
    this.blocker = join.kind === "blocked" ? join.blocker : NO_OBSTACLE;
  }

  private strokeEndLdu: number | null = null;

  private routed(stroke: StrokePath): StrokePath {
    const arcLdu = this.strokeEndLdu;
    return arcLdu === null ? stroke : strokeUntil(stroke, arcLdu);
  }

  private backFrom(start: Pose16, stroke: StrokePath, goal: StrokeGoal): Lead | null {
    const { target } = this;
    if (this.fromEnd !== null || this.seatsPending) return null;
    if (target === null || !this.ends.level(target)) return null;
    if (this.ends.onTrack(this.press.hitX, this.press.hitZ)) return null;
    const drawn = this.router.drawnJoin(start, stroke, this.site, goal);
    if (drawn) return { start, moves: drawn };
    const { clearance, support } = this.site;
    const site: StrokeSite = { clearance, support, startOwner: goal.owner };
    const back = runBack(this.router, goal.pose, stroke.reversedUntil(stroke.length), site);
    if (!back || back.moves.length === 0 || back.blocker !== NO_OBSTACLE) return null;
    if (poseGapLdu(back.start, start) > 2 * this.router.startReachLdu) return null;
    const top = this.router.studlessScan(goal.pose, back.laid, site, NO_OBSTACLE).blocker;
    return top === NO_OBSTACLE ? back : null;
  }

  private joinLanded(
    start: Pose16,
    stroke: StrokePath,
    followed: FollowedRun,
    goal: StrokeGoal,
  ): void {
    const top = this.router.studlessScan(
      start,
      followed.moves,
      this.site,
      goal.owner,
      goal.closesRun === true,
    ).blocker;
    if (top === NO_OBSTACLE) {
      this.joined(followed.moves);
      return;
    }
    const short = this.unjoined(followed);
    this.solvingStart = start;
    this.solvingGoal = goal;
    const detour = this.router.join(start, stroke, short, goal, this.site, this.closeWhole);
    if (detour.kind === "exact") this.joined(detour.moves);
    else if (detour.kind === "searching") this.search(short);
    else this.withhold("unsupported", short, top);
  }

  private search(followed: FollowedRun): void {
    this.searchingJoin = true;
    this.closure = null;
    this.moves = followed.moves;
    this.blockedMove = followed.blocked;
    this.blocker = followed.blocker;
  }

  private joined(moves: ReadonlyArray<TrackMove>): void {
    this.closure = "exact";
    this.moves = moves;
    this.blockedMove = null;
    this.blocker = NO_OBSTACLE;
  }

  private withhold(reason: JoinWithheld, followed: FollowedRun, joinBlocker: number): void {
    this.withheld = reason;
    this.closure = reason === "pending" ? "pending" : "blocked";
    this.moves = followed.moves;
    this.blockedMove = followed.blocked;
    this.blocker = joinBlocker === NO_OBSTACLE ? followed.blocker : joinBlocker;
  }

  private readonly closeWhole = (site: ClosureSite): ClosureResult | null => {
    const start = this.solvingStart;
    const goal = this.solvingGoal;
    if (!start || !goal) throw new Error("a whole closure needs the start and goal being joined");
    let byGoal = this.wholeClosures.get(start);
    const cached = byGoal?.get(goal.pose);
    if (cached) return cached;
    const result = this.wholeClosure(start, goal.pose, this.field, site.startOwner, site.goalOwner);
    if (result === null) return null;
    if (!byGoal) {
      byGoal = new Map();
      this.wholeClosures.set(start, byGoal);
    }
    byGoal.set(goal.pose, result);
    return result;
  };

  private newRunStart(): Pose16 | null {
    const { press, stroke } = this;
    const reach = Math.min(stroke.length, this.router.startReachLdu);
    if (reach < MIN_START_DRAG_LDU) return null;
    stroke.pointAt(reach, this.at);
    const dx = (this.at[0] ?? 0) - press.latticeX;
    const dz = (this.at[1] ?? 0) - press.latticeZ;
    const quarterTurns = Math.round(Math.atan2(dz, dx) / QUARTER_TURN_RADIANS);
    const heading = normalizeHeading16(quarterTurns * QUARTER_TURN_16);
    const cached = this.runStarts[heading];
    if (cached) return cached;
    const position = zeta16([
      BigInt(press.latticeX / STUD_LDU),
      0n,
      0n,
      0n,
      BigInt(press.latticeZ / STUD_LDU),
      0n,
      0n,
      0n,
    ]);
    const runStart = pose16(position, heading);
    this.runStarts[heading] = runStart;
    return runStart;
  }

  route(): DragRoute {
    const last = this.lastRoute;
    const start = this.runStart ?? this.start;
    const smart = this.smartRoute;
    if (
      last !== null &&
      last.start === start &&
      last.moves === this.moves &&
      last.reachable === this.reachable &&
      last.blockedMove === this.blockedMove &&
      last.closure === this.closure &&
      last.goal === this.goal &&
      last.withheld === this.withheld &&
      last.smartSkip === this.smartSkip &&
      this.routeBlocker === this.blocker &&
      this.routeField === this.field &&
      this.routeSmart === smart
    ) {
      return last;
    }
    const route: DragRoute = {
      start,
      moves: this.moves,
      blockedMove: this.blockedMove,
      closure: this.closure,
      goal: this.goal,
      goalEnd: this.goal === null ? null : this.target,
      smartSkip: this.smartSkip,
      blocked: this.blockedReason(),
      withheld: this.withheld,
      replaces: smart?.replaces ?? NO_REPLACEMENTS,
      noFit: smart?.noFit ?? null,
      fitMiss: smart?.fitMiss ?? NO_FIT_MISS,
      fitGhost: smart?.fitGhost ?? null,
      frame: smart?.frame ?? NO_RUN_FRAME,
      reachable: this.reachable,
    };
    this.lastRoute = route;
    this.routeBlocker = this.blocker;
    this.routeField = this.field;
    this.routeSmart = smart;
    return route;
  }

  private blockedReason(): TrackBlock | null {
    const described = this.field.describe(this.blocker);
    if (this.liftRefusal === null || described?.code !== TRACK_REASON.crossesPiece)
      return described;
    const placement = this.field.placementOf(this.blocker);
    const held = placement === null ? null : this.liftRefusal(placement);
    return held === null
      ? described
      : { ...held, subjects: [...held.subjects, ...described.subjects] };
  }

  view(solveMs: number): TrackDragView {
    this.readout[SOLVE_MS] = solveMs;
    const last = this.lastView;
    if (last !== null && this.viewRevision === this.revised) return last;
    const route = this.route();
    if (last !== null && route === this.viewRoute) {
      this.viewRevision = this.revised;
      return last;
    }
    const { moves } = this;
    let straights = 0;
    for (let i = 0; i < moves.length; i++) {
      if (moves[i]?.turn === 0) straights++;
    }
    const view = liveView(
      {
        pieces: moves.length,
        straights,
        curves: moves.length - straights,
        smart: null,
        mixedJoins: NO_RAIL_MISMATCHES,
        closure: this.closure,
        blocked: route.blocked,
        withheld: this.withheld,
        fromOpenEnd: this.fromEnd !== null,
        smartSkip: this.smartSkip,
        replaces: route.replaces.pieces.length,
        noFit: route.noFit,
        fitMiss: route.fitMiss,
      },
      this.readout,
    );
    this.lastView = view;
    this.viewRevision = this.revised;
    this.viewRoute = route;
    return view;
  }

  keepReadout(): void {
    this.readout = this.readout.slice();
    this.viewRevision = -1;
  }

  targetView(): DragTargetView | null {
    if (this.target === null) return null;
    const joins = this.closure === "exact";
    const last = this.lastTargetView;
    if (last && last.end === this.target && last.joins === joins) return last;
    const view: DragTargetView = { end: this.target, joins };
    this.lastTargetView = view;
    return view;
  }
}
