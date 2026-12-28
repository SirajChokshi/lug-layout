import type { RunPieceSource } from "./carried-run-input.ts";
import { catalogPartTitle, isMovedPartTitle, partDisplayTitle } from "../bom/part-labels.ts";
import type { PartBundle, PartShapeAsset } from "@brr/catalog";
import type { DerivedTrackPiece } from "@brr/import";
import type { FootprintItems } from "./version-marks.ts";
import {
  isCustomPartId,
  OUTLINE_UNITS_PER_LDU,
  type CompilerVehicles,
  type PieceKind,
  type PlanPoint,
  type PoseStatus,
  type ThirdPartyProvenance,
  type TrackBrush,
  type TrackBrushId,
  type TrackInterlock,
  type TrackPartFrame,
  type RailRides,
  type TrackPiece,
  type TrackShape,
  type TrackStudSurface,
} from "@brr/schema/bundle";
import type { Decoded, Issue } from "@brr/schema/decode";
import {
  BASE_LAYER_ID,
  MANIFEST_FILE,
  decodeTrackPosition,
  encodeTrackPosition,
  type TrackRecordV2,
} from "@brr/schema/world";
import {
  BOX_MAX_X,
  BOX_MAX_Y,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Y,
  BOX_MIN_Z,
  BOX_STRIDE,
  LABEL_AT,
  LABEL_NAMED,
  LABEL_NUMBERED,
  TRACK_OPEN_END,
  TRACK_REVERSING,
  TRACK_SEGMENT,
  TRACK_SIDING_END,
  TRACK_UNIDENTIFIED,
  TRACK_UNJOINED_ENDS,
  TRACK_UNVERIFIED,
  TRACK_LAID_UNVERIFIED,
  TRACK_MIXED_POWER,
  NO_REVERSING_SECTIONS,
  ReversingSectionFinder,
  MixedPowerLoopFinder,
  NO_MIXED_POWER_LOOPS,
  pieceRails,
  RAILS_UNKNOWN,
  SidingEndFinder,
  type MixedPowerLoops,
  type PlanDelta,
  RUN_SELECTED,
  type ReversingSections,
  type TrackIssueRows,
  NEAR_MISS_RADIUS_LDU,
  NO_OBSTACLE,
  convexHull,
  KitOutlines,
  StrokeRouter,
  drawingKit,
  endGaps,
  FOOTPRINT_FLOATS,
  freePlacement,
  layMoves,
  NO_END,
  NOT_JOINED,
  NO_TRACK_CHANGE,
  OUTLINE_BOX_FLOATS,
  outlineBox,
  rotateOutline,
  TrackGraph,
  TrackLayout,
  footprintOutline,
  regionHolds,
  outlineContains,
  trackInsertions,
  type KernelEndFitOf,
  MODEL_END_WORDS,
  prepareTurnSequences,
  straightThrough,
  type InsertionEnds,
  type TrackInsertion,
  arranged,
  arrangementSpan,
  pieceArrangement,
  pieceEnds,
  type PieceEnds,
  ovalBlueprint,
  doubleOvalBlueprint,
  crossingOf,
  crossoverBlueprint,
  passingSidingBlueprint,
  reversingLoopBlueprint,
  turnoutOf,
  type KernelBesideEnd,
  type KernelBesidePiece,
  type KernelBesideSite,
  poseLdu,
  type KernelStrokeLine,
  type KernelStrokeLines,
  type StrokePath,
  type RouteEnds,
  CLOSURE_BUDGET,
  type PlacedPiece,
  type ArrangedPiece,
  type ArrangementSpan,
  type TrackArrangement,
  type Turnout,
  placedOutline,
  placedOutlineInto,
  rotateOutlineOffsetInto,
  studlessTopBlocker,
  PlacedOutline,
  OutlineEdges,
  TrackOutline,
  TrackClearance,
  type MoveFrame,
  type OutlineRing,
  type PartSink,
  type DrawingKit,
  type EndGap,
  type GroupRetag,
  type LayerTable,
  type PlacementPose,
  type PlacementRegion,
  type PlanRegionContext,
  type TrackChange,
  type TrackEnd,
  type TrackEndPoint,
  type TrackFrame,
  type TrackMove,
  type TrackPieceAt,
  type TrackPieceDef,
  type TrackPieceSpec,
  WORLD_TRACK_FRAME,
  AXIS_POS_Y,
  ConnectorTable,
  GENDER_MALE,
  boxesOverlap,
  outlinesOverlap,
  rampRises,
  runMoves,
  reachablePlates,
  runHeights,
  rampShear as shearOfRamp,
  type RampShear,
  type RunHeights,
  type KernelFitMiss,
  type KernelLadder,
  type KernelJoinTarget,
  type KernelLaidPiece,
  type KernelZetaPose,
  type NetworkAmongKernel,
  type NetworkEndRef,
  type KernelPlanOutline,
  movedTrackMarks,
  PLAN_ASK_FINDINGS,
  PLAN_ASK_ONE_TABLE,
  PLAN_ROOM_DEEP,
  PLAN_ROOM_FLOATS,
  PLAN_ROOM_TABLE_DEEP,
  PLAN_ROOM_TABLE_WIDE,
  PLAN_ROOM_UNPLANNED,
  PLAN_ROOM_BRANCHING,
  PLAN_ROOM_WIDE,
  PLAN_TRACK_CROSSES_SEAM,
  PLAN_TRACK_OFF_TABLES,
  PLAN_TRACK_OVERHANGS,
  PLAN_MEETS_TABLE,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  writeNetworkPose,
  type ResumableClearClosure,
  type SupportSite,
  LAID_TRACK_OWNER,
  type NetworkAmongEnd,
  NO_TRACK_INSTANCE,
  ObstacleSkips,
  type NetworkMember,
  type GraphMembers,
  type TrackNetworkIndex,
  type HeldBody,
  type KernelEndFit,
  type KernelModelAt,
  type LatticePose,
  type FootprintColumns,
  SCREEN_FLOATS,
  type TrackDragEngine,
  type KernelDescent,
  type KernelDescentPlan,
  type TableCover,
  HELD_MODEL_EVENT,
  type LayoutCursor,
  type LayoutWords,
} from "@brr/domain";
import { HeldModelsInput, type HeldModelsLink } from "../layout/layout-group-check.ts";
import { isLayoutPending, type LayoutTrackEngine } from "../layout/layout-link.ts";
import type { Reason, Subject } from "@brr/schema/outcome";
import {
  CHUNK_LDU,
  HALF_TURN_16,
  ZETA16_COEFFICIENT_COUNT,
  addZeta16,
  ZETA16_EXACT_NUMBER_BOUND,
  writeZeta16NumberStuds,
  writeZeta16Numbers,
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  ZETA16_ORDER,
  ZETA16_ZERO,
  chunkKey,
  chunkOf,
  composePose16,
  conjugateZeta16,
  normalizeHeading16,
  POSE16_IDENTITY,
  isLatticePose,
  posesJoin16,
  pose16,
  pose16Equals,
  zeta16,
  zeta16StudsInto,
  zeta16Equals,
  zeta16Direction,
  zeta16ToStuds,
  type Pose16,
  type Zeta16,
  planeHypot,
  rotateZeta16,
  subtractZeta16,
  compareExactRational,
  exactRationalToFloat64,
  parseExactRational,
  subtractExactRational,
  type ExactRational,
} from "@brr/math";
import {
  GHOST_PART_LIFTED,
  type EnvelopeShape,
  GHOST_PART_PLAIN,
  GHOST_PART_REFUSED,
  GHOST_PART_WARNED,
  INSTANCE_MATRIX_FLOATS,
  STUD_OF_UNOWNED_PART,
  type ChunkInstances,
  type GhostGlyphs,
  type WorldBox,
} from "@brr/render";
import type { ChunkPartInstances } from "../scene/placements.ts";
import { studMarks, withStuds } from "../scene/stud-stream.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";
import type { SnapEnd, SnapWorld } from "../connect/connector-snap.ts";
import type { HeldTrackPose, HeldTrackTurn } from "../connect/held-track-turn.ts";
import type {
  FramedTrackPiece,
  HeldTrackPiece,
  ModelTrackEnds,
  TrackPartCount,
} from "../connect/model-track-ends.ts";
import { FieldClosures } from "./field-closures.ts";
import { planSketch } from "./plan-sketch.ts";
import {
  SMART_OFF,
  TrackDrag,
  derivedDragView,
  type DragField,
  type DragEnds,
  type EnteredEnd,
  type DragRoute,
  type DragTargetView,
  type DragRefusal,
  type JoinWithheld,
  type LiftRefusalOf,
  type NamedPieceCount,
  type PieceCount,
  type RailMismatch,
  type SmartPieces,
  type SmartSkip,
  type SupportedPiece,
  type TrackDragView,
} from "./track-drag.ts";
import { TrackRampInputs } from "./track-ramp-inputs.ts";
import { OBSTACLE_RECT_FLOATS, cellKey, type StudSeats } from "./track-obstacles.ts";
import {
  PLACED_STUD_FLOATS,
  STUD_SECTION_CODE,
  STUD_SECTION_FLOATS,
  STUD_SECTION_FROM,
  STUD_SECTION_SIZE,
  STUD_SECTION_TO,
  placedStudsInto,
  type SeatAt,
  type TrackStuds,
  type TrackSupport,
} from "./track-support.ts";
import { rectMeetsRings, rectMeetsSection } from "./track-studs.ts";
import { BoxCells, IdMarks } from "./box-cells.ts";
import { MovedPieceSkips, NearbySkips } from "./moved-piece-skips.ts";
import { rayRingLayerHit, type LevelHold } from "./placed-chunks.ts";
import { PlanReach, writeChunkSquares } from "./plan-reach.ts";
import {
  BandTable,
  EXACT_BODY,
  EXACT_NONE,
  TrackBands,
  type BandPieces,
  type LayingBand,
  type SolidLayer,
  type SupportBand,
  type SupportBandAt,
} from "./track-bands.ts";
import { TrackPlacements, contentOf, type TrackPlacement } from "./track-placements.ts";
import { PlacementEnds } from "./placement-ends.ts";
import { StillOpenEnds, type MovedTrackEnds } from "./moved-track-ends.ts";
import { PlacementBands, type PlacementBand } from "./placement-bands.ts";
import { SupportReach } from "./support-reach.ts";
import { LevelVerdicts, type LevelVerdict } from "./level-verdicts.ts";
import { heightText, type LabelView } from "./size-labels.ts";
import type { TallestTrain } from "../trains/tallest-train.ts";
import { TrackPieceSet, type Lever } from "./track-pieces.ts";
import {
  TrackExtension,
  type DescentRun,
  type ExtensionJoin,
  type ExtensionRun,
  type ExtensionSite,
  type PieceFit,
} from "./track-extension.ts";
import { LoopCloser, type LoopCloserSite, type LoopClosure } from "./loop-closer.ts";
import {
  piecePose,
  pieceRelativePose,
  turnableRun,
  type PiecePose,
  type RunOffset,
  type TurnableRun,
} from "./group-transform.ts";
import {
  NO_FIT_MISS,
  NO_REPLACEMENTS,
  SmartRun,
  levelThrough,
  replacementsBefore,
  type NoFit,
  type Replacements,
  type SmartFit,
} from "./smart-run.ts";
import { SolveSamples, type TrackSolveStats } from "./solve-samples.ts";
import { SeamClearRuns } from "./seam-runs.ts";
const NO_PLAN_FOUND = new Int32Array(0);
const FITS_TABLES = 0;
const OVERHANGS = 1;
const CROSSES_SEAM = 2;
import { TRACK_REASON, type TrackBlock, type TrackReasonCode } from "./track-reasons.ts";
import { railHeadWidths, railPartAt, type RailHeadSource } from "./rail-heads.ts";
import { MixedRails, mixedRailText } from "./mixed-rails.ts";
import { trackPieceName, trackSystemName } from "./track-names.ts";
import { RESTS_ON_TABLE_Y_PLATES } from "./cursor-pick.ts";
import { trackPieceSize } from "./track-piece-size.ts";
import { trackPieceSubject } from "../outcomes/reason-subjects.ts";
import type { ItemSize } from "./size-labels.ts";
import { BuilderPaint, UNPAINTED_INDEX } from "../contributors/builder-paint.ts";
import { sharedGroup, sharedOwner, TrackOwners } from "./track-owners.ts";

export type {
  ClosureState,
  DragRefusal,
  DragTargetView,
  JoinWithheld,
  TrackDragView,
  TrackRefusal,
} from "./track-drag.ts";
export type { TrackBlock } from "./track-reasons.ts";

export interface TrackSystemView {
  readonly system: string;
  readonly status: PoseStatus;
  readonly straight: KitPart;
  readonly curve: KitPart | null;
}

const BRUSH_COLOR_MARK = "@";

type PieceFrame = Pick<PlacementPose, "x" | "z" | "rot" | "yPlates">;

const ORIGIN_FRAME: PieceFrame = { x: 0, z: 0, rot: 0, yPlates: 0 };

export function brushVariantKey(brush: string, color: number): string {
  return `${brush}${BRUSH_COLOR_MARK}${color}`;
}

export function toolKeyOf({ key, id, system, color }: TrackBrushView): string | null {
  if (system === null) return null;
  return key === id || color === null ? system : `${system}${BRUSH_COLOR_MARK}${color}`;
}

export function systemOfTool(tool: string): string {
  const mark = tool.indexOf(BRUSH_COLOR_MARK);
  return mark < 0 ? tool : tool.slice(0, mark);
}

export interface TrackBrushView {
  readonly key: string;
  readonly id: TrackBrushId;
  readonly name: string;
  readonly variants: number;
  readonly aliases: ReadonlyArray<string>;
  readonly color: number | null;
  readonly system: string | null;
  readonly pieces: ReadonlyArray<number>;
  readonly thirdParty: ThirdPartyProvenance | null;
}

interface SystemKit extends TrackSystemView {
  readonly members: ReadonlySet<string>;
  readonly kit: DrawingKit;
  readonly outlines: KitOutlines;
  readonly router: StrokeRouter;
  readonly closures: FieldClosures;
  readonly railTopLdu: number;
}
const HEADING_RADIANS = (2 * Math.PI) / ZETA16_ORDER;
const HALF_STEP_RADIANS = HEADING_RADIANS / 2;

function heightsBefore(heights: RunHeights, count: number): RunHeights {
  const last = count - 1;
  return {
    yPlates: heights.yPlates.slice(0, count),
    rise: heights.rise.slice(0, count),
    endPlates:
      last < 0
        ? (heights.yPlates[0] ?? heights.endPlates) + Math.min(0, heights.rise[0] ?? 0)
        : (heights.yPlates[last] ?? 0) + (heights.rise[last] ?? 0),
  };
}

function trackWidthLdu(system: SystemKit): number {
  const box = system.straight.footprints;
  return Math.min((box[2] ?? 0) - (box[0] ?? 0), (box[3] ?? 0) - (box[1] ?? 0));
}

type EndFace = TrackInterlock["faces"][number];

function endFaceWidthLdu(face: EndFace): number | null {
  let least: ExactRational | null = null;
  let most: ExactRational | null = null;
  for (const corners of face) {
    for (const [acrossText] of corners) {
      const across = parseExactRational(acrossText);
      if (least === null || compareExactRational(across, least) < 0) least = across;
      if (most === null || compareExactRational(across, most) > 0) most = across;
    }
  }
  return least === null || most === null
    ? null
    : exactRationalToFloat64(subtractExactRational(most, least));
}

function endFaceWidths(interlock: TrackInterlock | undefined): ReadonlyMap<string, number> {
  const widths = new Map<string, number>();
  if (interlock === undefined) return widths;
  const faceWidths = interlock.faces.map(endFaceWidthLdu);
  for (const { system, face } of interlock.ends) {
    const width = faceWidths[face] ?? null;
    if (width === null) continue;
    widths.set(system, Math.min(widths.get(system) ?? width, width));
  }
  return widths;
}

function connectorFaceWidths(piece: TrackPiece): ReadonlyArray<number | null> {
  return piece.connectors.map(({ endFace }) =>
    endFace === undefined
      ? null
      : exactRationalToFloat64(
          subtractExactRational(parseExactRational(endFace.to), parseExactRational(endFace.from)),
        ),
  );
}
export const END_PICK_FLOOR_LDU = 3 * STUD_LDU;
const JOINED_END_SLACK_LDU = STUD_LDU;
const ENTRY_SPAN_LDU = 4 * STUD_LDU;
const NAMED_UNALLOWED_PIECES = 3;
const HEADING_COS = Float64Array.from({ length: ZETA16_ORDER }, (_, heading) =>
  Math.cos(heading * HEADING_RADIANS),
);
const HEADING_SIN = Float64Array.from({ length: ZETA16_ORDER }, (_, heading) =>
  Math.sin(heading * HEADING_RADIANS),
);
const GROUND_PLATES = 0;
const STROKE_FRAME: KernelModelAt = { x: 0, z: 0, plates: 0, rot: 0 };
const SAME_SPOT = 0;
const OFF_QUARTER = 1;
const AHEAD = 2;
const TURNED_ROUND = 3;

export interface TrackFitMiss {
  readonly reasons: ReadonlyArray<Reason>;
  readonly fit: LatticePose | null;
}

function missRank(miss: KernelEndFit): number {
  if (miss.turn !== 0) return OFF_QUARTER;
  if (miss.along === 0 && miss.aside === 0 && !miss.skewed) return SAME_SPOT;
  if (miss.quarter !== 0) return TURNED_ROUND;
  return AHEAD;
}

function missReasons(miss: KernelEndFit, subjects: Subject[]): Reason[] {
  const reasons: Reason[] = [];
  const say = (code: TrackReasonCode, count: number): void => {
    reasons.push({ code, subjects, count });
  };
  if (miss.turn !== 0) {
    say(TRACK_REASON.endTurned, Math.abs(miss.turn));
    if (miss.rise > 0) say(TRACK_REASON.endHigher, miss.rise);
    if (miss.rise < 0) say(TRACK_REASON.endLower, -miss.rise);
    return reasons;
  }
  if (miss.quarter !== 0) say(TRACK_REASON.endQuarter, Math.abs(miss.quarter));
  if (miss.rise > 0) say(TRACK_REASON.endHigher, miss.rise);
  if (miss.rise < 0) say(TRACK_REASON.endLower, -miss.rise);
  if (miss.skewed) reasons.push({ code: TRACK_REASON.endSkewed, subjects });
  if (miss.along > 0) say(TRACK_REASON.endShort, miss.along);
  if (miss.along < 0) say(TRACK_REASON.endPast, -miss.along);
  if (miss.aside > 0) say(TRACK_REASON.endRight, miss.aside);
  if (miss.aside < 0) say(TRACK_REASON.endLeft, -miss.aside);
  return reasons;
}

const HELD_LEVEL: LevelVerdict = { held: true };
const RAMP_HIGH_END = 1;
const NO_REPLACED: ReadonlySet<number> = new Set();

export interface MixedRailPiece {
  readonly catalogIndex: number;
  readonly placement: Pose16;
  readonly plates: number;
  readonly rise: number;
}

interface MixedRailSet {
  readonly pieces: ReadonlyArray<MixedRailPiece>;
  readonly ends: ReadonlyArray<Pose16>;
  readonly endPlates: Int16Array;
  readonly partner: Int32Array;
  readonly start: Int32Array;
  readonly owner: Int32Array;
}
const RAMP_CONNECTORS = 2;
const INT16_MAX = 2 ** 15 - 1;
const DEFAULT_RAMP_PLATES = 1;
const NO_PIECE = -1;
const SUPPORT_KEPT: SupportAfter = { kind: "kept" };
const SUPPORT_PENDING: SupportAfter = { kind: "pending" };
const LEVEL_HELD = 1;
const LEVEL_UNMEASURED = 2;

interface WholeReach {
  readonly version: number;
  readonly support: TrackSupport;
  readonly reach: PlanReach;
}

function builtBand(bands: ReadonlyMap<number, LayingBand>, yPlates: number): LayingBand {
  const band = bands.get(yPlates);
  if (!band) throw new Error(`no support band was built for ${yPlates} plates up`);
  return band;
}
export const RAMP_RATES: ReadonlyArray<number> = [1, 2];
const REFUSED_PIECE_LDRAW_COLOR = 4;
const OVERHANG_PIECE_LDRAW_COLOR = 14;
const FITTING_PIECE_LDRAW_COLOR = 10;
const LIFTED_PIECE_LDRAW_COLOR = 26;
const LIFTED_MARK_LIFT_LDU = 0.5;
const REPLACED_OUTLINE_LIFT_LDU = 6;
const NO_MISSES: ReadonlyArray<number> = [];
const NO_OPEN_ENDS: ReadonlyArray<number> = [];
const NO_INSERTIONS: ReadonlyArray<ScoredInsertion> = [];
const NO_CUT_INS: ReadonlyArray<TrackInsertion> = [];
const BETWEEN_CANDIDATES = 3;
const REACH_CANDIDATES = 32;
const ENDS_PER_RUN = 2;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const NO_OWNERS: ReadonlySet<number> = new Set();

const HELD_VERDICT_CHECKS = 2 ** 30;
const NO_LIFTS: ReadonlyArray<number> = [];
const NO_MISMATCHES: ReadonlyArray<RailMismatch> = [];
const PIECE_BOX_FLOATS = 6;
const MAX_Y_IN_BOX = 4;
const PLAN_POINT_FLOATS = 2;
const PLAN_BOX_X_ALONG = 0;
const PLAN_BOX_X_ACROSS = 1;
const PLAN_BOX_Z_ALONG = 2;
const PLAN_BOX_Z_ACROSS = 3;
const PLAN_BOX_MIN_X = 4;
const PLAN_BOX_MIN_Z = 5;
const PLAN_BOX_MAX_X = 6;
const PLAN_BOX_MAX_Z = 7;
const PLAN_BOX_FLOATS = 8;

interface SkippedIds {
  readonly moving: ReadonlySet<number>;
  readonly movingOwners: ReadonlySet<number>;
  readonly ids: Int32Array;
  moved: MovedPieceSkips | null;
}

interface HeadingOutline {
  readonly outline: Float64Array;
  readonly box: Float64Array;
}

type SmartRole = "crossing" | "turnout";

interface CarriedRoute {
  readonly matched: RouteEnds;
  readonly carries: RouteEnds;
}

interface SmartRoles {
  readonly crossing: ReadonlyArray<CarriedRoute>;
  readonly turnout: ReadonlyArray<CarriedRoute>;
}

interface SmartPart {
  readonly catalogIndex: number;
  readonly roles: SmartRoles;
}

function routeMatches(route: RouteEnds, ends: InsertionEnds): boolean {
  return (
    (route[0] === ends[0] && route[1] === ends[1]) || (route[0] === ends[1] && route[1] === ends[0])
  );
}

const NO_SMART_FITS: ReadonlyArray<SmartFit> = [];

interface BesideRun {
  readonly pieces: ReadonlyArray<number>;
  readonly sites: ReadonlyArray<KernelBesideSite>;
  readonly offered: ReadonlyArray<SmartPart>;
}

function onLine(line: Pose16, other: Pose16): boolean {
  return (
    normalizeHeading16(line.heading - other.heading) % HALF_TURN_16 === 0 &&
    zeta16Equals(sidewaysOffset(line, other.position), ZETA16_ZERO)
  );
}

function sidewaysOffset(from: Pose16, at: Zeta16): Zeta16 {
  const along = rotateZeta16(subtractZeta16(at, from.position), -from.heading);
  return subtractZeta16(along, conjugateZeta16(along));
}

function midpoint(
  a: { readonly x: number; readonly z: number },
  b: { readonly x: number; readonly z: number },
): { readonly x: number; readonly z: number } {
  return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
}

export interface SmartDragOptions {
  readonly liftRefusal: LiftRefusalOf;
  readonly thirdParty: boolean;
}

const ANY_PIECE_LIFTS: SmartDragOptions = { liftRefusal: () => null, thirdParty: false };
const SMART_SITE_PIECES = 5;
const STROKE_FOUND = 1;
const STROKE_MISSING = 2;
const STROKE_RESET = 3;
const NO_STROKE_DATA: Float64Array<ArrayBuffer> = new Float64Array(0);
const NO_STROKE_ROUTES: ReadonlyArray<{ readonly from: number; readonly to: number }> = [];
let strokeCacheGeneration = 0;

interface ModelHeights {
  readonly ends: Int32Array;
  readonly piecePlates: Int32Array;
}

function matchedPlates(held: ModelHeights | undefined, { ends }: TrackInsertion): number {
  return held?.ends[ends[0] * MODEL_END_WORDS + 2] ?? 0;
}

interface ScoredInsertion {
  readonly insertion: TrackInsertion;
  readonly blocked: boolean;
  readonly hangs: number;
  readonly centreX: number;
  readonly centreZ: number;
  readonly lineX: number;
  readonly lineZ: number;
  readonly acrossX: number;
  readonly acrossZ: number;
  readonly bypass: boolean;
}

function meetsAnotherTrack({ otherRuns, offJointStuds }: TrackInsertion): boolean {
  return otherRuns > 0 || offJointStuds !== null;
}

function bypassFaces(
  { bypass, lineX, lineZ, acrossX, acrossZ }: ScoredInsertion,
  xLdu: number,
  zLdu: number,
): boolean {
  return bypass && (xLdu - lineX) * acrossX + (zLdu - lineZ) * acrossZ > 0;
}

function joinsAnotherRun({ insertion, blocked }: ScoredInsertion): boolean {
  return !blocked && insertion.otherRuns > 0;
}

function sameEnds(a: InsertionEnds | null, b: InsertionEnds | null): boolean {
  return a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1]);
}

function reachToward(heading: number, dx: number, dz: number, aheadReachLdu: number): number {
  const steps = normalizeHeading16(heading);
  const ahead = dx * (HEADING_COS[steps] ?? 0) + dz * (HEADING_SIN[steps] ?? 0);
  return ahead >= 0 ? aheadReachLdu : END_PICK_FLOOR_LDU;
}

function crossingOutlineKey(catalogIndex: number, pose: Pose16): string {
  return `${catalogIndex}:${pose.heading}:${pose.position.join(",")}`;
}

export type BrushColor =
  | { readonly offered: true; readonly color: number | null }
  | { readonly offered: false };

export interface KitPart {
  readonly footprints: Float64Array;
  readonly outline: Float64Array;
  readonly meshY: readonly [number, number];
  readonly catalogIndex: number;
  readonly piece: TrackPiece;
  readonly def: TrackPieceDef;
  readonly partIndex: number;
  readonly color: number;
  readonly yLdu: number;
}

interface CrossingShape {
  readonly planOutline: ReadonlyArray<OutlineRing>;
  readonly bedLdu: number;
  readonly system: string;
}

export interface LaidTrackPose {
  readonly partId: string;
  readonly color: number;
  readonly layer: number;
  readonly pose: Pose16;
  readonly frame: readonly [number, number];
  readonly frameHalfSteps: number;
  readonly y: number;
  readonly shear: {
    readonly low: Pose16;
    readonly high: Pose16;
    readonly risePlates: number;
  } | null;
}

export interface PlacedTrackPiece {
  readonly placement: number;
  readonly outline: PlacedOutline;
  readonly bedLdu: number;
  readonly system: string;
}

interface Seated {
  readonly key: string;
  readonly box: WorldBox;
  readonly seat: SeatAt;
}

export interface SeatPiece extends Seated {
  readonly placement: number;
  readonly joints: ReadonlyArray<number>;
  readonly carriers: ReadonlyArray<TrackOwner>;
}

interface CachedSeat {
  readonly support: TrackSupport;
  readonly seat: Seated | null;
}

interface SeatList {
  readonly graph: TrackGraph;
  readonly support: TrackSupport;
  readonly pieces: ReadonlyArray<SeatPiece>;
}

export const NO_SEAT_PIECES: ReadonlyArray<SeatPiece> = [];
const NO_JOINTS: ReadonlyArray<number> = [];
const NO_SEAT_CARRIERS: ReadonlyArray<TrackOwner> = [];
const NOT_SEATED = -1;

const NO_JOINS: ReadonlyArray<number> = [];

interface ModelBlock {
  field: DragField | null;
  id: number;
  studs: boolean;
}
const NO_POSES: ReadonlyArray<Pose16> = [];

interface HeldScene {
  readonly bands: ReadonlyArray<readonly [number, number]>;
  readonly support: TrackSupport | null;
  readonly pieces: ReadonlyArray<TrackPiece>;
  readonly layers: ReadonlyArray<SolidLayer>;
  readonly studs: ReadonlyArray<StudLayer>;
}

const RECT_OUTLINE_FLOATS = 8;
const TRACK_BLOCK: TrackBlock = { code: TRACK_REASON.crossesPiece, subjects: [] };
const DESCENT_LOOPS_BLOCK: TrackBlock = { code: TRACK_REASON.crossesRun, subjects: [] };
const NO_STUD_SHAPE = -1;
const HELD_PIECE_WORDS = 13;
const UNIT_X = Float64Array.of(1, 0);
const NO_OFFSET = new Float64Array(2);
const NO_ORIGINS = new Float64Array(0);
const NO_RINGS: ReadonlyArray<Float64Array> = [];
const PLACEMENT_OWNERS: Pick<DragField, "pieceOwner"> = {
  pieceOwner: (placement) => placement ?? NO_OBSTACLE,
};

interface PieceSurface {
  readonly surfaceLdu: number;
  readonly body: ReadonlyArray<Float64Array>;
  readonly raised: ReadonlyArray<Float64Array>;
  readonly raisedHull: Float64Array | null;
}

interface FramedSurface {
  readonly body: ReadonlyArray<Float64Array>;
  readonly raised: ReadonlyArray<Float64Array>;
  readonly raisedHull: Float64Array | null;
}

export interface LatticeStudSet {
  readonly kind: "studs";
  readonly key: string;
  readonly table: ConnectorTable;
  readonly box: WorldBox;
}

function laidPieceKey(entry: TrackPlacement): string {
  return `${entry.piece}:${entry.pose.position.join(",")}:${entry.pose.heading}:${entry.yPlates}`;
}

interface CachedStudSet {
  readonly support: TrackSupport;
  readonly set: LatticeStudSet | null;
}

const NO_UNREADABLE: ReadonlyArray<string> = [];
const ORIGIN_COORDINATES = 3;

interface StudLayer {
  readonly bottomLdu: number;
  readonly topLdu: number;
  readonly clearance: TrackClearance;
  readonly placement: number[];
  readonly x16: number[];
  readonly z16: number[];
  readonly shape: number[];
  readonly code: number[];
  readonly size: number[];
  cells: BoxCells | null;
}

interface StudLayerBand {
  layers: ReadonlyArray<StudLayer>;
  readonly groups: Map<string, StudLayer>;
  readonly entries: TrackPlacement[];
  surfaces: Float64Array;
  bottoms: Float64Array;
  tops: Float64Array;
  readonly support: TrackSupport | null;
  readonly pieces: ReadonlyArray<TrackPiece>;
}

function ringsInLdu(rings: ReadonlyArray<ReadonlyArray<PlanPoint>>): Float64Array[] {
  return rings.map((ring) =>
    Float64Array.from(
      ring.flatMap(([x, z]) => [x / OUTLINE_UNITS_PER_LDU, z / OUTLINE_UNITS_PER_LDU]),
    ),
  );
}

function pieceSurface(
  shape: TrackShape,
  surface: TrackStudSurface,
  underside: number,
): PieceSurface {
  const raised = ringsInLdu(surface.above);
  const points = Float64Array.from(raised.flatMap((ring) => Array.from(ring)));
  return {
    surfaceLdu: surface.y - underside,
    body: ringsInLdu(shape.outline),
    raised,
    raisedHull: points.length > 0 ? convexHull(points) : null,
  };
}

const FIRST_OWNER_CAPACITY = 8;
const IMAGINARY_POWER = ZETA16_COEFFICIENT_COUNT / 2;

function writeRectOutline(out: Float64Array, rects: Float64Array, at: number): void {
  const minX = rects[at] ?? 0;
  const minZ = rects[at + 1] ?? 0;
  const maxX = rects[at + 2] ?? 0;
  const maxZ = rects[at + 3] ?? 0;
  out[0] = minX;
  out[1] = minZ;
  out[2] = maxX;
  out[3] = minZ;
  out[4] = maxX;
  out[5] = maxZ;
  out[6] = minX;
  out[7] = maxZ;
}

function fieldBoxes({ clearance }: DragField): Float64Array {
  const boxes = new Float64Array(clearance.count * OUTLINE_BOX_FLOATS);
  for (let id = 0; id < clearance.count; id++) {
    outlineBox(clearance.outlineAt(id), boxes, id * OUTLINE_BOX_FLOATS);
  }
  return boxes;
}

function studCells(layer: StudLayer): BoxCells {
  const count = layer.placement.length;
  const boxes = new Float64Array(count * OUTLINE_BOX_FLOATS);
  for (let s = 0; s < count; s++) {
    const x = (layer.x16[s] ?? 0) / SIXTEENTHS_PER_LDU;
    const z = (layer.z16[s] ?? 0) / SIXTEENTHS_PER_LDU;
    const size = layer.size[s] ?? 0;
    const at = s * OUTLINE_BOX_FLOATS;
    boxes[at] = x - size;
    boxes[at + 1] = z - size;
    boxes[at + 2] = x + size;
    boxes[at + 3] = z + size;
  }
  return new BoxCells(boxes);
}

class OwnerList {
  ids = new Int32Array(FIRST_OWNER_CAPACITY).fill(NO_OBSTACLE);
  count = 0;

  clear(): void {
    this.ids.fill(NO_OBSTACLE, 0, this.count);
    this.count = 0;
  }

  has(owner: number): boolean {
    for (let k = 0; k < this.count; k++) if (this.ids[k] === owner) return true;
    return false;
  }

  add(owner: number): void {
    if (this.has(owner)) return;
    if (this.count === this.ids.length) {
      const grown = new Int32Array(2 * this.ids.length).fill(NO_OBSTACLE);
      grown.set(this.ids);
      this.ids = grown;
    }
    this.ids[this.count++] = owner;
  }

  copy(from: OwnerList): void {
    this.clear();
    for (let k = 0; k < from.count; k++) this.add(from.ids[k] ?? NO_OBSTACLE);
  }

  take(owners: ArrayLike<number>): void {
    this.clear();
    if (owners.length > this.ids.length) {
      this.ids = new Int32Array(Math.max(owners.length, 2 * this.ids.length)).fill(NO_OBSTACLE);
    }
    this.ids.set(owners);
    this.count = owners.length;
  }
}

function shiftInNumbers(held: Readonly<HeldTrackPose>): boolean {
  return (
    Math.abs(held.xStuds) <= ZETA16_EXACT_NUMBER_BOUND &&
    Math.abs(held.zStuds) <= ZETA16_EXACT_NUMBER_BOUND
  );
}

function shiftedPosition(position: Zeta16, held: Readonly<HeldTrackPose>): Zeta16 {
  return addZeta16(
    position,
    zeta16([BigInt(held.xStuds), 0n, 0n, 0n, BigInt(held.zStuds), 0n, 0n, 0n]),
  );
}

function sameShiftedCoefficients(
  placed: Float64Array,
  placedAt: number,
  held: Float64Array,
  heldAt: number,
  xStuds: number,
  zStuds: number,
): boolean {
  for (let power = 0; power < ZETA16_COEFFICIENT_COUNT; power++) {
    const shift = power === 0 ? xStuds : power === IMAGINARY_POWER ? zStuds : 0;
    if (placed[placedAt + power] !== (held[heldAt + power] ?? 0) + shift) return false;
  }
  return true;
}

export interface RaisedPiece {
  readonly index: number;
  readonly catalogIndex: number;
  readonly placement: Pose16;
  readonly yPlates: number;
}

export interface RampEndRest {
  readonly indices: ReadonlyArray<number>;
  readonly catalogIndices: ReadonlyArray<number>;
  readonly yPlates: number;
  readonly antiStuds: Int32Array;
  readonly heldAntiStuds: Int32Array;
  readonly rows: ReadonlyArray<Int32Array>;
  readonly points: ReadonlyArray<Float64Array>;
  readonly restPoints: Float64Array;
  readonly poses: ReadonlyArray<Pose16>;
  readonly ends: ReadonlyArray<number>;
  readonly xLdu: number;
  readonly zLdu: number;
}

interface RampEndDraft {
  readonly indices: number[];
  readonly catalogIndices: number[];
  readonly held: Int32Array[];
  readonly rows: Int32Array[];
  readonly points: Float64Array[];
  readonly poses: Pose16[];
  readonly ends: number[];
  readonly yPlates: number;
  readonly xLdu: number;
  readonly zLdu: number;
}

export type StudSeatProbe = (cellX: number, cellZ: number, baseLdu: number) => boolean;
export type StudTakeProbe = (x16: number, z16: number, y16: number, maleShape: number) => boolean;

interface RampEndRow {
  readonly piece: number;
  readonly baseLdu: number;
  readonly cells: Int32Array;
}

function endKeyOf(pose: Pose16, yPlates: number): string {
  return `${pose.position.join(",")}@${yPlates}`;
}

function endsAtPointOf(ends: ReadonlyArray<TrackEnd>): Int32Array {
  const ring = new Int32Array(ends.length);
  const first = new Map<string, number>();
  ends.forEach((end, index) => {
    const key = endKeyOf(end.pose, end.yPlates);
    const head = first.get(key);
    if (head === undefined) {
      first.set(key, index);
      ring[index] = index;
      return;
    }
    ring[index] = ring[head] ?? head;
    ring[head] = index;
  });
  return ring;
}

function joinedCells(lists: ReadonlyArray<Int32Array>): Int32Array {
  return Int32Array.from(lists.flatMap((cells) => Array.from(cells)));
}

function joinedPoints(lists: ReadonlyArray<Float64Array>): Float64Array {
  return Float64Array.from(lists.flatMap((points) => Array.from(points)));
}

interface RunHeightsResult {
  readonly kind: "heights" | "too-steep";
  readonly heights: RunHeights;
}

interface RaisedBlock {
  readonly at: number;
  readonly block: TrackBlock;
}

export interface LiftedPiece {
  readonly piece: number;
  readonly pose: PiecePose;
  readonly frame?: TrackFrame;
  readonly yPlates: number;
  readonly rise: number;
  readonly color: number | null;
}

export type ModelMeets = (
  owner: number,
  part: KitPart,
  xStuds: number,
  zStuds: number,
  heading: number,
  yPlates: number,
) => boolean;

export type HeldMeets = (
  part: KitPart,
  xStuds: number,
  zStuds: number,
  heading: number,
  yPlates: number,
) => boolean;

export type SolidRects = (
  bottomLdu: number,
  topLdu: number,
) => { readonly rects: Float64Array; readonly floats: number };

export interface SupportPart {
  readonly catalogIndex: number;
  readonly partIndex: number;
}

export interface UnsupportedPiece {
  readonly piece: number;
  readonly block: TrackBlock | null;
  readonly tilted: boolean;
}

export interface TrackSupportVerdicts {
  readonly unsupported: ReadonlyArray<UnsupportedPiece>;
  readonly unmeasured: ReadonlyArray<number>;
}

export type SupportBandFor = (range: readonly [number, number], reach: Float64Array) => SupportBand;

export type SupportAfter =
  | { readonly kind: "kept" }
  | { readonly kind: "lost"; readonly piece: number }
  | { readonly kind: "pending" };

export interface DragOutcome {
  readonly change: TrackChange;
  readonly goal: Pose16 | null;
  readonly end: Pose16 | null;
  readonly smartSkip: SmartSkip | null;
  readonly mismatched: ReadonlyArray<RailMismatch>;
  readonly refusal: DragRefusal | null;
  readonly blocked: TrackBlock | null;
  readonly withheld: JoinWithheld | null;
  readonly noFit: NoFit | null;
  readonly fitMiss: ReadonlyArray<Reason>;
}

const NOTHING_LAID: DragOutcome = {
  change: NO_TRACK_CHANGE,
  goal: null,
  end: null,
  smartSkip: null,
  mismatched: NO_MISMATCHES,
  refusal: null,
  blocked: null,
  withheld: null,
  noFit: null,
  fitMiss: NO_FIT_MISS,
};

export interface ExtensionPlan {
  readonly run: ExtensionRun;
  readonly change: TrackChange;
  readonly goal: Pose16 | null;
  readonly end: Pose16;
  readonly mismatched: ReadonlyArray<RailMismatch>;
}

export interface LoopPlan {
  readonly closure: LoopClosure;
  readonly change: TrackChange;
  readonly mismatched: ReadonlyArray<RailMismatch>;
}

export interface LoopPartCount {
  readonly part: string;
  readonly title: string;
  readonly count: number;
}

export interface LoopClosureView {
  readonly key: string;
  readonly from: TrackEndView;
  readonly to: TrackEndView;
  readonly gapLdu: number;
  readonly pieces: number;
  readonly parts: ReadonlyArray<LoopPartCount>;
  readonly mixedRails: string | null;
}

export interface TrackLoopsView {
  readonly closures: ReadonlyArray<LoopClosureView>;
  readonly checked: number;
  readonly pairs: number | null;
  readonly waiting: number;
  readonly previewed: string | null;
}

interface PreviewRun {
  readonly start: Pose16;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly refused: TrackMove | null;
  readonly heights: RunHeights;
  readonly lifts: ReadonlyArray<number>;
  readonly fitGhost?: { readonly fit: SmartFit; readonly yPlates: number } | null;
}

interface DragRun extends PreviewRun {
  readonly route: DragRoute;
  readonly refusal: DragRefusal | null;
  readonly blocked: TrackBlock | null;
  readonly replaces: Replacements;
  readonly strokeMiss: ReadonlyArray<Reason>;
}

interface RunRails {
  readonly start: Pose16;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly heights: RunHeights;
}

const namesPart = (join: RailMismatch): boolean => join.part !== "";

export interface TrackPreviewSupport {
  readonly unsupported: number;
  readonly block: TrackBlock | null;
  readonly piers: number;
}

export interface LowClearance {
  readonly piece: number;
  readonly needPlates: number;
  readonly hasPlates: number;
  readonly train: TallestTrain;
}

export interface HeadroomSpans {
  readonly missing: ReadonlyArray<number>;
  readonly outlines: ReadonlyArray<Float64Array | null>;
  readonly raised: Int32Array;
  readonly bottom: Float64Array;
  readonly top: Float64Array;
  readonly railTop: Float64Array;
  readonly unverified: ReadonlyArray<boolean>;
  readonly ramps: Uint8Array;
}

interface OverUnderCrossing {
  readonly upper: number;
  readonly lower: number;
  readonly gapLdu: number;
  readonly x: number;
  readonly z: number;
}

export interface TrackFootprint {
  readonly key: { readonly chunkKey: number; readonly slot: number };
  readonly ref: string;
  readonly label: string;
  readonly box: WorldBox;
}

export interface TrackOwner {
  readonly id: number;
  readonly handle: {
    readonly chunkKey: number;
    readonly slot: number;
    readonly x: number;
    readonly z: number;
    readonly layer?: number;
    readonly name: string | null;
  };
  readonly placeable: { readonly label: string };
  readonly box: WorldBox;
}

export interface WorldTrackNetwork {
  refs(ends: ReadonlyArray<NetworkEndRef>): Pick<TrackNetworkIndex, "partner" | "pointHolders">;
  syncLaid(members: ReadonlyArray<NetworkMember>): void;
  carrierOwner(carrier: number): number | undefined;
}

const TOPS_MIRRORS = new WeakMap<ResumableClearClosure, (tops: TrackClearance) => number>();

export function withTopsMirror<E extends ResumableClearClosure>(
  engine: E,
  mirror: (tops: TrackClearance) => number,
): E {
  TOPS_MIRRORS.set(engine, mirror);
  return engine;
}

export type TrackEngine = LayoutTrackEngine;

export interface TrackQueries extends NetworkAmongKernel {
  trackEngine(): LayoutTrackEngine;
  trackStuddedRest(
    studlessTops: number,
    outline: Float64Array,
    studCells: Uint32Array,
    studs: number,
  ): boolean;
  trackLadder(ladder: KernelLadder): ReadonlyArray<KernelLaidPiece>;
  trackFitMiss(
    anchor: KernelZetaPose,
    entry: KernelZetaPose,
    straightStuds: number,
  ): KernelFitMiss | null;
}

const NOT_IN_COMBINED = -1;

interface SettledJoints {
  readonly graph: TrackGraph;
  readonly ends: ReadonlyArray<PieceEnds>;
}

function keptJoints(
  settled: SettledJoints | null,
  ends: ReadonlyArray<PieceEnds>,
): Pick<TrackNetworkIndex, "partner" | "pointHolders"> {
  const before = new Map(settled?.ends.map((piece, placement) => [piece, placement]));
  const now = new Map(ends.map((piece, placement) => [piece, placement]));
  return {
    partner: (owner, placement, connector) => {
      const piece = ends[placement];
      const stood = piece && before.get(piece);
      if (!settled || stood === undefined) return null;
      const { endStart, endPartner, endPlacement, endConnector } = settled.graph;
      const across = endPartner[(endStart[stood] ?? 0) + connector] ?? NO_END;
      if (across === NO_END) return null;
      const partner = settled.ends[endPlacement[across] ?? 0];
      const stands = partner && now.get(partner);
      return stands === undefined ? null : { owner, piece: stands, end: endConnector[across] ?? 0 };
    },
    pointHolders: () => [],
  };
}

type CarriedRange = readonly [number, number];

export interface CarriedJoins {
  readonly ends: number;
  readonly joins: number;
  readonly partners: ReadonlyArray<number>;
  readonly laidTrack: boolean;
}

export interface TrackCarrier {
  readonly model: TrackOwner;
  readonly layer: number;
  readonly held: number;
  readonly unverified: ReadonlyArray<TrackPartCount>;
  readonly unidentified: ReadonlyArray<TrackPartCount>;
}

export interface PlayTrack {
  readonly layout: TrackLayout;
  readonly graph: TrackGraph;
  readonly pieces: ReadonlyArray<TrackPiece>;
  readonly railPart: string;
  readonly railTopY: number;
  readonly pieceRailTops: ReadonlyArray<number>;
  readonly halfWidthLdu: number;
  readonly railHeads: CompilerVehicles["railHeads"];
}

export type DrawnTrack = Omit<PlayTrack, "railHeads">;

export interface TrackEndView {
  readonly xLdu: number;
  readonly yPlates: number;
  readonly zLdu: number;
  readonly heading: number;
  readonly headingRadians: number;
}

export interface TrackJoinView {
  readonly xLdu: number;
  readonly zLdu: number;
  readonly yPlates: number;
  readonly headingRadians: number;
  readonly widthLdu: number | null;
  readonly placements: readonly [number, number];
}

export interface TrackRouteView {
  readonly from: TrackEndView;
  readonly to: TrackEndView;
}

export interface SnapJoint {
  readonly end: number;
  readonly connector: number;
  readonly placement: Pose16;
  readonly yPlates: number;
  readonly atCursor: boolean;
}

export interface OuterLoopHeld {
  readonly arrangement: TrackArrangement | null;
  readonly apart: number;
  readonly refusal: OuterLoopRefusal | null;
}

export type OuterLoopRefusal = "wont-close" | "no-spacing" | "uneven-side" | "off-lattice";

const OUTER_LOOP_NONE = 0;
const OUTER_LOOP_WONT_CLOSE = -182;
const OUTER_LOOP_NO_SPACING = -183;
const OUTER_LOOP_UNEVEN_SIDE = -184;
const OUTER_LOOP_OFF_LATTICE = -185;
const NO_OUTER_LOOPS: ReadonlyArray<OuterLoopHeld | null> = [];
const OUTER_WONT_CLOSE: OuterLoopHeld = { arrangement: null, apart: 0, refusal: "wont-close" };
const OUTER_NO_SPACING: OuterLoopHeld = { arrangement: null, apart: 0, refusal: "no-spacing" };
const OUTER_UNEVEN_SIDE: OuterLoopHeld = { arrangement: null, apart: 0, refusal: "uneven-side" };
const OUTER_OFF_LATTICE: OuterLoopHeld = { arrangement: null, apart: 0, refusal: "off-lattice" };

function refusedOuter(code: number): OuterLoopHeld {
  switch (code) {
    case OUTER_LOOP_NO_SPACING:
      return OUTER_NO_SPACING;
    case OUTER_LOOP_UNEVEN_SIDE:
      return OUTER_UNEVEN_SIDE;
    case OUTER_LOOP_OFF_LATTICE:
      return OUTER_OFF_LATTICE;
    default:
      return OUTER_WONT_CLOSE;
  }
}

export interface PieceSnap {
  readonly placement: Pose16;
  readonly yPlates: number;
  readonly end: number | null;
  readonly joinedAt: Pose16 | null;
  readonly connector: number;
  readonly joins: number;
  readonly misses: ReadonlyArray<number>;
  readonly replaces: ReadonlySet<number>;
  readonly ends: InsertionEnds | null;
  readonly offJointStuds: number | null;
  readonly lineUnmet: boolean;
  readonly newOpenEnds: number;
  readonly shortfall: HeldShortfall | null;
  readonly hangs: number;
}

export type HeldShortfall =
  | { readonly kind: "short"; readonly straightStuds: number }
  | { readonly kind: "beside" }
  | { readonly kind: "curved" }
  | { readonly kind: "ramp" };

const BESIDE_SHORTFALL: HeldShortfall = { kind: "beside" };
const CURVED_SHORTFALL: HeldShortfall = { kind: "curved" };
const RAMP_SHORTFALL: HeldShortfall = { kind: "ramp" };

export type PieceSwap =
  | { readonly kind: "swap"; readonly before: TrackPieceAt; readonly after: TrackPieceAt }
  | { readonly kind: "unmatched"; readonly before: TrackPieceAt }
  | { readonly kind: "kept"; readonly before: TrackPieceAt; readonly block: TrackBlock };

export interface SwitchThrow {
  readonly change: TrackChange;
  readonly lever: Lever;
}

export interface SwitchSwap {
  readonly change: TrackChange;
  readonly label: string;
  readonly block: TrackBlock | null;
}

export interface TrackPieceHit {
  placement: number;
  distance: number;
}

export interface LaidPieceView {
  readonly piece: string;
  readonly label: string;
  readonly xLdu: number;
  readonly zLdu: number;
  readonly yPlates: number;
  readonly heading: number;
  readonly chunkKey: number;
  readonly box: WorldBox;
  readonly lever: Lever | null;
  readonly otherHand: string | null;
  readonly size: ItemSize;
}

const RAY_ORIGIN_X = 0;
const RAY_ORIGIN_Y = 1;
const RAY_ORIGIN_Z = 2;
const RAY_DIRECTION_X = 3;
const RAY_DIRECTION_Y = 4;
const RAY_DIRECTION_Z = 5;

export interface SwitchLeverView {
  readonly placement: number;
  readonly element: string;
  readonly lever: Lever;
  readonly xLdu: number;
  readonly zLdu: number;
}

export interface TrackBomLine {
  readonly piece: string;
  readonly title: string;
  readonly count: number;
}

export interface PreviewGhost {
  readonly instances: ChunkInstances;
  readonly glyphs: GhostGlyphs;
  readonly x: number;
  readonly z: number;
  readonly overhangs: number;
  readonly seams: number;
  readonly fitCopy: boolean;
  readonly room: TrackRoom;
}

const NO_ROOM: TrackRoom = {
  pieces: 0,
  branching: false,
  labelled: false,
  wideLdu: 0,
  deepLdu: 0,
  fit: "unplanned",
  tableWideLdu: 0,
  tableDeepLdu: 0,
  tables: 0,
};

export type TrackRoomFit = "unplanned" | "fits" | "offHere" | "turned" | "tooBig";

export interface TrackRoom {
  readonly pieces: number;
  readonly branching: boolean;
  readonly labelled: boolean;
  readonly wideLdu: number;
  readonly deepLdu: number;
  readonly fit: TrackRoomFit;
  readonly tableWideLdu: number;
  readonly tableDeepLdu: number;
  readonly tables: number;
}

const ROOM_FITS: ReadonlyArray<TrackRoomFit> = ["unplanned", "fits", "offHere", "turned", "tooBig"];

export function trackRoomOf(
  kernel: Pick<TrackEngine, "trackPlanRoom">,
  found: Int32Array,
  pieces: number,
  sizes: Float64Array,
  known: TrackRoom | null,
): TrackRoom {
  if (pieces === 0) return NO_ROOM;
  kernel.trackPlanRoom(pieces, sizes);
  const fit = ROOM_FITS[found[pieces] ?? PLAN_ROOM_UNPLANNED] ?? "unplanned";
  const branching = found[pieces + PLAN_ROOM_BRANCHING] === 1;
  if (
    known !== null &&
    !known.labelled &&
    known.pieces === pieces &&
    known.branching === branching &&
    known.fit === fit &&
    known.wideLdu === sizes[PLAN_ROOM_WIDE] &&
    known.deepLdu === sizes[PLAN_ROOM_DEEP] &&
    known.tableWideLdu === sizes[PLAN_ROOM_TABLE_WIDE] &&
    known.tableDeepLdu === sizes[PLAN_ROOM_TABLE_DEEP] &&
    known.tables === found[pieces + 1]
  ) {
    return known;
  }
  return {
    pieces,
    branching,
    labelled: false,
    wideLdu: sizes[PLAN_ROOM_WIDE] ?? 0,
    deepLdu: sizes[PLAN_ROOM_DEEP] ?? 0,
    fit,
    tableWideLdu: sizes[PLAN_ROOM_TABLE_WIDE] ?? 0,
    tableDeepLdu: sizes[PLAN_ROOM_TABLE_DEEP] ?? 0,
    tables: found[pieces + 1] ?? 0,
  };
}

function planVerdict(found: number): number {
  return (
    ((found & (PLAN_TRACK_OVERHANGS | PLAN_TRACK_OFF_TABLES)) !== 0 ? OVERHANGS : 0) |
    ((found & PLAN_TRACK_CROSSES_SEAM) !== 0 ? CROSSES_SEAM : 0)
  );
}

interface GhostSlots {
  readonly partIndex: Uint16Array;
  readonly colorIndex: Uint16Array;
  readonly marks: Uint8Array;
  readonly matrices: Float32Array;
}

function partGlyphs(parts: Uint8Array, studs: Uint8Array): GhostGlyphs {
  return { parts, studs };
}

type LaidRun = ReturnType<typeof layMoves>;

interface LaidRunEnd {
  readonly run: LaidRun;
  readonly endXStuds: number;
  readonly endZStuds: number;
}

interface LaidPreview {
  readonly run: PreviewRun;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly laid: LaidRun;
}

export interface TrackGapView {
  readonly a: TrackEndView;
  readonly b: TrackEndView;
  readonly xStuds: number;
  readonly zStuds: number;
  readonly gapStuds: number;
  readonly aheadStuds: number;
  readonly asideStuds: number;
  readonly headingErrorSteps: number;
  readonly headingErrorDegrees: number;
}

interface Placed {
  readonly part: KitPart;
  readonly placement: Pose16;
  readonly yPlates: number;
  readonly rise: number;
  readonly frame?: TrackFrame;
}

interface FreedEnds {
  readonly graph: TrackGraph;
  readonly moving: ReadonlySet<number>;
  readonly poses: ReadonlyArray<Pose16>;
  readonly plates: ReadonlyArray<number>;
  readonly owners: ReadonlyArray<number>;
  readonly coefficients: Float64Array;
  readonly inNumbers: Uint8Array;
}

interface HeldTurnEnds {
  readonly firstEnd: Int32Array;
  readonly heading: Int32Array;
  readonly coefficients: Float64Array;
  readonly inNumbers: Uint8Array;
  readonly poses: ReadonlyArray<Pose16>;
}

interface RunEnds extends Omit<FreedEnds, "graph" | "moving"> {
  readonly offsets: ReadonlyArray<RunOffset>;
}

interface ShiftedArrangement {
  readonly heading: number;
  readonly offLattice: Float64Array;
  readonly outlines: ReadonlyArray<Float64Array>;
  readonly boxes: ReadonlyArray<Float64Array>;
  readonly connectorStart: Int32Array;
  readonly connectors: Float64Array;
  readonly connectorHeadings: Int32Array;
}

interface JoinableEnds {
  readonly ends: ReadonlyArray<Pose16>;
  readonly graph: TrackGraph;
  readonly field: DragField;
  readonly passable: ReadonlySet<number>;
  readonly coefficients: Float64Array;
  readonly headings: Int32Array;
  readonly plates: Int32Array;
  readonly owners: Int32Array;
}

interface PassableIds {
  readonly field: DragField;
  readonly passable: ReadonlySet<number>;
  readonly ids: ArrayLike<number>;
}

const LATTICE_X_POWER = 0;
const LATTICE_Z_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const SHIFTED_ARRANGEMENTS_KEPT = 32;

function onLatticeAxis(power: number): boolean {
  return power === LATTICE_X_POWER || power === LATTICE_Z_POWER;
}

function sameOffLattice(offLattice: Float64Array, position: Zeta16): boolean {
  for (let power = 0; power < ZETA16_COEFFICIENT_COUNT; power++) {
    if (onLatticeAxis(power)) continue;
    if (offLattice[power] !== Number(position[power] ?? 0n)) return false;
  }
  return true;
}

function sameShiftedEnd(
  connectors: Float64Array,
  connector: number,
  stepX: number,
  stepZ: number,
  ends: Float64Array,
  end: number,
): boolean {
  const a = connector * ZETA16_COEFFICIENT_COUNT;
  const b = end * ZETA16_COEFFICIENT_COUNT;
  for (let power = 0; power < ZETA16_COEFFICIENT_COUNT; power++) {
    const step = power === LATTICE_X_POWER ? stepX : power === LATTICE_Z_POWER ? stepZ : 0;
    if ((connectors[a + power] ?? 0) + step !== ends[b + power]) return false;
  }
  return true;
}

interface MovingBoundary {
  readonly graph: TrackGraph;
  readonly moving: ReadonlySet<number>;
  readonly joins: number;
  readonly openAfter: StillOpenEnds;
  readonly joinedWithin: Uint8Array;
}

function sameStuds(ax: number, az: number, bx: number, bz: number): boolean {
  return ax === bx && az === bz;
}

function latticePose(latticeX: number, latticeZ: number, heading: number): Pose16 {
  return pose16(
    zeta16([BigInt(latticeX / STUD_LDU), 0n, 0n, 0n, BigInt(latticeZ / STUD_LDU), 0n, 0n, 0n]),
    heading,
  );
}

export const TRACK_BLUEPRINTS = [
  "oval",
  "double-oval",
  "passing-siding",
  "crossover",
  "reversing-loop",
  "yard-ladder",
] as const;
export type TrackBlueprint = (typeof TRACK_BLUEPRINTS)[number];
const SMALLEST_BLUEPRINT = 0;
export const MIN_LADDER_SIDINGS = 2;

function centredPlacement({ pieces }: TrackArrangement, free: Pose16): Pose16 {
  const studs = pieces.map(({ placement }) => zeta16ToStuds(placement.position));
  const x = Math.round(
    (Math.min(...studs.map((p) => p.x)) + Math.max(...studs.map((p) => p.x))) / 2,
  );
  const z = Math.round(
    (Math.min(...studs.map((p) => p.z)) + Math.max(...studs.map((p) => p.z))) / 2,
  );
  const centre = zeta16([BigInt(x), 0n, 0n, 0n, BigInt(z), 0n, 0n, 0n]);
  return pose16(subtractZeta16(free.position, rotateZeta16(centre, free.heading)), free.heading);
}

function normalizeConnector(connector: number, count: number): number {
  return ((connector % count) + count) % count;
}

function endView(end: Pose16, frame: TrackFrame, yPlates: number): TrackEndView {
  const studs = zeta16ToStuds(end.position);
  return {
    xLdu: studs.x * STUD_LDU + frame.xLdu,
    yPlates,
    zLdu: studs.z * STUD_LDU + frame.zLdu,
    heading: end.heading,
    headingRadians: end.heading * HEADING_RADIANS,
  };
}

export function thirdPartyRefusal(piece: TrackPiece, provenance: ThirdPartyProvenance): string {
  return `${catalogPartTitle({ id: piece.part, title: piece.title })} is a third-party part from ${provenance.vendor}: turn on third-party parts in this world to lay it.`;
}

interface UnallowedPiece {
  readonly label: string;
  readonly vendor: string;
}

function andList(items: ReadonlyArray<string>): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")} and ${last}`;
}

function firstNamed(labels: ReadonlyArray<string>): string {
  const named = labels.slice(0, NAMED_UNALLOWED_PIECES);
  const more = labels.length - named.length;
  return andList(more > 0 ? [...named, `${more} more`] : named);
}

function vendorsOf(laid: ReadonlyArray<UnallowedPiece>): string {
  return andList([...new Set(laid.map((piece) => piece.vendor))]);
}

function thirdPartyPiecesReason(laid: ReadonlyArray<UnallowedPiece>): string {
  const one = laid.length === 1;
  const pieces = one
    ? "1 piece is a third-party part"
    : `${laid.length} pieces are third-party parts`;
  const titles = firstNamed([...new Set(laid.map((piece) => piece.label))]);
  return `${pieces} from ${vendorsOf(laid)} (${titles}): turn on third-party parts in this world to lay ${one ? "it" : "them"}`;
}

function unallowedThirdPartyText(laid: ReadonlyArray<UnallowedPiece>): string {
  const pieces = firstNamed(laid.map((piece) => piece.label));
  return `doesn't allow third-party parts, but the world lays ${pieces} from ${vendorsOf(laid)}. Set "allowThirdParty": true in ${MANIFEST_FILE} and import the world again`;
}

function pieceSpec(piece: TrackPiece): TrackPieceSpec {
  return { connectors: piece.connectors.map((c) => c.pose), routes: piece.routes };
}

function partForPiece(piece: TrackPiece, parts: ReadonlyArray<PartShapeAsset>): number {
  const index = parts.findIndex((part) => part.id === piece.part);
  if (index < 0) throw new Error(`${piece.id}: track part ${piece.part} is not in the bundle`);
  return index;
}

interface PartTransform {
  readonly x: number;
  readonly z: number;
  readonly c: number;
  readonly s: number;
}

interface PlaneRotation {
  readonly c: number;
  readonly s: number;
}

function partRotation(heading: number, frame: TrackPartFrame): PlaneRotation {
  const { x: cosTheta, z: sinTheta } = zeta16Direction(heading);
  const offset = frame.headingHalfSteps * HALF_STEP_RADIANS;
  const cosHalf = Math.cos(offset);
  const sinHalf = Math.sin(offset);
  return {
    c: cosTheta * cosHalf - sinTheta * sinHalf,
    s: sinTheta * cosHalf + cosTheta * sinHalf,
  };
}

function partTransform(placement: Pose16, frame: TrackPartFrame): PartTransform {
  const studs = zeta16ToStuds(placement.position);
  const { x: cosTheta, z: sinTheta } = zeta16Direction(placement.heading);
  const { c, s } = partRotation(placement.heading, frame);
  return {
    x: studs.x * STUD_LDU + cosTheta * frame.xLdu - sinTheta * frame.zLdu,
    z: studs.z * STUD_LDU + sinTheta * frame.xLdu + cosTheta * frame.zLdu,
    c,
    s,
  };
}

function writeMatrix(
  out: Float32Array,
  slot: number,
  placement: Pose16,
  frame: TrackPartFrame,
  yLdu: number,
  originX: number,
  originZ: number,
  ramp: RampShear | null = null,
): void {
  const { x, z, c, s } = partTransform(placement, frame);
  const gx = ramp?.gx ?? 0;
  const gz = ramp?.gz ?? 0;
  const o = slot * INSTANCE_MATRIX_FLOATS;
  out[o] = c;
  out[o + 1] = 0;
  out[o + 2] = -s;
  out[o + 3] = x - originX;
  out[o + 4] = gx * c + gz * s;
  out[o + 5] = 1;
  out[o + 6] = gz * c - gx * s;
  out[o + 7] = yLdu + (ramp ? gx * (x - ramp.lowX) + gz * (z - ramp.lowZ) : 0);
  out[o + 8] = s;
  out[o + 9] = 0;
  out[o + 10] = c;
  out[o + 11] = z - originZ;
}

export function writePieceSolidMatrix(
  out: Float64Array,
  part: KitPart,
  xStuds: number,
  zStuds: number,
  heading: number,
  yPlates: number,
): void {
  const frame = part.piece.partFrame;
  const { x: cosTheta, z: sinTheta } = zeta16Direction(heading);
  const offset = frame.headingHalfSteps * HALF_STEP_RADIANS;
  const cosHalf = Math.cos(offset);
  const sinHalf = Math.sin(offset);
  const c = cosTheta * cosHalf - sinTheta * sinHalf;
  const s = sinTheta * cosHalf + cosTheta * sinHalf;
  out.fill(0);
  out[0] = c;
  out[2] = -s;
  out[3] = xStuds * STUD_LDU + cosTheta * frame.xLdu - sinTheta * frame.zLdu;
  out[5] = 1;
  out[7] = part.yLdu + yPlates * PLATE_LDU;
  out[8] = s;
  out[10] = c;
  out[11] = zStuds * STUD_LDU + sinTheta * frame.xLdu + cosTheta * frame.zLdu;
}

function partCentre(placed: Placed): { readonly x: number; readonly z: number } {
  const { x, z } = partTransform(placed.placement, placed.part.piece.partFrame);
  return { x: x + (placed.frame?.xLdu ?? 0), z: z + (placed.frame?.zLdu ?? 0) };
}

function kindCounts(kinds: ReadonlyArray<PieceKind>): ReadonlyArray<PieceCount> {
  const counts = new Map<PieceKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

function partCounts(
  parts: ReadonlyArray<Omit<NamedPieceCount, "count">>,
): ReadonlyArray<NamedPieceCount> {
  const counts = new Map<string, NamedPieceCount>();
  for (const { kind, part } of parts) {
    counts.set(part, { kind, part, count: (counts.get(part)?.count ?? 0) + 1 });
  }
  return [...counts.values()];
}

function liftsOf({ pieces }: Replacements): ReadonlyArray<number> {
  return pieces.length === 0 ? NO_LIFTS : [...new Set(pieces)].toSorted((a, b) => a - b);
}

function kitFootprints(piece: TrackPiece, shapes: ReadonlyMap<string, TrackShape>): TrackShape {
  const shape = shapes.get(piece.id);
  if (!shape) throw new Error(`${piece.id}: the bundle has no track shape for it`);
  return shape;
}

function partBox(placed: Placed): WorldBox {
  const { x, z } = partCentre(placed);
  const o = normalizeHeading16(placed.placement.heading) * FOOTPRINT_FLOATS;
  const boxes = placed.part.footprints;
  const [minY, maxY] = placed.part.meshY;
  const low = Math.min(placed.yPlates, placed.yPlates + placed.rise) * PLATE_LDU;
  const high = Math.max(placed.yPlates, placed.yPlates + placed.rise) * PLATE_LDU;
  return {
    minX: x + (boxes[o] ?? 0),
    minY: placed.part.yLdu + minY + low,
    minZ: z + (boxes[o + 1] ?? 0),
    maxX: x + (boxes[o + 2] ?? 0),
    maxY: placed.part.yLdu + maxY + high,
    maxZ: z + (boxes[o + 3] ?? 0),
  };
}

function rampShear(placed: Placed): RampShear | null {
  if (placed.rise === 0) return null;
  const [low, high] = placed.part.def.connectors;
  if (!low || !high) return null;
  return shearOfRamp(
    composePose16(placed.placement, low),
    composePose16(placed.placement, high),
    placed.rise,
  );
}

const RESTORED_FRAME_BASE = 1 << 30;

function runKey({ xLdu, zLdu }: RunOffset): string {
  return `${xLdu},${zLdu}`;
}

function numbersOf(poses: ReadonlyArray<Pose16>): Pick<RunEnds, "coefficients" | "inNumbers"> {
  const coefficients = new Float64Array(poses.length * ZETA16_COEFFICIENT_COUNT);
  const inNumbers = Uint8Array.from(poses, ({ position }, index) =>
    writeZeta16Numbers(position, coefficients, index * ZETA16_COEFFICIENT_COUNT) ? 1 : 0,
  );
  return { coefficients, inNumbers };
}

function inSameRun(run: RunOffset, other: RunOffset): boolean {
  return run.xLdu === other.xLdu && run.zLdu === other.zLdu;
}

function framedLdu(pose: Pose16, frame: TrackFrame): { readonly x: number; readonly z: number } {
  const at = poseLdu(pose);
  return { x: at.x + frame.xLdu, z: at.z + frame.zLdu };
}

function framedOutline(outline: Float64Array, placement: Pose16, frame: TrackFrame): Float64Array {
  return framedOutlineInto(outline, placement, frame, new Float64Array(outline.length));
}

function framedOutlineInto(
  outline: Float64Array,
  placement: Pose16,
  frame: TrackFrame,
  out: Float64Array,
): Float64Array {
  const placed = placedOutlineInto(outline, placement, out);
  for (let i = 0; i < placed.length; i += 2) {
    placed[i] = (placed[i] ?? 0) + frame.xLdu;
    placed[i + 1] = (placed[i + 1] ?? 0) + frame.zLdu;
  }
  return placed;
}

export function trackChunkKey(chunkX: number, chunkZ: number): number {
  return -1 - chunkKey(chunkX, chunkZ);
}

function runRoot(runs: Int32Array, piece: number): number {
  let root = piece;
  while ((runs[root] ?? root) !== root) root = runs[root] ?? root;
  let at = piece;
  while (at !== root) {
    const next = runs[at] ?? root;
    runs[at] = root;
    at = next;
  }
  return root;
}

const NO_BODY: ReadonlyArray<number> = [];
const NO_RUN = -1;

function sameNumbers(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function levelEndPlates(layout: TrackLayout, graph: TrackGraph, piece: number): number | null {
  const first = graph.endStart[piece] ?? 0;
  const last = graph.endStart[piece + 1] ?? first;
  if (first >= last) return null;
  const plates = graph.endYPlates[first] ?? GROUND_PLATES;
  for (let end = first + 1; end < last; end++) {
    if ((graph.endYPlates[end] ?? GROUND_PLATES) !== plates) return null;
  }
  return last - first > 1 || layout.rise(piece) === 0 ? plates : null;
}

function slopeSide(layout: TrackLayout, graph: TrackGraph, end: number): number {
  const piece = graph.endPlacement[end] ?? 0;
  if (levelEndPlates(layout, graph, piece) !== null) return 0;
  const plates = graph.endYPlates[end] ?? GROUND_PLATES;
  const last = graph.endStart[piece + 1] ?? 0;
  let side = 0;
  for (let other = graph.endStart[piece] ?? 0; other < last; other++) {
    side += Math.sign((graph.endYPlates[other] ?? GROUND_PLATES) - plates);
  }
  return Math.sign(side);
}

function slopeTurningEnd(
  layout: TrackLayout,
  graph: TrackGraph,
  end: number,
  hidden: Uint8Array,
): boolean {
  const side = slopeSide(layout, graph, end);
  if (side === 0) return false;
  const partner = graph.endPartner[end] ?? NO_END;
  if (partner === NO_END || hidden[graph.endPlacement[partner] ?? 0] === 1) return true;
  return partner > end && slopeSide(layout, graph, partner) === side;
}

interface RunAnchor {
  sumX: number;
  sumZ: number;
  ends: number;
  best: number;
  bestDistance: number;
  x: number;
  z: number;
}

function raisedRunLabels(
  layout: TrackLayout,
  graph: TrackGraph,
  top: number,
  hidden: Uint8Array,
): ReadonlyArray<LabelView> {
  const { placementCount, endStart, endPlacement, endPartner, endYPlates } = graph;
  const run = new Int32Array(placementCount);
  const level = new Int16Array(placementCount);
  for (let piece = 0; piece < placementCount; piece++) {
    const plates = levelEndPlates(layout, graph, piece);
    run[piece] =
      plates === null || plates === GROUND_PLATES || hidden[piece] === 1 ? NO_RUN : piece;
    level[piece] = plates ?? GROUND_PLATES;
  }
  for (let end = 0; end < graph.endCount; end++) {
    const partner = endPartner[end] ?? NO_END;
    if (partner === NO_END) continue;
    const a = endPlacement[end] ?? 0;
    const b = endPlacement[partner] ?? 0;
    if ((run[a] ?? NO_RUN) !== NO_RUN && (run[b] ?? NO_RUN) !== NO_RUN) {
      if (level[a] === level[b]) joinRuns(run, a, b);
    }
  }
  const anchors = new Map<number, RunAnchor>();
  const endsAt = (end: number) => {
    const piece = endPlacement[end] ?? 0;
    return endView(
      layout.connectorPose(piece, graph.endConnector[end] ?? 0),
      layout.frame(piece),
      endYPlates[end] ?? GROUND_PLATES,
    );
  };
  for (let end = 0; end < graph.endCount; end++) {
    const piece = endPlacement[end] ?? 0;
    if ((run[piece] ?? NO_RUN) === NO_RUN) continue;
    const root = runRoot(run, piece);
    const at = endsAt(end);
    const known = anchors.get(root);
    if (known) {
      known.sumX += at.xLdu;
      known.sumZ += at.zLdu;
      known.ends++;
    } else {
      anchors.set(root, {
        sumX: at.xLdu,
        sumZ: at.zLdu,
        ends: 1,
        best: NO_RUN,
        bestDistance: Number.POSITIVE_INFINITY,
        x: 0,
        z: 0,
      });
    }
  }
  for (let piece = 0; piece < placementCount; piece++) {
    if ((run[piece] ?? NO_RUN) === NO_RUN) continue;
    const anchor = anchors.get(runRoot(run, piece));
    if (!anchor) continue;
    const first = endStart[piece] ?? 0;
    const last = endStart[piece + 1] ?? first;
    let x = 0;
    let z = 0;
    for (let end = first; end < last; end++) {
      const at = endsAt(end);
      x += at.xLdu;
      z += at.zLdu;
    }
    x /= last - first;
    z /= last - first;
    const dx = x - anchor.sumX / anchor.ends;
    const dz = z - anchor.sumZ / anchor.ends;
    const distance = dx * dx + dz * dz;
    if (distance < anchor.bestDistance) {
      anchor.best = piece;
      anchor.bestDistance = distance;
      anchor.x = x;
      anchor.z = z;
    }
  }
  const labels: LabelView[] = [];
  for (const [root, anchor] of anchors) {
    if (anchor.best === NO_RUN) continue;
    const plates = level[root] ?? GROUND_PLATES;
    labels.push({
      id: `height-run:${plates}:${anchor.x}:${anchor.z}`,
      kind: "height",
      text: heightText(plates * PLATE_LDU),
      x: anchor.x,
      y: top + plates * PLATE_LDU,
      z: anchor.z,
    });
  }
  for (let end = 0; end < graph.endCount; end++) {
    const plates = endYPlates[end] ?? GROUND_PLATES;
    if (plates === GROUND_PLATES || hidden[endPlacement[end] ?? 0] === 1) continue;
    if (!slopeTurningEnd(layout, graph, end, hidden)) continue;
    const at = endsAt(end);
    labels.push({
      id: `height-run:${plates}:${at.xLdu}:${at.zLdu}`,
      kind: "height",
      text: heightText(plates * PLATE_LDU),
      x: at.xLdu,
      y: top + plates * PLATE_LDU,
      z: at.zLdu,
    });
  }
  return labels;
}

function joinRuns(runs: Int32Array, a: number, b: number): void {
  const first = runRoot(runs, a);
  const second = runRoot(runs, b);
  if (first < second) runs[second] = first;
  else if (second < first) runs[first] = second;
}

export interface LaidPartCount {
  readonly partIndex: number;
  readonly ldrawColor: number;
  readonly count: number;
}

interface MovedRailPiece {
  readonly catalogIndex: number;
  placement: Pose16;
  plates: number;
  readonly rise: number;
}

export class CarriedRails {
  private readonly pieces: MovedRailPiece[];
  private readonly ends: Pose16[];
  private readonly endPlates: Int16Array;
  private readonly world: MixedRailSet;

  constructor(private readonly local: MixedRailSet) {
    this.pieces = local.pieces.map((piece) => ({ ...piece }));
    this.ends = local.ends.slice();
    this.endPlates = local.endPlates.slice();
    this.world = {
      pieces: this.pieces,
      ends: this.ends,
      endPlates: this.endPlates,
      partner: local.partner,
      start: local.start,
      owner: local.owner,
    };
  }

  placed(frame: Pose16, plates: number): MixedRailSet {
    const { pieces, ends, endPlates } = this.local;
    for (let i = 0; i < pieces.length; i++) {
      const from = pieces[i];
      const to = this.pieces[i];
      if (!from || !to) continue;
      to.placement = composePose16(frame, from.placement);
      to.plates = from.plates + plates;
    }
    for (let e = 0; e < ends.length; e++) {
      const end = ends[e];
      if (end) this.ends[e] = composePose16(frame, end);
      this.endPlates[e] = (endPlates[e] ?? GROUND_PLATES) + plates;
    }
    return this.world;
  }
}

export interface PlanPieceSource {
  catalogIndex(index: number): number;
  pose(index: number): Pose16;
  offset(index: number): RunOffset;
}
const ALL_LAYERS_SHOWN: Pick<LayerTable, "isHidden"> = { isHidden: () => false };

interface PlanBatch extends PlanPieceSource {
  readonly catalogs: number[];
  readonly poses: Pose16[];
  readonly offsets: RunOffset[];
}

export class TrackDrawing implements ExtensionSite, LoopCloserSite, SnapWorld {
  readonly extension: TrackExtension;
  readonly closer: LoopCloser;
  private readonly systemKits = new Map<string, SystemKit>();
  private readonly brushList: ReadonlyArray<TrackBrushView>;
  private activeKey: string | null;
  private active: SystemKit;
  private readonly byDef = new Map<string, KitPart>();
  private readonly byCatalogIndex = new Map<number, KitPart>();
  private readonly byPieceId = new Map<string, KitPart>();
  private readonly movedPieceIds = new Map<string, string>();
  private readonly outlines = new Map<number, Float64Array>();
  private readonly framedScratch = new Map<number, Float64Array>();
  readonly pieceSet: TrackPieceSet;
  private readonly railHeadWidths: ReadonlyMap<string, string>;
  private readonly railHeads: CompilerVehicles["railHeads"];
  private railMeetings: MixedRails | null = null;
  private readonly layout: TrackLayout;
  private readonly owners = new TrackOwners();
  private paint = new BuilderPaint();
  private pieces: ReadonlyArray<TrackPiece>;
  private pieceSpecs: ReadonlyArray<TrackPieceSpec>;
  private held: ReadonlyArray<FramedTrackPiece> = [];
  private carriers: ReadonlyArray<TrackCarrier> = [];
  private readonly carrierLayers = new WeakMap<TrackOwner, number>();
  private heldCarrier = new Int32Array(0);
  private world: WorldTrackNetwork | null = null;
  private carrierSkips: Array<SmartSkip | undefined> = [];
  private combined: TrackLayout;
  private placedRunEnds: RunEnds | null = null;
  private readonly placements = new TrackPlacements();
  private readonly placementEnds = new PlacementEnds();
  private readonly restoredFrames = new Map<string, TrackFrame>();
  private readonly turnableRuns = new Map<string, TurnableRun>();
  private readonly placementBands = new PlacementBands((entry) => this.measureBand(entry));
  private wholeReach: WholeReach | null = null;
  private readonly supportReach = new SupportReach((entry, support) =>
    this.measureReach(entry, support),
  );
  private readonly levelVerdicts = new LevelVerdicts((entry, support, band) =>
    this.judgeLevel(entry, support, band),
  );
  private heldStale = false;
  private graph: TrackGraph;
  private readonly chunkMembers = new Map<number, number[]>();
  private pieceBoxes = new Float64Array(0);
  private pieceCentres = new Float64Array(0);
  private pieceKeys = new Float64Array(0);
  private pieceOutlines: ReadonlyArray<Float64Array> = [];
  private pieceOutlineBoxes = new Float64Array(0);
  private failedEnds = new Uint8Array(0);
  private readonly ownerBox = new Float64Array(PIECE_BOX_FLOATS);
  private readonly headingOutlines = new Map<number, HeadingOutline>();
  private readonly joinedOwners: number[] = [];
  private readonly carriedJoinOwners = new OwnerList();
  private readonly heldPieceOwners = new OwnerList();
  private readonly heldTurnEnds = new WeakMap<HeldTrackTurn, HeldTurnEnds>();
  private readonly heldOffset = new Float64Array(2);
  private openEndCoefficients: Float64Array | null = null;
  private openEndsInNumbers = new Uint8Array(0);
  private readonly scratchBox = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  private ends: Pose16[] = [];
  private readonly missScratch: KernelEndFit = {
    along: 0,
    aside: 0,
    rise: 0,
    turn: 0,
    quarter: 0,
    skewed: false,
    fitted: false,
    fit: { x: 0, z: 0, plates: 0, rot: 0 },
  };
  private levelHold: LevelHold | null = null;
  private endPlates: number[] = [];
  private endOwners: number[] = [];
  private readonly carriedRails = new WeakMap<ReadonlyArray<HeldTrackPiece>, CarriedRails>();
  private readonly arrangementRails = new WeakMap<TrackArrangement, CarriedRails>();
  private heldRails: {
    readonly arrangement: TrackArrangement;
    readonly snap: PieceSnap;
    readonly graph: TrackGraph;
    readonly found: ReadonlyArray<RailMismatch>;
  } | null = null;
  private railGraphKeys: ReadonlyMap<string, ReadonlyArray<number>> | null = null;
  private railGraphKeysFrom: TrackGraph | null = null;
  private readonly placementEndKeys = new WeakMap<TrackPlacement, string[]>();
  private readonly runRails = new WeakMap<
    RunRails,
    { readonly graph: TrackGraph; readonly found: ReadonlyArray<RailMismatch> }
  >();
  private extensionRails: {
    readonly run: ExtensionRun;
    readonly graph: TrackGraph;
    readonly found: ReadonlyArray<RailMismatch>;
  } | null = null;
  private openEndOwners: number[] = [];
  private endJoinable: boolean[] = [];
  private endsAtPoint: Int32Array = new Int32Array(0);
  private placedEnds: ReadonlyArray<PieceEnds> = [];
  private endSlotStart = new Int32Array(1);
  private openEndOfSlot = new Int32Array(0);
  private openList: TrackEnd[] = [];
  endReachLdu = END_PICK_FLOOR_LDU;
  readonly snapScreen = new Float64Array(SCREEN_FLOATS);
  private support: TrackSupport | null = null;
  private readonly seatOf = new WeakMap<TrackPlacement, CachedSeat>();
  private seatList: SeatList | null = null;
  private readonly skipped = new Map<DragField, SkippedIds>();
  private freed: FreedEnds | null = null;
  private readonly shiftedArrangements = new WeakMap<TrackArrangement, ShiftedArrangement[]>();
  private joinableEndsKept: JoinableEnds | null = null;
  private passableIdsKept: PassableIds | null = null;
  private levelField: DragField | null = null;
  private levelFieldPlates = 0;
  private levelFieldBands = -1;
  private boundary: MovingBoundary | null = null;
  private readonly pieceArrangements = new Map<number, TrackArrangement>();
  private readonly replacedKindsOf = new WeakMap<ReadonlySet<number>, ReadonlyArray<PieceCount>>();
  private readonly blueprintArrangements = new Map<string, TrackArrangement | null>();
  private readonly modelArrangements = new WeakMap<ModelTrackEnds, TrackArrangement | null>();
  private readonly endFitIds = new Map<string, number>();
  private heldModel: ModelHeights | undefined = undefined;
  private readonly modelHeights = new WeakMap<ModelTrackEnds, ModelHeights>();
  private modelHeightsOf(track: ModelTrackEnds): ModelHeights {
    const known = this.modelHeights.get(track);
    if (known !== undefined) return known;
    const carried = [...track.pieces, ...track.runs.flatMap((run) => run.pieces)];
    const table = this.catalogEndFits();
    const ends = new Int32Array(track.openEnds.length * MODEL_END_WORDS);
    track.openEnds.forEach((end, e) => {
      const word = e * MODEL_END_WORDS;
      ends[word + 2] = end.yPlates;
      const held = carried.find((piece) => piece.instance === end.instance);
      if (held === undefined || end.connector === undefined) return;
      const at = (table.start[held.catalogIndex] ?? 0) + end.connector * 2;
      ends[word] = table.words[at] ?? 0;
      ends[word + 1] = table.words[at + 1] ?? 0;
    });
    const heights = { ends, piecePlates: Int32Array.from(carried, (piece) => piece.yPlates) };
    this.modelHeights.set(track, heights);
    return heights;
  }

  private readonly endFitOf: KernelEndFitOf = (placement, connector, out) => {
    const fits = this.catalogEndFits();
    const piece = this.combined.piece(placement);
    const at = (fits.start[piece] ?? 0) + connector * 2;
    out[0] = fits.words[at] ?? 0;
    out[1] = fits.words[at + 1] ?? 0;
  };

  private catalogFits: {
    readonly start: Uint32Array;
    readonly words: Uint32Array;
    readonly pieces: ReadonlyArray<TrackPiece>;
  } | null = null;

  private catalogEndFits(): { readonly start: Uint32Array; readonly words: Uint32Array } {
    const known = this.catalogFits;
    if (known !== null && known.pieces === this.pieces) return known;
    const ids = new Map<string, number>();
    const idOf = (name: string): number => {
      const found = ids.get(name);
      if (found !== undefined) return found;
      const id = ids.size + 1;
      ids.set(name, id);
      return id;
    };
    const start = new Uint32Array(this.pieces.length + 1);
    let count = 0;
    this.pieces.forEach((piece, p) => {
      start[p] = count;
      count += piece.connectors.length * 2;
    });
    start[this.pieces.length] = count;
    const words = new Uint32Array(count);
    this.pieces.forEach((piece, p) => {
      piece.connectors.forEach((connector, c) => {
        if (!connector.railPart) return;
        const at = (start[p] ?? 0) + c * 2;
        words[at] = idOf(`system:${piece.system}`);
        words[at + 1] = idOf(`rail:${connector.railPart}`);
      });
    });
    this.catalogFits = { start, words, pieces: this.pieces };
    return this.catalogFits;
  }

  private readonly sketches = new WeakMap<TrackArrangement, string | null>();
  private readonly bands: TrackBands;
  private framed: Array<Float64Array | null> = [];
  private pieceBands: ReadonlyArray<readonly [number, number]> = [];
  private readonly pieceRanges = new Map<number, readonly [number, number]>();
  private readonly surfaces = new Map<number, PieceSurface>();
  private spanSurface = new Float64Array(0);
  private framedSurfaces: Array<FramedSurface | null> = [];
  private readonly framedSurfaceOf = new WeakMap<TrackPlacement, FramedSurface>();
  private readonly exactSkipped = new OwnerList();
  private readonly studSetOf = new WeakMap<TrackPlacement, CachedStudSet>();
  private readonly studLayerBands = new BandTable<StudLayerBand>();
  private studPoints = new Float64Array(0);
  private readonly studExcused = new OwnerList();
  private readonly nearStuds = new ObstacleSkips();
  private readonly studSkips = new ObstacleSkips();
  private readonly studsPassed = new IdMarks();
  private readonly studJoinOwners = new OwnerList();
  private heightPlates = GROUND_PLATES;
  private heightChosen = false;
  private heightRefreshPending = false;
  private risePerPiece = DEFAULT_RAMP_PLATES;
  private dragPlates = GROUND_PLATES;
  private dragRunComputed = false;
  private dragRunRoute: DragRoute | null = null;
  private dragRunStartPlates = GROUND_PLATES;
  private dragRunHeightPlates = GROUND_PLATES;
  private dragRunRise = DEFAULT_RAMP_PLATES;
  private dragRunBands = -1;
  private dragRunTables = -1;
  private readonly seamRuns = new SeamClearRuns(() => this.engine());
  private lastDragRun: DragRun | null = null;
  private shownDragFrom: TrackDragView | null = null;
  private shownDragRun: DragRun | null = null;
  private shownDragView: TrackDragView | null = null;
  private shownDragGraph: TrackGraph | null = null;
  private previewFor: PreviewRun | ExtensionRun | null = null;
  private previewAt = -1;
  private previewSupportView: TrackPreviewSupport | null = null;
  private labelCache: ReadonlyArray<LabelView> | null = null;
  private runLabelCache: ReadonlyArray<LabelView> | null = null;
  private labelLayers: Pick<LayerTable, "isHidden"> | null = null;
  private hiddenHeld: Uint8Array = new Uint8Array(0);
  private crossingCache: ReadonlyArray<OverUnderCrossing> | null = null;
  private headroomCache: HeadroomSpans | null = null;
  private spanBottom = new Float64Array(0);
  private spanTop = new Float64Array(0);
  private spanRailTop = new Float64Array(0);
  private raisedAt = new Int32Array(0);
  private readonly pieceBoxScratch = new Float64Array(OUTLINE_BOX_FLOATS);
  private tallest: TallestTrain | null = null;
  private readonly crossingShapes = new Map<number, CrossingShape>();
  private readonly planEdges = new Map<number, OutlineEdges>();
  private readonly runSources = new Map<number, RunPieceSource>();
  private readonly planOutlines: Array<KernelPlanOutline | undefined> = [];
  private readonly planBoxes = new Map<number, Float64Array>();
  private readonly planStuds = new Float64Array(8);
  private readonly supportPartList: SupportPart[] = [];
  private crossingOutlines = new Map<string, PlacedOutline>();
  private previousCrossingOutlines = new Map<string, PlacedOutline>();
  private crossingPieceList: ReadonlyArray<PlacedTrackPiece> | null = null;
  private readonly collisionBox = new Float64Array(OUTLINE_BOX_FLOATS);
  private studCells = new Uint32Array(0);
  private readonly chunkSquareScratch = new Float64Array(OUTLINE_BOX_FLOATS);
  private readonly rectOutline = new Float64Array(RECT_OUTLINE_FLOATS);
  private readonly modelBlock: ModelBlock = { field: null, id: NO_OBSTACLE, studs: false };
  private gapList: ReadonlyArray<EndGap> = [];
  private readonly refusedColor: number;
  private readonly overhangColor: number;
  private readonly fittingColor: number;
  private readonly liftedColor: number;
  private tableRegions: ReadonlyArray<PlanRegionContext> = [];
  private tablesChanged = 0;
  private readonly planBatch: PlanBatch = {
    catalogs: [],
    poses: [],
    offsets: [],
    catalogIndex(index: number) {
      return this.catalogs[index] ?? 0;
    },
    pose(index: number) {
      return this.poses[index] ?? POSE16_IDENTITY;
    },
    offset(index: number) {
      return this.offsets[index] ?? WORLD_TRACK_FRAME;
    },
  };
  private readonly planSizes = new Float64Array(PLAN_ROOM_FLOATS);
  private lastRoom: TrackRoom | null = null;
  private fitVerdicts = new Uint8Array(0);
  private selectedBody: ReadonlyArray<number> = NO_BODY;
  private selectedModels: ReadonlyArray<number> = NO_BODY;
  private runScratch = new Int32Array(0);
  private bodyMarks = new Uint8Array(0);
  private readonly nearPieces = new Int32Array(BETWEEN_CANDIDATES);
  private readonly nearPieceDistances = new Float64Array(BETWEEN_CANDIDATES);
  private readonly reachPieces = new Int32Array(REACH_CANDIDATES);
  private readonly reachPieceDistances = new Float64Array(REACH_CANDIDATES);
  private readonly arrangementReaches = new WeakMap<TrackArrangement, number>();
  private readonly scoredThrough = new Map<number, ReadonlyArray<ScoredInsertion>>();
  private readonly bothRunsScored = new WeakMap<
    ReadonlyArray<ScoredInsertion>,
    ReadonlyArray<ScoredInsertion>
  >();
  private scoredArrangement: TrackArrangement | null = null;
  private scoredVersion = -1;
  private scoredBands = -1;
  private newOpenEndsFor: TrackInsertion | null = null;
  private newOpenEndsCount = 0;
  private drag: TrackDrag | null = null;
  private readonly solveSamples = new SolveSamples();
  private lastSolveMs = 0;
  private changes = 0;
  private openEndViews: ReadonlyArray<TrackEndView> | null = null;
  private joinViews: { readonly graph: TrackGraph | null; readonly joins: TrackJoinView[] } = {
    graph: null,
    joins: [],
  };
  private openEndWidthList: ReadonlyArray<number | null> = [];
  private readonly endWidths: ReadonlyMap<string, number>;
  private faceWidths: ReadonlyArray<ReadonlyArray<number | null>>;
  private laidSetList: ReadonlyArray<LatticeStudSet> | null = null;
  laidSetsRevision = 0;
  private gapViews: ReadonlyArray<TrackGapView> | null = null;
  private gappedSet: ReadonlySet<number> | null = null;
  private leverViews: ReadonlyArray<SwitchLeverView> | null = null;
  private shownLeverViews: ReadonlyArray<SwitchLeverView> | null = null;
  private shownLayers: Pick<LayerTable, "isHidden"> = ALL_LAYERS_SHOWN;
  private bomList: ReadonlyArray<TrackBomLine> | null = null;
  private endStudFloats: Float64Array | null = null;
  private openEndKeys: Map<string, number[]> | null = null;
  private lastSnap: PieceSnap | null = null;
  private snapArrangementOf: TrackArrangement | null = null;
  private snapConnector = 0;
  private snapVersion = -1;
  private snapBands = -1;
  private snapPlates = GROUND_PLATES;
  private snapJoint: SnapJoint | null = null;
  private snapLatticeX = 0;
  private snapLatticeZ = 0;
  private snapHeading = 0;
  private snapPreferred: InsertionEnds | null = null;
  private lastPieceGhost: PreviewGhost | null = null;
  private pieceStudMarks: Uint8Array = new Uint8Array(0);
  private dragStudMarks: Uint8Array = new Uint8Array(0);
  private pieceGhostArrangement: TrackArrangement | null = null;
  private pieceGhostPlacement: Pose16 | null = null;
  private pieceGhostPlates = GROUND_PLATES;
  private pieceGhostRefused = false;
  private pieceGhostLifted: ReadonlySet<number> = NO_PLACEMENTS;
  private spannedArrangement: TrackArrangement | null = null;
  private arrangedSpan: ArrangementSpan | null = null;
  private pieceGhostTables = -1;
  private pieceGhostBrush: TrackBrushView | null = null;
  private bandsChanges = 0;
  private laidChanges = 0;
  private readonly seatedRampOwners = new OwnerList();
  private rampRows: ReadonlyArray<RampEndRow> = [];
  private rampRowsGraph: TrackGraph | null = null;
  private rampRowsSupport: TrackSupport | null = null;
  private readonly reversing = new ReversingSectionFinder();
  private reversingGraph: TrackGraph | null = null;
  private reversingSections: ReversingSections = NO_REVERSING_SECTIONS;
  private readonly mixedPower = new MixedPowerLoopFinder();
  private mixedPowerGraph: TrackGraph | null = null;
  private mixedPowerLoops: MixedPowerLoops = NO_MIXED_POWER_LOOPS;
  private readonly contactColors: ReadonlySet<number>;
  private readonly railRides: ReadonlyArray<RailRides>;
  private catalogRails: Uint8Array;
  private placementRails = new Uint8Array(0);
  private readonly sidings = new SidingEndFinder();
  private sidingsGraph: TrackGraph | null = null;
  private sidingEnds: Uint8Array = new Uint8Array(0);
  private laidStart: Pose16 | null = null;
  private laidMoves: ReadonlyArray<TrackMove> | null = null;
  private lastLaid: LaidRunEnd | null = null;
  private reachableFrom: DragRun | null = null;
  private reachableShown: PreviewRun | null = null;
  private previewLaidComputed = false;
  private previewLaidSeams = -1;
  private previewLaidSource: object | null = null;
  private lastPreviewLaid: LaidPreview | null = null;
  private ghostComputed = false;
  private ghostSource: LaidPreview | null = null;
  private ghostTables = -1;
  private lastGhost: PreviewGhost | null = null;
  private previewLabelsComputed = false;
  private previewLabelsSource: LaidPreview | null = null;
  private lastPreviewLabels: ReadonlyArray<LabelView> = [];
  private loopsViewAt = -1;
  private loopsViewSeams = -1;
  private loopsView: TrackLoopsView | null = null;
  private readonly loopRails = new WeakMap<LoopClosure, RunRails>();
  private modelMeets: ModelMeets | null = null;
  private readonly blockSkips = new ObstacleSkips();
  private readonly nearby = new NearbySkips(new ObstacleSkips());
  private readonly pieceCoefficients = new Float64Array(ZETA16_COEFFICIENT_COUNT);
  private readonly pieceStuds = new Float64Array(2);
  private readonly heldSkips = new ObstacleSkips();
  private heldVerdictCheck = 0;
  private heldVerdictAt = new Int32Array(0);
  private heldVerdictClear = new Uint8Array(0);
  private heldPosesOf: TrackLayout | null = null;
  private heldPosesVersion = -1;
  private heldPoseKnown = new Uint8Array(0);
  private heldPoseStuds = new Float64Array(0);
  private heldPoseHeading = new Uint8Array(0);
  private smartOn = false;
  private smartPartList: ReadonlyArray<SmartPart> | null = null;
  private readonly smartFits = new Map<string, ReadonlyArray<SmartFit>>();
  private readonly smartOutlines = new Map<number, Float64Array>();
  private readonly strokeAt = new Float64Array(2);
  private readonly smartNeighbours = new Map<number, ReadonlyArray<number>>();
  private readonly besideRuns = new Map<number, BesideRun>();
  private planningFrame: TrackFrame = WORLD_TRACK_FRAME;
  private readonly besideFits = new Map<string, ReadonlyArray<SmartFit>>();
  private readonly strokeCache: {
    generation: number;
    engine: unknown;
    combined: TrackLayout | null;
    graph: TrackGraph | null;
    boxes: Float64Array | null;
    changes: number;
    bands: number;
    tables: number;
    sent: Uint8Array;
    seen: Uint32Array;
    queue: Int32Array;
    epoch: number;
    shared: Map<ReadonlyArray<number>, number>;
    bounds: Float64Array;
    initial: Int32Array;
    data: Float64Array<ArrayBuffer>;
    length: number;
  } = {
    generation: 0,
    engine: null,
    combined: null,
    graph: null,
    boxes: null,
    changes: -1,
    bands: -1,
    tables: -1,
    sent: new Uint8Array(0),
    seen: new Uint32Array(0),
    queue: new Int32Array(0),
    epoch: 0,
    shared: new Map(),
    bounds: new Float64Array(4),
    initial: new Int32Array(1),
    data: new Float64Array(256),
    length: 0,
  };
  private smartFitsVersion = -1;
  private smartFitsBands = -1;
  private smartFitsTables = -1;
  private graphPending = false;
  private settledJoints: SettledJoints | null = null;
  private readonly outlinesOfFrame = new WeakMap<MoveFrame, KitOutlines>();

  private readonly engine = (): TrackEngine => this.kernel.trackEngine();

  private dragEngine(): TrackDragEngine {
    const closures = this.closureEngine() as ResumableClearClosure & {
      readonly engine?: TrackDragEngine;
    };
    return closures.engine ?? this.engine().drag;
  }

  serveClearances(...clearances: TrackClearance[]): void {
    for (const clearance of clearances)
      clearance.mirror.serveFrom(() => this.clearanceEngineOf(clearance));
  }

  private clearanceEngineOf(clearance: TrackClearance): TrackDragEngine {
    const engine = this.dragEngine();
    clearance.bind(engine);
    return engine;
  }

  constructor(
    {
      trackCatalog: catalog,
      trackShapes,
      compiler,
      trackBrushes = [],
    }: Pick<PartBundle, "trackCatalog" | "trackShapes" | "trackBrushes"> & RailHeadSource,
    private readonly parts: ReadonlyArray<PartShapeAsset>,
    private readonly colors: ColorTable,
    private readonly kernel: TrackQueries,
    private readonly closureEngine: () => ResumableClearClosure,
  ) {
    this.pieces = catalog.pieces;
    this.contactColors = new Set(catalog.contactColors ?? []);
    this.railRides = catalog.railRides ?? [];
    this.catalogRails = this.railsOf(catalog.pieces);
    this.railHeads = compiler?.vehicles?.railHeads ?? [];
    this.railHeadWidths = railHeadWidths(this.railHeads);
    this.endWidths = endFaceWidths(catalog.interlock);
    this.faceWidths = catalog.pieces.map(connectorFaceWidths);
    const shapes = new Map(trackShapes.map((shape) => [shape.piece, shape]));
    this.layout = new TrackLayout(catalog.pieces.map(pieceSpec));
    this.pieceSpecs = this.layout.pieces;
    this.combined = this.layout;
    this.graph = TrackGraph.of(this.layout, kernel);
    const placeable: Array<readonly [number, TrackPiece]> = [];
    catalog.pieces.forEach((piece, catalogIndex) => {
      const shape = kitFootprints(piece, shapes);
      const outline = footprintOutline(shape, piece.partFrame);
      this.outlines.set(catalogIndex, outline);
      const partIndex = partForPiece(piece, parts);
      const part = parts[partIndex];
      if (!part) throw new Error(`${piece.id}: part index ${partIndex} is out of range`);
      this.supportPartList.push({ catalogIndex, partIndex });
      this.planEdges.set(catalogIndex, new OutlineEdges(shape.outline));
      this.pieceRanges.set(catalogIndex, [
        shape.minY - part.boundsMin[1],
        shape.maxY - part.boundsMin[1],
      ]);
      if (shape.studSurface) {
        this.surfaces.set(
          catalogIndex,
          pieceSurface(shape, shape.studSurface, part.boundsMin[1] ?? 0),
        );
      }
      this.crossingShapes.set(catalogIndex, {
        planOutline: shape.outline,
        bedLdu: shape.minY - part.boundsMin[1],
        system: piece.system,
      });
      const inKit = piece.kind === "straight" || piece.kind === "curve";
      if (part.producedColor === undefined) {
        throw new Error(`${piece.id}: track part has no sourced produced colour`);
      }
      const def: TrackPieceDef = { id: piece.id, connectors: piece.connectors.map((c) => c.pose) };
      const kitPart: KitPart = {
        footprints: Float64Array.from(shape.footprints),
        outline,
        meshY: [shape.minY, shape.maxY],
        catalogIndex,
        piece,
        def,
        partIndex,
        color: colors.indexOfCode(part.producedColor),
        yLdu: -part.boundsMin[1],
      };
      if (inKit) this.byDef.set(piece.id, kitPart);
      this.byCatalogIndex.set(catalogIndex, kitPart);
      this.byPieceId.set(piece.id, kitPart);
      for (const old of part.movedFrom ?? []) this.movedPieceIds.set(old, piece.id);
      placeable.push([catalogIndex, piece]);
    });
    this.pieceSet = new TrackPieceSet(placeable);
    const systems = new Set(
      [...this.byDef.values()]
        .filter((part) => part.piece.kind === "straight")
        .map((part) => part.piece.system),
    );
    for (const system of systems) {
      const built = this.systemKit(new Set([system]));
      if (built) this.systemKits.set(system, built);
    }
    for (const brush of trackBrushes) this.joinBrushSystems(brush.systems);
    this.brushList = trackBrushes.flatMap((brush) => this.brushViews(brush, catalog.pieces));
    const drawable = this.brushList.find((brush) => brush.system !== null) ?? null;
    const active =
      (drawable?.system ? this.systemKits.get(drawable.system) : undefined) ??
      [...this.systemKits.values()][0];
    if (!active) throw new Error("the track catalog has no system to draw: no straight and curve");
    this.active = active;
    this.activeKey = drawable?.key ?? null;
    this.refusedColor = colors.indexOfCode(REFUSED_PIECE_LDRAW_COLOR);
    this.overhangColor = colors.indexOfCode(OVERHANG_PIECE_LDRAW_COLOR);
    this.fittingColor = colors.indexOfCode(FITTING_PIECE_LDRAW_COLOR);
    this.liftedColor = colors.indexOfCode(LIFTED_PIECE_LDRAW_COLOR);
    const pieces: BandPieces = {
      count: () => this.combined.count,
      name: (p) => this.pieceTitle(p),
      outline: (p) => this.framed[p] ?? null,
      bottomLdu: (p) => this.spanBottom[p] ?? 0,
      topLdu: (p) => this.spanTop[p] ?? 0,
      surfaceLdu: (p) =>
        this.support?.surfaceStuds(this.combined.piece(p))
          ? (this.spanSurface[p] ?? Number.NaN)
          : Number.NaN,
      raised: (p) => this.framedSurfaces[p]?.raisedHull ?? null,
    };
    this.bands = new TrackBands(pieces, this.verticalRange(), this.supportedOn, (field) =>
      this.serveClearances(field.clearance, field.flatTops, field.support.studlessTops),
    );
    this.bands.clearing = (field, yPlates) => this.clearedBlock(field, yPlates);
    this.extension = new TrackExtension(this);
    this.closer = new LoopCloser(this);
  }

  private endsChanged(keepChoice = false): void {
    this.extension.endsChanged(keepChoice);
    this.closer.endsChanged();
  }

  private joinBrushSystems(systems: ReadonlyArray<string>): void {
    const drawsAlone = systems.some((system) => this.systemKits.get(system)?.curve);
    if (drawsAlone || systems.length < 2) return;
    const joined = this.systemKit(new Set(systems));
    if (joined?.curve) this.systemKits.set(joined.system, joined);
  }

  private kitOfSystem(system: string): SystemKit | undefined {
    return (
      this.systemKits.get(system) ??
      [...this.systemKits.values()].find((kit) => kit.members.has(system))
    );
  }

  private systemKit(members: ReadonlySet<string>): SystemKit | null {
    const parts = [...this.byDef.values()].filter((part) => members.has(part.piece.system));
    const straight = parts.find((part) => part.piece.kind === "straight");
    const straightPart = straight ? this.parts[straight.partIndex] : undefined;
    const result = drawingKit(parts.map((part) => part.def));
    if (!straight || !straightPart || result.kind !== "kit") return null;
    const outlines = new KitOutlines(result.kit, (piece) => this.placeablePiece(piece.id).outline);
    for (const frame of outlines.frames) this.outlinesOfFrame.set(frame, outlines);
    this.seamRuns.bind(outlines, (move) => this.seamOutline(move));
    return {
      system: straight.piece.system,
      members,
      status: parts.every((part) => part.piece.status === "certified") ? "certified" : "unverified",
      straight,
      curve: parts.find((part) => part.piece.kind === "curve") ?? null,
      kit: result.kit,
      outlines,
      router: new StrokeRouter(outlines, this.closureEngine),
      closures: new FieldClosures(result.kit, outlines, this.closureEngine),
      railTopLdu: straight.yLdu + straightPart.boundsMax[1],
    };
  }

  get kit(): DrawingKit {
    return this.active.kit;
  }

  get activeSystem(): string {
    return this.active.system;
  }

  systems(): ReadonlyArray<TrackSystemView> {
    return [...this.systemKits.values()];
  }

  private brushViews(brush: TrackBrush, pieces: ReadonlyArray<TrackPiece>): TrackBrushView[] {
    const variants = brush.colors.length > 0 ? brush.colors : [null];
    return variants.map((shown, variant) => {
      const offered = new Set(shown?.pieces ?? []);
      const indexes = pieces.flatMap((piece, index) => (offered.has(piece.id) ? [index] : []));
      const draws = brush.systems.find((system) => {
        const kit = this.systemKits.get(system);
        return (
          kit !== undefined &&
          [kit.straight, kit.curve].every(
            (part) => part === null || indexes.includes(part.catalogIndex),
          )
        );
      });
      const color = shown?.ldraw ?? null;
      return {
        key: variant === 0 || color === null ? brush.id : brushVariantKey(brush.id, color),
        id: brush.id,
        name: brush.name,
        variants: variants.length,
        aliases: brush.aliases,
        color,
        system: draws ?? null,
        pieces: indexes,
        thirdParty: brush.thirdParty ?? null,
      };
    });
  }

  brushes(): ReadonlyArray<TrackBrushView> {
    return this.brushList;
  }

  get activeBrush(): TrackBrushView | null {
    const brushes = this.brushList;
    for (let i = 0; i < brushes.length; i++) {
      const brush = brushes[i];
      if (brush?.key === this.activeKey) return brush;
    }
    return null;
  }

  brushOf(catalogIndex: number): TrackBrushView | null {
    const active = this.activeBrush;
    if (active?.pieces.includes(catalogIndex)) return active;
    return this.brushList.find((brush) => brush.pieces.includes(catalogIndex)) ?? null;
  }

  get activeTool(): string {
    const brush = this.activeBrush;
    return (brush === null ? null : toolKeyOf(brush)) ?? this.active.system;
  }

  useTool(tool: string): boolean {
    const brush = this.brushOfTool(tool);
    return brush ? this.useBrush(brush.key) : this.useSystem(tool);
  }

  private brushForTool(tool: string): TrackBrushView | null {
    const brush = this.brushOfTool(tool);
    if (brush) return brush;
    const active = this.activeBrush;
    if (active?.system === tool) return active;
    return this.brushList.find((candidate) => candidate.system === tool) ?? null;
  }

  private brushOfTool(tool: string): TrackBrushView | null {
    return this.brushList.find((candidate) => toolKeyOf(candidate) === tool) ?? null;
  }

  useBrush(key: string): boolean {
    const brush = this.brushList.find((candidate) => candidate.key === key);
    if (!brush?.system || !this.useSystem(brush.system)) return false;
    this.activeKey = brush.key;
    return true;
  }

  private drawnColor(part: KitPart): number | null {
    return this.colorIn(this.activeBrush, part);
  }

  private colorIn(brush: TrackBrushView | null, part: KitPart): number | null {
    if (brush === null || brush.color === null || !brush.pieces.includes(part.catalogIndex)) {
      return null;
    }
    return brush.color === this.colors.codeAt(part.color) ? null : brush.color;
  }

  brushColor(catalogIndex: number, ldraw: number): BrushColor {
    if (ldraw === this.colors.codeAt(this.pieceByIndex(catalogIndex).color)) {
      return { offered: true, color: null };
    }
    const offered = this.brushList.some(
      (brush) => brush.color === ldraw && brush.pieces.includes(catalogIndex),
    );
    return offered ? { offered: true, color: ldraw } : { offered: false };
  }

  private colorIndexOf(part: KitPart, color: number | null): number {
    return color === null ? part.color : this.colors.indexOfCode(color);
  }

  useSystem(system: string): boolean {
    const chosen = this.systemKits.get(system);
    if (!chosen) return false;
    if (this.activeBrush?.system !== system) {
      this.activeKey = this.brushList.find((brush) => brush.system === system)?.key ?? null;
    }
    if (chosen === this.active) return true;
    this.cancelDrag();
    this.active = chosen;
    this.endsChanged();
    return true;
  }

  private railTopOf(catalogIndex: number, unmeasured: SystemKit = this.active): number {
    const piece = this.pieces[catalogIndex];
    if (piece?.railTopY !== undefined && piece.undersideLdu !== undefined)
      return piece.undersideLdu - Number(piece.railTopY);
    return (
      (piece ? this.kitOfSystem(piece.system) : undefined)?.railTopLdu ?? unmeasured.railTopLdu
    );
  }

  private measureBand(entry: TrackPlacement): PlacementBand {
    const outline = this.outlines.get(entry.piece);
    const [bottom, top] = this.pieceRanges.get(entry.piece) ?? this.verticalRange();
    const end = entry.yPlates + entry.rise;
    const band = [Math.min(entry.yPlates, end), Math.max(entry.yPlates, end)] as const;
    return {
      framed: outline ? framedOutline(outline, entry.pose, entry.frame) : null,
      band,
      key: `${band[0]}:${band[1]}`,
      bottomLdu: bottom + band[0] * PLATE_LDU,
      topLdu: top + band[1] * PLATE_LDU,
    };
  }

  get drawingPlates(): number {
    return this.heightPlates;
  }

  get rampPlates(): number {
    return this.risePerPiece;
  }

  get tallestTrain(): TallestTrain | null {
    return this.tallest;
  }

  setDrawingPlates(plates: number): void {
    if (!Number.isInteger(plates) || plates < GROUND_PLATES || plates > INT16_MAX) {
      throw new RangeError(`track can't be drawn ${plates} plates up`);
    }
    if (plates === this.heightPlates && !this.heightRefreshPending) return;
    this.heightChosen = true;
    this.heightPlates = plates;
    this.heightRefreshPending = true;
    if (this.drag && this.drag.fromEnd === null) this.reseatDrag(plates);
    this.extension.endsChanged();
    this.heightRefreshPending = false;
  }

  setRampPlates(plates: number): void {
    if (!RAMP_RATES.includes(plates))
      throw new RangeError(`a ramp can't rise ${plates} plates a piece`);
    if (plates === this.risePerPiece) return;
    this.risePerPiece = plates;
    this.endsChanged();
  }

  setModelMeets(meets: ModelMeets | null): void {
    this.modelMeets = meets;
    this.clearingChanged();
  }

  modelSolidsChanged(): void {
    this.clearingChanged();
  }

  retryModelSolidsChanged(rerouteDrag: boolean): void {
    if (rerouteDrag) {
      this.reseatDrag(this.dragPlates);
      this.drag?.reroute();
    }
    this.endsChanged(true);
  }

  private clearingChanged(): void {
    this.bandsChanges++;
    this.bands.clear();
    this.skipped.clear();
    this.reseatDrag(this.dragPlates);
    this.drag?.reroute();
    this.endsChanged(true);
  }

  setTallestTrain(train: TallestTrain | null): void {
    this.tallest = train;
    this.labelCache = null;
    this.runLabelCache = null;
  }

  private reseatDrag(plates: number): void {
    const drag = this.drag;
    if (!drag) return;
    this.dragPlates = plates;
    const band = this.bands.laying(plates, plates);
    drag.reseat(band.field, band.pending);
  }

  private placeablePiece(id: string): KitPart {
    const part = this.byPieceId.get(id);
    if (!part) throw new Error(`${id} is not a placeable track piece`);
    return part;
  }

  kitParts(): ReadonlyArray<KitPart> {
    return [...this.byDef.values()].filter((part) => this.active.members.has(part.piece.system));
  }

  private mostLaidSystem(layout: TrackLayout): SystemKit {
    const counts = new Map<SystemKit, number>();
    for (let p = 0; p < layout.count; p++) {
      const system = this.pieces[layout.piece(p)]?.system;
      const kit = system === undefined ? undefined : this.kitOfSystem(system);
      if (kit) counts.set(kit, (counts.get(kit) ?? 0) + 1);
    }
    const [most] = [...counts].toSorted(
      ([a, laidA], [b, laidB]) => laidB - laidA || (a.system < b.system ? -1 : 1),
    );
    return most?.[0] ?? this.active;
  }

  playTrack(): DrawnTrack {
    return this.playTrackOn(this.combined, this.graph);
  }

  playTrackLaidAs(
    laid: ReadonlyArray<TrackPieceAt>,
    held: ReadonlyArray<FramedTrackPiece>,
  ): DrawnTrack {
    const layout = new TrackLayout(this.pieceSpecs);
    const frames = this.adoptedFrames(laid, held);
    laid.forEach(({ piece, pose, yPlates, rise }, p) =>
      layout.place(piece, pose, yPlates, rise, frames.get(p)),
    );
    for (const { catalogIndex, placement, yPlates, frame } of held)
      layout.place(catalogIndex, placement, yPlates, 0, frame);
    return this.playTrackOn(layout, TrackGraph.of(layout, this.kernel));
  }

  private playTrackOn(layout: TrackLayout, graph: TrackGraph): DrawnTrack {
    const rail = this.mostLaidSystem(layout);
    return {
      layout,
      graph,
      pieces: this.pieces,
      railPart: rail.straight.piece.part,
      railTopY: rail.railTopLdu,
      pieceRailTops: this.pieces.map((_, index) => this.railTopOf(index, rail)),
      halfWidthLdu: trackWidthLdu(rail) / 2,
    };
  }

  seatPieces(): ReadonlyArray<SeatPiece> {
    const support = this.support;
    if (!support) return NO_SEAT_PIECES;
    const listed = this.seatList;
    if (listed?.graph === this.graph && listed.support === support) return listed.pieces;
    const pieces = this.listSeatPieces(support);
    this.seatList = { graph: this.graph, support, pieces };
    return pieces;
  }

  private listSeatPieces(support: TrackSupport): ReadonlyArray<SeatPiece> {
    const seatOfPiece = new Int32Array(this.pieceCount).fill(NOT_SEATED);
    const seated: Seated[] = [];
    const placements: number[] = [];
    for (let p = 0; p < this.pieceCount; p++) {
      const entry = this.placements.at(p);
      const cached = this.seatOf.get(entry);
      const seat = cached?.support === support ? cached.seat : this.seatedPiece(p, entry, support);
      if (cached?.support !== support) this.seatOf.set(entry, { support, seat });
      if (!seat) continue;
      seatOfPiece[p] = seated.length;
      seated.push(seat);
      placements.push(p);
    }
    const joints = seated.map((): number[] => []);
    const carriers = seated.map((): TrackOwner[] => []);
    const graph = this.graph;
    for (let end = 0; end < graph.endPartner.length; end++) {
      const partner = graph.endPartner[end] ?? NO_END;
      if (partner === NO_END) continue;
      const from = seatOfPiece[graph.endPlacement[end] ?? 0] ?? NOT_SEATED;
      if (from === NOT_SEATED) continue;
      const placement = graph.endPlacement[partner] ?? 0;
      const to = seatOfPiece[placement] ?? NOT_SEATED;
      if (to !== NOT_SEATED) joints[from]?.push(to);
      const carrier = this.carrierAt(placement);
      if (carrier && !carriers[from]?.includes(carrier)) carriers[from]?.push(carrier);
    }
    return seated.map((seat, s) => ({
      ...seat,
      placement: placements[s] ?? NOT_SEATED,
      joints: joints[s] ?? NO_JOINTS,
      carriers: carriers[s] ?? NO_SEAT_CARRIERS,
    }));
  }

  private carrierAt(placement: number): TrackOwner | null {
    const laid = this.layout.count;
    if (placement < laid) return null;
    return this.carriers[this.heldCarrier[placement - laid] ?? -1]?.model ?? null;
  }

  private seatedPiece(p: number, entry: TrackPlacement, support: TrackSupport): Seated | null {
    if (entry.rise !== 0 || entry.frame.id !== WORLD_TRACK_FRAME.id) return null;
    const piece = this.pieces[entry.piece];
    const outline = this.framed[p];
    const bottomLdu = this.spanBottom[p] ?? Number.NaN;
    if (!piece || !outline) return null;
    const seat = support.seatAt(entry.piece, piece.partFrame, entry.pose, bottomLdu);
    if (!seat) return null;
    const box = new Float64Array(OUTLINE_BOX_FLOATS);
    outlineBox(outline, box, 0);
    return {
      key: `${entry.piece}:${entry.pose.position.join(",")}:${entry.pose.heading}:${entry.yPlates}`,
      seat,
      box: {
        minX: box[0] ?? 0,
        minY: bottomLdu,
        minZ: box[1] ?? 0,
        maxX: box[2] ?? 0,
        maxY: this.spanTop[p] ?? 0,
        maxZ: box[3] ?? 0,
      },
    };
  }

  get pieceCount(): number {
    return this.layout.count;
  }

  laidMembers(): ReadonlyArray<NetworkMember> {
    const layout = this.layout;
    const members: NetworkMember[] = [];
    for (let p = 0; p < layout.count; p++) {
      const yPlates = layout.yPlates(p);
      const connectors = layout.pieces[layout.piece(p)]?.connectors ?? [];
      members.push({
        owner: LAID_TRACK_OWNER,
        piece: p,
        instance: NO_TRACK_INSTANCE,
        frame: layout.frame(p).id,
        yPlates,
        ownerFrame: POSE16_IDENTITY,
        placement: this.placements.at(p).pose,
        ends: connectors.map((pose, c) => ({
          pose,
          risePlates: layout.endYPlates(p, c) - yPlates,
        })),
      });
    }
    return members;
  }

  hasStudSurface(catalogIndex: number): boolean {
    return this.surfaces.has(catalogIndex);
  }

  pieceBottom(placement: number): number {
    const y = this.combined.yPlates(placement);
    const rest = Math.min(y, y + this.combined.rise(placement)) * PLATE_LDU;
    return this.spanBottom[placement] ?? rest;
  }

  aimedSurfaceHit(
    placement: number,
    ray: Float64Array,
    groundX: number,
    groundZ: number,
    out: Float64Array,
    found: boolean,
  ): boolean {
    const framed = this.framedSurfaces[placement];
    if (!framed) return false;
    const bottomLdu = this.spanBottom[placement] ?? 0;
    const surfaceLdu = this.spanSurface[placement] ?? 0;
    const topLdu = this.spanTop[placement] ?? 0;
    const body = rayRingLayerHit(
      ray,
      groundX,
      groundZ,
      framed.body,
      bottomLdu,
      surfaceLdu,
      out,
      found,
    );
    const raised = rayRingLayerHit(
      ray,
      groundX,
      groundZ,
      framed.raised,
      surfaceLdu,
      topLdu,
      out,
      found || body,
    );
    return body || raised;
  }

  get trackGraph(): TrackGraph {
    return this.graph;
  }

  get layoutHeights(): Pick<TrackLayout, "count" | "yPlates" | "rise"> {
    return this.combined;
  }

  pieceParts(): ReadonlyArray<KitPart> {
    return [...this.byCatalogIndex.values()];
  }

  laidPieceParts(): ReadonlyArray<KitPart> {
    const laid = new Set<number>();
    for (let p = 0; p < this.layout.count; p++) laid.add(this.layout.piece(p));
    return this.pieceParts().filter((kit) => laid.has(kit.catalogIndex));
  }

  pieceByIndex(catalogIndex: number): KitPart {
    const part = this.byCatalogIndex.get(catalogIndex);
    if (!part) throw new RangeError(`catalog piece ${catalogIndex} is not placeable`);
    return part;
  }

  countOf(catalogIndex: number): number {
    let count = 0;
    for (let p = 0; p < this.layout.count; p++) {
      if (this.layout.piece(p) === catalogIndex) count++;
    }
    return count;
  }

  pieceCounts(): ReadonlyMap<string, number> {
    const counts = new Map<string, number>();
    for (let p = 0; p < this.layout.count; p++) {
      const key = `${this.layout.piece(p)}:${this.layout.color(p) ?? ""}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  piecesIn(region: PlacementRegion | null): number[] {
    const pieces: number[] = [];
    for (let p = 0; p < this.layout.count; p++) {
      if (region !== null) {
        const origin = partCentre(this.placedAt(p));
        if (!regionHolds(region, origin.x, origin.z)) continue;
      }
      pieces.push(p);
    }
    return pieces;
  }

  laidPartCounts(): ReadonlyMap<string, LaidPartCount> {
    const counts = new Map<string, { partIndex: number; ldrawColor: number; count: number }>();
    for (let p = 0; p < this.layout.count; p++) {
      const { part } = this.placedAt(p);
      const ldrawColor = this.layout.color(p) ?? this.colors.codeAt(part.color);
      const key = `${part.partIndex}:${ldrawColor}`;
      const known = counts.get(key);
      if (known) known.count++;
      else counts.set(key, { partIndex: part.partIndex, ldrawColor, count: 1 });
    }
    return counts;
  }

  countPiece(counter: PartSink, placement: number): void {
    const { part } = this.placedAt(placement);
    counter.add(part.partIndex, this.layout.color(placement) ?? this.colors.codeAt(part.color), 1);
  }

  coincidentEndIssues(): number {
    return this.graph.issues.length;
  }

  private placedAt(placement: number): Placed {
    const layout = this.layout;
    const part = this.byCatalogIndex.get(layout.piece(placement));
    if (!part) throw new Error(`placement ${placement} is not a placeable track piece`);
    return {
      part,
      placement: this.placements.at(placement).pose,
      yPlates: layout.yPlates(placement),
      rise: layout.rise(placement),
      frame: layout.frame(placement),
    };
  }

  endPoses(): ReadonlyArray<Pose16> {
    return this.ends;
  }

  joinTargets(
    ends: ReadonlyArray<Pose16>,
    from: number | null,
  ): ReadonlyArray<ReadonlyArray<KernelJoinTarget>> {
    return this.engine().trackJoinTargets(ends, this.kit.left.delta, from);
  }

  endHeight(end: number): number {
    const plates = this.endPlates[end];
    if (plates === undefined) throw new RangeError(`there is no open end ${end}`);
    return plates;
  }

  get version(): number {
    return this.changes;
  }

  get bandsVersion(): number {
    return this.bandsChanges;
  }

  get laidVersion(): number {
    return this.laidChanges;
  }

  carriedJoins(
    ranges: ReadonlyArray<CarriedRange>,
    laidWithThem: ReadonlyArray<number>,
  ): CarriedJoins {
    const { endStart, endPlacement, endPartner } = this.graph;
    const laid = this.layout.count;
    const own = (placement: number) =>
      placement < laid
        ? laidWithThem.includes(placement)
        : ranges.some(([first, last]) => placement >= laid + first && placement < laid + last);
    let ends = 0;
    let joins = 0;
    let laidTrack = false;
    const partners: number[] = [];
    const countEnds = (fromPlacement: number, toPlacement: number) => {
      for (let end = endStart[fromPlacement] ?? 0; end < (endStart[toPlacement] ?? 0); end++) {
        const partner = endPartner[end] ?? NO_END;
        const other = partner === NO_END ? NO_END : (endPlacement[partner] ?? NO_END);
        if (other !== NO_END && own(other)) continue;
        ends++;
        if (other === NO_END) continue;
        joins++;
        if (other < laid) laidTrack = true;
        else partners.push(other);
      }
    };
    for (const [first, last] of ranges) countEnds(laid + first, laid + last);
    for (const placement of laidWithThem) {
      if (placement < laid) countEnds(placement, placement + 1);
    }
    return { ends, joins, partners, laidTrack };
  }

  openEnds(): ReadonlyArray<TrackEndView> {
    this.openEndViews ??= this.openList.map((end) => endView(end.pose, end.frame, end.yPlates));
    return this.openEndViews;
  }

  circuitSnapshot(): () => number {
    const graph = this.graph;
    return () => this.closedCircuits(graph);
  }

  closedCircuits(graph: TrackGraph = this.graph): number {
    const { placementCount, endPlacement, endPartner } = graph;
    const runs = Int32Array.from({ length: placementCount }, (_, p) => p);
    let joins = 0;
    let parts = placementCount;
    for (let end = 0; end < endPartner.length; end++) {
      const partner = endPartner[end] ?? NO_END;
      if (partner === NO_END || partner < end) continue;
      joins++;
      const first = runRoot(runs, endPlacement[end] ?? 0);
      const second = runRoot(runs, endPlacement[partner] ?? 0);
      if (first === second) continue;
      joinRuns(runs, first, second);
      parts--;
    }
    return joins - placementCount + parts;
  }

  openEndWidths(): ReadonlyArray<number | null> {
    return this.openEndWidthList;
  }

  trackJoins(): ReadonlyArray<TrackJoinView> {
    if (this.joinViews.graph === this.graph) return this.joinViews.joins;
    const { endPlacement, endConnector, endPartner, endXLdu, endZLdu, endHeading, endYPlates } =
      this.graph;
    const joins: TrackJoinView[] = [];
    for (let end = 0; end < endPartner.length; end++) {
      const partner = endPartner[end] ?? NO_END;
      if (partner === NO_END || partner < end) continue;
      const placement = endPlacement[end] ?? 0;
      joins.push({
        xLdu: endXLdu[end] ?? 0,
        zLdu: endZLdu[end] ?? 0,
        yPlates: endYPlates[end] ?? GROUND_PLATES,
        headingRadians: (endHeading[end] ?? 0) * HEADING_RADIANS,
        widthLdu: this.trackWidthAt(placement, endConnector[end] ?? 0),
        placements: [placement, endPlacement[partner] ?? 0],
      });
    }
    this.joinViews = { graph: this.graph, joins };
    return joins;
  }

  private trackWidthAt(placement: number, connector: number): number | null {
    const index = this.combined.piece(placement);
    const ownFace = this.faceWidths[index]?.[connector] ?? null;
    if (ownFace !== null) return ownFace;
    const system = this.pieces[index]?.system;
    return system === undefined ? null : (this.endWidths.get(system) ?? null);
  }

  openEndsJoining(
    ends: ReadonlyArray<TrackEnd>,
    moving: ReadonlySet<number> = NO_PLACEMENTS,
  ): ReadonlyArray<number> {
    const joined: number[] = [];
    for (const end of ends) {
      for (const index of this.openEndsAt(endKeyOf(end.pose, end.yPlates))) {
        const open = this.ends[index];
        if (!open || !posesJoin16(open, end.pose) || joined.includes(index)) continue;
        if (this.aloneAtPoint(index, moving)) joined.push(index);
      }
    }
    return joined.toSorted((a, b) => a - b);
  }

  pieceEndsAt(catalogIndex: number, pose: Pose16, yPlates: number, rise: number): TrackEnd[] {
    const spec = this.pieceSpecs[catalogIndex];
    if (!spec) throw new RangeError(`track piece ${catalogIndex} is not in the piece table`);
    const placement = { piece: catalogIndex, pose, yPlates, rise, frame: WORLD_TRACK_FRAME };
    return pieceEnds(spec, placement).ends.map((end) => ({
      pose: end.pose,
      yPlates: end.yPlates,
      frame: WORLD_TRACK_FRAME,
    }));
  }

  endPointsMoved(
    marks: ReadonlyArray<TrackEndPoint>,
    moving: ReadonlySet<number>,
    dx: number,
    dz: number,
  ): ReadonlyArray<TrackEndPoint | null> {
    if (marks.length === 0) return [];
    const pieces = Array.from({ length: this.combined.count }, (_, placement) => {
      const entry = this.placements.at(placement);
      const spec = this.combined.pieces[entry.piece];
      return {
        pose: entry.pose,
        connectors: spec?.connectors ?? [],
        frameX: entry.frame.xLdu,
        frameZ: entry.frame.zLdu,
        moving: moving.has(placement),
      };
    });
    return movedTrackMarks(this.engine(), marks, dx, dz, pieces);
  }

  writeCarryLayers(words: number[], connectorOwner: (key: string) => number | undefined): void {
    const buffer = new DataView(new ArrayBuffer(8));
    const float = (value: number): void => {
      buffer.setFloat64(0, value, true);
      words.push(buffer.getUint32(0, true), buffer.getUint32(4, true));
    };
    words.push(this.layout.count);
    for (let p = 0; p < this.layout.count; p++) {
      const entry = this.placements.at(p);
      const owner = connectorOwner(laidPieceKey(entry));
      words.push(owner === undefined ? 0 : 1, owner ?? 0);
      float(this.spanBottom[p] ?? Number.NaN);
      float(this.spanSurface[p] ?? Number.NaN);
      float(this.spanTop[p] ?? Number.NaN);
      float(Math.min(entry.yPlates, entry.yPlates + entry.rise) * PLATE_LDU);
      const outline = this.framed[p];
      const body = this.framedSurfaces[p]?.body;
      const rings = body && body.length > 0 ? body : outline ? [outline] : [];
      words.push(rings.length);
      for (const ring of rings) {
        words.push(ring.length / 2);
        for (const value of ring) float(value);
      }
    }
  }

  laidOutlines(topLdu: number): number[] {
    const outlines = [topLdu];
    for (let p = 0; p < this.layout.count; p++) {
      const outline = this.framed[p];
      if (!outline) continue;
      outlines.push(this.spanBottom[p] ?? 0, outline.length / 2);
      for (const value of outline) outlines.push(value);
    }
    return outlines;
  }

  laidStudSetKey(placement: number): string {
    return laidPieceKey(this.placements.at(placement));
  }

  studTableAt(
    { piece, yPlates, rise }: Pick<TrackPlacement, "piece" | "yPlates" | "rise">,
    pose: Pose16,
  ): ConnectorTable | null {
    const support = this.support;
    const surface = rise === 0 ? this.surfaces.get(piece) : undefined;
    if (!support || !surface) return null;
    const surfaceLdu = surface.surfaceLdu + yPlates * PLATE_LDU;
    return this.latticeStudTable({ piece, pose, frame: WORLD_TRACK_FRAME }, surfaceLdu, support);
  }

  laidConnectorSets(): ReadonlyArray<LatticeStudSet> {
    if (this.laidSetList) return this.laidSetList;
    const sets: LatticeStudSet[] = [];
    this.latticeStudSets(sets);
    this.laidSetList = sets;
    return sets;
  }

  gaps(): ReadonlyArray<TrackGapView> {
    this.gapViews ??= this.gapList.map((gap) => {
      const endA = this.openList[gap.a];
      const endB = this.openList[gap.b];
      const a = endA?.pose ?? POSE16_IDENTITY;
      const b = endB?.pose ?? POSE16_IDENTITY;
      const viewA = endView(a, endA?.frame ?? WORLD_TRACK_FRAME, endA?.yPlates ?? GROUND_PLATES);
      const viewB = endView(b, endB?.frame ?? WORLD_TRACK_FRAME, endB?.yPlates ?? GROUND_PLATES);
      const theta = a.heading * HEADING_RADIANS;
      const dx = (viewB.xLdu - viewA.xLdu) / STUD_LDU;
      const dz = (viewB.zLdu - viewA.zLdu) / STUD_LDU;
      return {
        a: viewA,
        b: viewB,
        xStuds: viewA.xLdu / STUD_LDU,
        zStuds: viewA.zLdu / STUD_LDU,
        gapStuds: gap.gapLdu / STUD_LDU,
        aheadStuds: dx * Math.cos(theta) + dz * Math.sin(theta),
        asideStuds: dz * Math.cos(theta) - dx * Math.sin(theta),
        headingErrorSteps: gap.headingErrorSteps,
        headingErrorDegrees: (gap.headingErrorSteps * 360) / ZETA16_ORDER,
      };
    });
    return this.gapViews;
  }

  routes(): ReadonlyArray<TrackRouteView> {
    const routes: TrackRouteView[] = [];
    const layout = this.combined;
    for (let p = 0; p < layout.count; p++) {
      for (const route of this.pieces[layout.piece(p)]?.routes ?? []) {
        routes.push({
          from: endView(
            layout.connectorPose(p, route.from),
            layout.frame(p),
            layout.endYPlates(p, route.from),
          ),
          to: endView(
            layout.connectorPose(p, route.to),
            layout.frame(p),
            layout.endYPlates(p, route.to),
          ),
        });
      }
    }
    return routes;
  }

  adoptPieces(pieces: ReadonlyArray<DerivedTrackPiece>): void {
    if (pieces.length === 0) return;
    pieces.forEach(({ outline }, i) => {
      if (outline) this.planEdges.set(this.pieces.length + i, new OutlineEdges(outline));
    });
    this.pieces = [...this.pieces, ...pieces];
    this.pieceSpecs = [...this.pieceSpecs, ...pieces.map(pieceSpec)];
    this.faceWidths = [...this.faceWidths, ...pieces.map(connectorFaceWidths)];
    this.catalogRails = this.railsOf(this.pieces);
    this.railMeetings = null;
  }

  private railsOf(pieces: ReadonlyArray<TrackPiece>): Uint8Array {
    return Uint8Array.from(pieces, (piece) => pieceRails(piece.connectors, this.contactColors));
  }

  syncHeld(held: ReadonlyArray<FramedTrackPiece>, carriers: ReadonlyArray<TrackCarrier>): void {
    const heldCarrier = new Int32Array(held.length);
    let next = 0;
    carriers.forEach((carrier, c) => {
      heldCarrier.fill(c, next, next + carrier.held);
      next += carrier.held;
    });
    if (next !== held.length) {
      throw new Error(`the carriers hold ${next} track pieces, not the ${held.length} given`);
    }
    this.held = held;
    this.carriers = carriers;
    this.heldCarrier = heldCarrier;
    for (const carrier of carriers) {
      this.carrierLayers.set(carrier.model, carrier.layer);
    }
    this.adoptHeldFrames();
    this.carrierSkips = [];
    this.heldStale = true;
    this.recomputeEnds();
  }

  runFrame(offset: RunOffset | undefined): TrackFrame {
    if (!offset) return WORLD_TRACK_FRAME;
    const key = runKey(offset);
    let frame = this.restoredFrames.get(key);
    if (!frame) {
      const { xLdu, zLdu } = offset;
      frame = { id: RESTORED_FRAME_BASE + this.restoredFrames.size, xLdu, zLdu };
      this.restoredFrames.set(key, frame);
    }
    return frame;
  }

  piecePose({ pose, frame }: Pick<TrackPieceAt, "pose" | "frame">): PiecePose {
    if (!frame) return pose;
    const key = runKey(frame);
    let run = this.turnableRuns.get(key);
    if (!run) {
      run = turnableRun(this.engine().everyTurn(frame.xLdu, frame.zLdu));
      this.turnableRuns.set(key, run);
    }
    return piecePose(pose, run);
  }

  private adoptHeldFrames(): void {
    const laid: TrackPieceAt[] = [];
    for (let p = 0; p < this.layout.count; p++) {
      if (this.layout.frame(p).id !== WORLD_TRACK_FRAME.id) laid.push(this.laidPiece(p));
    }
    if (laid.length === 0) return;
    const moving = [...this.adoptedFrames(laid, this.held)]
      .map(([k, frame]) => [laid[k]?.index ?? k, frame] as const)
      .filter(([p, frame]) => this.layout.frame(p).id !== frame.id);
    for (const [p, frame] of moving) this.reframe(p, this.runFrame(frame));
    for (const [p, frame] of moving) this.reframe(p, frame);
  }

  private adoptedFrames(
    laid: ReadonlyArray<TrackPieceAt>,
    held: ReadonlyArray<FramedTrackPiece>,
  ): ReadonlyMap<number, TrackFrame> {
    const adopted = new Map<number, TrackFrame>();
    const loose = new Map<number, ReadonlyArray<string>>();
    const laidAt = new Map<string, number[]>();
    laid.forEach(({ piece, pose, yPlates, rise, frame }, p) => {
      if (!frame) return;
      const ends = this.runEnds(frame, piece, pose, yPlates, rise);
      loose.set(
        p,
        ends.map(({ faces }) => faces),
      );
      for (const { key } of ends) laidAt.set(key, [...(laidAt.get(key) ?? []), p]);
    });
    if (loose.size === 0) return adopted;
    const runs = held.filter((piece) => piece.frame.id !== WORLD_TRACK_FRAME.id);
    for (const { frame, catalogIndex, placement, yPlates } of runs) {
      const reached = this.runEnds(frame, catalogIndex, placement, yPlates, 0).map(
        ({ faces }) => faces,
      );
      for (const key of reached) {
        for (const p of laidAt.get(key) ?? []) {
          reached.push(...(loose.get(p) ?? []));
          if (loose.delete(p)) adopted.set(p, frame);
        }
      }
    }
    for (const p of loose.keys()) {
      const own = laid[p]?.frame ?? WORLD_TRACK_FRAME;
      const run = runs.find(({ frame }) => runKey(frame) === runKey(own));
      adopted.set(p, run?.frame ?? this.runFrame(own));
    }
    return adopted;
  }

  private runEnds(
    frame: TrackFrame,
    piece: number,
    pose: Pose16,
    yPlates: number,
    rise: number,
  ): ReadonlyArray<{ readonly key: string; readonly faces: string }> {
    return this.pieceEndsAt(piece, pose, yPlates, rise).map((end) => {
      const at = `${runKey(frame)}@${endKeyOf(end.pose, end.yPlates)}`;
      const { heading } = end.pose;
      return {
        key: `${at}@${normalizeHeading16(heading)}`,
        faces: `${at}@${normalizeHeading16(heading + HALF_TURN_16)}`,
      };
    });
  }

  private reframe(p: number, frame: TrackFrame): void {
    if (this.layout.frame(p).id === frame.id) return;
    const at = this.laidPiece(p);
    this.layout.remove(p);
    this.layout.insert(
      p,
      at.piece,
      at.pose,
      at.yPlates,
      at.rise,
      frame,
      at.layer,
      at.group,
      at.color,
    );
    this.placements.replace(p, contentOf(this.layout, p));
  }

  gappedEnds(): ReadonlySet<number> {
    this.gappedSet ??= new Set(this.gapList.flatMap((gap) => [gap.a, gap.b]));
    return this.gappedSet;
  }

  bomLines(): ReadonlyArray<TrackBomLine> {
    this.bomList ??= this.countBomLines();
    return this.bomList;
  }

  private countBomLines(): ReadonlyArray<TrackBomLine> {
    const lines = new Map<string, TrackBomLine>();
    for (const kit of this.pieceParts()) {
      const { element, title } = this.pieceSet.element(kit.catalogIndex);
      const count = this.countOf(kit.catalogIndex);
      const line = lines.get(element);
      lines.set(element, { piece: element, title, count: (line?.count ?? 0) + count });
    }
    return [...lines.values()].filter(
      (line) => line.count > 0 || this.kitParts().some((k) => k.piece.part === line.piece),
    );
  }

  modelNearMiss(
    model: KernelModelAt,
    local: Pose16,
    localPlates: number,
    end: Pose16,
  ): TrackFitMiss | null {
    const studs = this.endStuds();
    const at = zeta16ToStuds(end.position);
    const kernel = this.engine();
    const from = model;
    const scratch = this.missScratch;
    let best = -1;
    let bestRank = Number.POSITIVE_INFINITY;
    let bestApart = Number.POSITIVE_INFINITY;
    for (let index = 0; index < this.ends.length; index++) {
      const open = this.ends[index];
      if (!open) continue;
      const apart = planeHypot((studs[2 * index] ?? 0) - at.x, (studs[2 * index + 1] ?? 0) - at.z);
      if (apart * STUD_LDU > NEAR_MISS_RADIUS_LDU) continue;
      const plates = this.endPlates[index] ?? GROUND_PLATES;
      if (!kernel.trackEndFit(from, local, localPlates, open, plates, scratch)) continue;
      const rank = missRank(scratch);
      if (rank < bestRank || (rank === bestRank && apart < bestApart)) {
        best = index;
        bestRank = rank;
        bestApart = apart;
      }
    }
    if (best < 0) return null;
    const open = this.ends[best];
    if (!open) return null;
    kernel.trackEndFit(
      from,
      local,
      localPlates,
      open,
      this.endPlates[best] ?? GROUND_PLATES,
      scratch,
    );
    const owner = this.endOwners[best] ?? -1;
    const subjects = [trackPieceSubject(owner, this.blockerPiece(owner)?.label ?? null)];
    const reasons = missReasons(scratch, subjects);
    const fit = scratch.fitted
      ? {
          x: scratch.fit.x * STUD_LDU,
          z: scratch.fit.z * STUD_LDU,
          yPlates: scratch.fit.plates,
          rot: scratch.fit.rot,
        }
      : null;
    return { reasons, fit };
  }

  meetsOpenEnd(end: Pose16, yPlates: number): boolean {
    return this.openEndsAt(endKeyOf(end, yPlates)).some((index) => {
      const open = this.ends[index];
      return open !== undefined && this.endJoinable[index] === true && posesJoin16(open, end);
    });
  }

  private mixedRails(): MixedRails {
    this.railMeetings ??= MixedRails.of(this.engine(), this.pieces, this.railHeads, this.railRides);
    return this.railMeetings;
  }

  mixedRailsOf(carried: ReadonlyArray<HeldTrackPiece>): CarriedRails {
    let known = this.carriedRails.get(carried);
    if (!known) {
      known = new CarriedRails(
        this.railSet(
          carried.map((piece) => ({
            catalogIndex: piece.catalogIndex,
            placement: piece.placement,
            plates: piece.yPlates,
            rise: 0,
          })),
        ),
      );
      this.carriedRails.set(carried, known);
    }
    return known;
  }

  mixedRailsMeeting(
    carried: CarriedRails,
    frame: Pose16,
    yPlates: number,
    leaving: ReadonlySet<number> = NO_REPLACED,
  ): RailMismatch | null {
    const joins = this.mixedJoinsOf(carried.placed(frame, yPlates), leaving);
    return joins.find((join) => join.mixedSystems) ?? joins[0] ?? null;
  }

  carriedRailsOf(moved: ReadonlyArray<MixedRailPiece>): CarriedRails {
    return new CarriedRails(this.railSet(moved));
  }

  heldMixedRails(arrangement: TrackArrangement, snap: PieceSnap): ReadonlyArray<RailMismatch> {
    const shown = this.heldRails;
    if (
      shown &&
      shown.arrangement === arrangement &&
      shown.snap === snap &&
      shown.graph === this.graph
    ) {
      return shown.found;
    }
    let rails = this.arrangementRails.get(arrangement);
    if (!rails) {
      rails = new CarriedRails(
        this.railSet(
          arrangement.pieces.map((piece) => ({
            catalogIndex: piece.piece,
            placement: piece.placement,
            plates: 0,
            rise: 0,
          })),
        ),
      );
      this.arrangementRails.set(arrangement, rails);
    }
    const found = this.mixedJoinsOf(rails.placed(snap.placement, snap.yPlates), snap.replaces);
    this.heldRails = { arrangement, snap, graph: this.graph, found };
    return found;
  }

  private railSet(pieces: ReadonlyArray<MixedRailPiece>): MixedRailSet {
    const ends: Pose16[] = [];
    const endPlates: number[] = [];
    const start = new Int32Array(pieces.length + 1);
    pieces.forEach((piece, i) => {
      start[i] = ends.length;
      const connectors = this.pieces[piece.catalogIndex]?.connectors.length ?? 0;
      for (let c = 0; c < connectors; c++) {
        ends.push(this.connectorPose(piece.catalogIndex, piece.placement, c));
        endPlates.push(c === RAMP_HIGH_END ? piece.plates + piece.rise : piece.plates);
      }
      start[i + 1] = ends.length;
    });
    const { partner } = this.engine().networkAmong(
      ends.map((pose, e) => ({
        pose,
        yPlates: endPlates[e] ?? GROUND_PLATES,
        frame: WORLD_TRACK_FRAME.id,
      })),
    );
    const owner = new Int32Array(ends.length);
    pieces.forEach((_, i) => owner.fill(i, start[i] ?? 0, start[i + 1] ?? 0));
    return {
      pieces,
      ends,
      endPlates: Int16Array.from(endPlates),
      partner: Int32Array.from(ends, (_, e) => {
        const met = partner[e];
        return met === undefined || met === NOT_JOINED ? NO_END : met;
      }),
      start,
      owner,
    };
  }

  private graphEndKeys(): ReadonlyMap<string, ReadonlyArray<number>> {
    const graph = this.graph;
    if (this.railGraphKeysFrom === graph && this.railGraphKeys) return this.railGraphKeys;
    const keyed = new Map<string, number[]>();
    for (let end = 0; end < graph.endCount; end++) {
      if (graph.endFrame[end] !== WORLD_TRACK_FRAME.id) continue;
      const owner = graph.endPlacement[end] ?? 0;
      const connector = graph.endConnector[end] ?? 0;
      const entry = this.placements.at(owner);
      let known = this.placementEndKeys.get(entry);
      if (known === undefined) {
        known = [];
        this.placementEndKeys.set(entry, known);
      }
      const key = (known[connector] ??= endKeyOf(
        this.combined.connectorPose(owner, connector),
        graph.endYPlates[end] ?? GROUND_PLATES,
      ));
      const list = keyed.get(key);
      if (list) list.push(end);
      else keyed.set(key, [end]);
    }
    this.railGraphKeys = keyed;
    this.railGraphKeysFrom = graph;
    return keyed;
  }

  private mixedJoinsOf(
    set: MixedRailSet,
    leaving: ReadonlySet<number>,
    named: ReadonlySet<number> = NO_REPLACED,
  ): ReadonlyArray<RailMismatch> {
    const rails = this.mixedRails();
    const graph = this.graph;
    const keys = this.graphEndKeys();
    let found: RailMismatch[] | null = null;
    for (let i = 0; i < set.pieces.length; i++) {
      const piece = set.pieces[i];
      const spec = piece && this.pieces[piece.catalogIndex];
      if (!piece || !spec) continue;
      const first = set.start[i] ?? 0;
      for (let e = first; e < (set.start[i + 1] ?? 0); e++) {
        const end = set.ends[e];
        if (!end) continue;
        const within = set.partner[e] ?? NO_END;
        if (within !== NO_END) {
          const j = set.owner[within] ?? NO_END;
          const other = set.pieces[j];
          const metPiece = other && this.pieces[other.catalogIndex];
          const metConnector = within - (set.start[j] ?? 0);
          if (
            !other ||
            !metPiece ||
            !rails.mixed(piece.catalogIndex, e - first, other.catalogIndex, metConnector)
          ) {
            continue;
          }
          const swap = named.has(i) ? false : named.has(j) || within < e;
          const joined = swap
            ? this.railJoin(metPiece, metConnector, spec, e - first)
            : this.railJoin(spec, e - first, metPiece, metConnector);
          const at = swap ? j : i;
          const shown = named.has(at)
            ? this.namedJoin(swap ? other.catalogIndex : piece.catalogIndex, joined)
            : joined;
          found ??= [];
          if (!found.some((one) => one.piece === shown.piece && one.run === shown.run)) {
            found.push(shown);
          }
          continue;
        }
        const at = keys.get(endKeyOf(end, set.endPlates[e] ?? GROUND_PLATES));
        if (!at) continue;
        let staying = 0;
        let metEnd = NO_END;
        for (const other of at) {
          const owner = graph.endPlacement[other] ?? 0;
          if (leaving.has(owner)) continue;
          staying++;
          const partner = graph.endPartner[other] ?? NO_END;
          if (partner !== NO_END && !leaving.has(graph.endPlacement[partner] ?? 0)) continue;
          const pose = this.combined.connectorPose(owner, graph.endConnector[other] ?? 0);
          if (posesJoin16(pose, end)) metEnd = other;
        }
        if (metEnd === NO_END || staying !== 1) continue;
        const owner = graph.endPlacement[metEnd] ?? 0;
        const met = this.combined.piece(owner);
        const metPiece = this.pieces[met];
        if (!metPiece) continue;
        const metEndConnector = graph.endConnector[metEnd] ?? 0;
        const mixedSystems = rails.mixed(piece.catalogIndex, e - first, met, metEndConnector);
        if (!mixedSystems) {
          if (named.size > 0) continue;
          if (!rails.differs(piece.catalogIndex, e - first, met, metEndConnector)) continue;
        }
        const joined = {
          ...this.railJoin(spec, e - first, metPiece, metEndConnector),
          mixedSystems,
        };
        const shown = named.has(i) ? this.namedJoin(piece.catalogIndex, joined) : joined;
        found ??= [];
        if (!found.some((other) => other.piece === shown.piece && other.run === shown.run)) {
          found.push(shown);
        }
      }
    }
    return found ?? NO_MISMATCHES;
  }

  private namedJoin(catalogIndex: number, joined: RailMismatch): RailMismatch {
    const { element, title } = this.pieceSet.element(catalogIndex);
    return {
      ...joined,
      piece: trackPieceName(this.displayTitle(element, title)),
      part: this.pieceSet.partNumber(catalogIndex),
    };
  }

  private railJoin(
    piece: TrackPiece,
    pieceEnd: number,
    run: TrackPiece,
    runEnd: number,
  ): RailMismatch {
    const pieceRail = railPartAt(piece, pieceEnd);
    const runRail = railPartAt(run, runEnd);
    return {
      piece: this.systemName(piece),
      part: "",
      run: this.systemName(run),
      pieceRailsLdu: pieceRail === null ? null : (this.railHeadWidths.get(pieceRail) ?? null),
      runRailsLdu: runRail === null ? null : (this.railHeadWidths.get(runRail) ?? null),
      mixedSystems: true,
    };
  }

  private aloneAtPoint(index: number, without: ReadonlySet<number>): boolean {
    if (without.has(this.endOwners[index] ?? NO_END)) return false;
    if (without.size === 0) return this.endJoinable[index] === true;
    let others = 0;
    for (
      let at = this.endsAtPoint[index] ?? index;
      at !== index;
      at = this.endsAtPoint[at] ?? index
    ) {
      if (!without.has(this.endOwners[at] ?? NO_END)) others++;
    }
    return others === 0;
  }

  private openEndsAt(key: string): ReadonlyArray<number> {
    let keyed = this.openEndKeys;
    if (!keyed) {
      keyed = new Map();
      for (let index = 0; index < this.ends.length; index++) {
        const open = this.ends[index];
        if (!open) continue;
        const at = endKeyOf(open, this.endPlates[index] ?? GROUND_PLATES);
        const list = keyed.get(at);
        if (list) list.push(index);
        else keyed.set(at, [index]);
      }
      this.openEndKeys = keyed;
    }
    return keyed.get(key) ?? NO_OPEN_ENDS;
  }

  private endStuds(): Float64Array {
    let studs = this.endStudFloats;
    if (!studs) {
      studs = new Float64Array(2 * this.ends.length);
      for (let index = 0; index < this.ends.length; index++) {
        const end = this.ends[index];
        if (!end) continue;
        const at = zeta16ToStuds(end.position);
        studs[2 * index] = at.x;
        studs[2 * index + 1] = at.z;
      }
      this.endStudFloats = studs;
    }
    return studs;
  }

  joinedPairs(): number {
    return this.graph.joinCount;
  }

  private movePart(move: TrackMove): KitPart {
    return this.placeablePiece(move.piece.id);
  }

  setEndReach(reachLdu: number): void {
    this.endReachLdu = Number.isFinite(reachLdu)
      ? Math.max(END_PICK_FLOOR_LDU, reachLdu)
      : END_PICK_FLOOR_LDU;
  }

  holdLevel(holds: LevelHold | null): void {
    this.levelHold = holds;
  }

  endNear(
    xLdu: number,
    zLdu: number,
    except: number | null,
    aheadReachLdu = this.endReachLdu,
    joined: number | null = null,
  ): number | null {
    const studs = this.endStuds();
    const holds = this.levelHold;
    let best = NO_END;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let slot = 0; slot + 1 < studs.length; slot += 2) {
      const index = slot >> 1;
      if (index === except || !this.endJoinable[index]) continue;
      if (holds !== null && !holds(this.pieceBottom(this.endOwners[index] ?? 0))) continue;
      const dx = xLdu - (studs[slot] ?? 0) * STUD_LDU;
      const dz = zLdu - (studs[slot + 1] ?? 0) * STUD_LDU;
      const distance = planeHypot(dx, dz);
      const reach = reachToward(this.ends[index]?.heading ?? 0, dx, dz, aheadReachLdu);
      const slack = index === joined ? JOINED_END_SLACK_LDU : 0;
      if (distance > bestDistance || distance > reach + slack) continue;
      bestDistance = distance;
      best = index;
    }
    return best === NO_END ? null : best;
  }

  get smart(): boolean {
    return this.smartOn;
  }

  setSmart(on: boolean): void {
    if (on) {
      prepareTurnSequences(this.active.kit);
    }
    this.smartOn = on;
  }

  beginDrag(
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
    smart: SmartDragOptions = ANY_PIECE_LIFTS,
  ): void {
    const ends: DragEnds = {
      near: (x, z, except, joined) => this.endNear(x, z, except, END_PICK_FLOOR_LDU, joined),
      entered: (stroke, except) => this.entered(stroke, except),
      retraced: (stroke, start, reachLdu) => this.retraced(stroke, start, reachLdu),
      level: (end) => this.endHeight(end) === this.dragPlates,
      onTrack: (x, z) => this.trackUnder(x, z, null) !== null,
      catches: (end, x, z, joined) => {
        const at = zeta16ToStuds(end.position);
        const dx = x - at.x * STUD_LDU;
        const dz = z - at.z * STUD_LDU;
        const reach = reachToward(end.heading, dx, dz, END_PICK_FLOOR_LDU);
        return planeHypot(dx, dz) <= reach + (joined ? JOINED_END_SLACK_LDU : 0);
      },
      pose: (end) => {
        const pose = this.ends[end];
        if (!pose) throw new RangeError(`open end ${end} is out of range`);
        return pose;
      },
      placement: (end) => this.endOwners[end],
    };
    const from = this.endNear(hitX, hitZ, null);
    this.dragPlates = from === null ? this.heightPlates : this.endHeight(from);
    const band = this.bands.laying(this.dragPlates, this.dragPlates);
    const level = this.dragPlates === this.heightPlates;
    this.drag = new TrackDrag(
      this.active.closures.closeWhole,
      this.active.router,
      ends,
      this.laidRunEnd,
      { hitX, hitZ, latticeX, latticeZ },
      from,
      band.field,
      band.pending,
      this.smartOn && level ? this.smartRun(smart) : null,
      level ? (field, blocker) => this.smartSkip(field, blocker, smart.liftRefusal) : null,
      this.smartOn && level ? this.laidLiftRefusal(smart.liftRefusal) : null,
    );
    this.drag.armRamps(this.armRamp);
  }

  private readonly clearedFor = new WeakMap<DragField, SupportSite["clears"]>();

  private laidLiftRefusal(liftRefusal: LiftRefusalOf): LiftRefusalOf {
    const laid = this.layout.count;
    return (placement) => (placement < laid ? liftRefusal(placement) : null);
  }

  private clearedBlock(field: DragField, yPlates: number): void {
    if (!this.modelMeets || field.support.clears) return;
    field.support.clears = (blocker, frame, xStuds, zStuds, heading, skips) =>
      this.clearsModel(
        field,
        blocker,
        this.movePart(frame.move),
        xStuds,
        zStuds,
        heading,
        yPlates,
        skips,
      );
  }

  private readonly rampInputs = new TrackRampInputs();
  private rampKitOf: StrokeRouter | null = null;
  private rampSupportOf: TrackSupport | null = null;

  private rampKit(): void {
    const { router, kit } = this.active;
    const engine = this.dragEngine();
    const handle = router.kitHandle(engine);
    const support = this.support;
    if (!support) return;
    if (this.rampKitOf === router && this.rampSupportOf === support) return;
    this.rampKitOf = router;
    this.rampSupportOf = support;
    const parts = this.pieces.map((piece, catalogIndex) => {
      const part = this.byCatalogIndex.get(catalogIndex);
      return {
        catalogIndex,
        partFrame: piece.partFrame,
        connectors: part?.def.connectors ?? [],
        origins: support.undersideOrigins(catalogIndex),
      };
    });
    this.rampInputs.useKit({
      engine,
      kit: handle,
      moves: [kit.straight, kit.left, kit.right],
      parts,
      partOf: (move) => this.movePart(move).catalogIndex,
    });
  }

  private readonly armRamp = (field: DragField, target: number | null): void => {
    this.rampKit();
    const toward = target === null ? this.heightPlates : this.endHeight(target);
    this.rampInputs.arm(this.bands, field, this.dragPlates, toward, this.risePerPiece);
  };

  private clearsModel(
    field: DragField,
    blocker: number,
    part: KitPart,
    xStuds: number,
    zStuds: number,
    heading: number,
    yPlates: number,
    skips: ObstacleSkips,
  ): boolean {
    const owner = field.solidOwner(blocker);
    const meets = this.modelMeets;
    if (owner === NO_OBSTACLE || !meets) return false;
    const { xLdu, zLdu } = field.runFrame;
    if (meets(owner, part, xStuds + xLdu / STUD_LDU, zStuds + zLdu / STUD_LDU, heading, yPlates)) {
      return false;
    }
    field.pushOwnerIds(owner, skips);
    return true;
  }

  private placementStuds(placement: Pose16): Float64Array {
    zeta16StudsInto(placement.position, null, this.pieceCoefficients, this.pieceStuds);
    return this.pieceStuds;
  }

  private smartSkip(
    field: DragField,
    blocker: number,
    liftRefusal: LiftRefusalOf,
  ): SmartSkip | null {
    const placement = field.placementOf(blocker);
    if (placement === null) return null;
    if (placement >= this.layout.count) return this.smartOn ? this.carrierSkip(placement) : null;
    if (this.smartOn || !this.atDragHeight(placement)) return null;
    return liftRefusal(placement) === null ? SMART_OFF : null;
  }

  private atDragHeight(placement: number): boolean {
    const { endStart, endYPlates } = this.graph;
    const last = endStart[placement + 1] ?? 0;
    for (let end = endStart[placement] ?? 0; end < last; end++) {
      if ((endYPlates[end] ?? GROUND_PLATES) === this.dragPlates) return true;
    }
    return false;
  }

  private levelWithDrag(placement: number): boolean {
    return this.layout.rise(placement) === 0 && this.layout.yPlates(placement) === this.dragPlates;
  }

  private carrierSkip(placement: number): SmartSkip | null {
    const index = this.heldCarrier[placement - this.layout.count] ?? -1;
    const carrier = this.carriers[index];
    if (!carrier) return null;
    let skip = this.carrierSkips[index];
    if (!skip) {
      skip = { kind: "model", label: carrier.model.placeable.label };
      this.carrierSkips[index] = skip;
    }
    return skip;
  }

  private smartRun({ liftRefusal, thirdParty }: SmartDragOptions): SmartRun {
    prepareTurnSequences(this.active.kit);
    const straightStuds = Number(this.active.outlines.kit.straightStuds);
    return new SmartRun(
      this.active.router,
      this.active.outlines,
      {
        partName: (catalogIndex) => {
          const { piece } = this.pieceByIndex(catalogIndex);
          return this.displayTitle(piece.part, piece.title);
        },
        crossingsNear: (placement) => this.fitsNear(placement, thirdParty, "crossing"),
        turnoutsNear: (placement) => this.fitsNear(placement, thirdParty, "turnout"),
        turnoutsAlong: (placement) => this.fitsNear(placement, thirdParty, "turnout", true),
        strokeLines: (start, asked, stroke, reachable) =>
          this.strokeLines(start, asked, stroke, reachable),
        onLaidTrack: (x, z) => this.onLaidTrack(x, z),
        dropsBranch: (branched, aim, finished) =>
          this.engine().trackBranchEnd(branched, aim, finished),
        pieceAt: (x, z) => this.pieceAt(x, z),
        endAhead: (placement, x, z) => this.endAhead(placement, x, z),
        curved: (placement) => this.curved(placement),
        atDragHeight: (placement) => this.atDragHeight(placement),
        offCrossoverSpacing: (a, b) => this.offCrossoverSpacing(a, b),
        fitMissed: (anchor, entry) => this.kernel.trackFitMiss(anchor, entry, straightStuds),
        branchSide: (asked) => this.engine().trackBranchSide(asked),
        shortCrossingApproach: (stroke, crossing) =>
          this.engine().drag.shortCrossingApproach(stroke, crossing),
        beside: (placement) => placement < this.graph.placementCount,
        frameOf: (placement) =>
          placement < 0 ? WORLD_TRACK_FRAME : this.combined.frame(placement),
        planningIn: (frame) => {
          this.planningFrame = frame;
        },
      },
      this.layout.count,
      (placement) => liftRefusal(placement) === null,
      this.closureEngine,
    );
  }

  private strokeLines(
    start: number,
    asked: Pick<KernelStrokeLines, "kind" | "fromArc" | "blockedArc" | "maxLengthLdu">,
    stroke: StrokePath,
    reachable: (placement: number) => boolean,
  ): KernelStrokeLine | null {
    this.freshSmartFits();
    const engine = this.engine();
    const { combined } = this;
    const cache = this.strokeCache;
    if (
      cache.generation === 0 ||
      cache.engine !== engine ||
      cache.combined !== combined ||
      cache.graph !== this.graph ||
      cache.boxes !== this.pieceBoxes ||
      cache.changes !== this.changes ||
      cache.bands !== this.bandsVersion ||
      cache.tables !== this.tablesChanged
    ) {
      cache.generation = ++strokeCacheGeneration;
      cache.engine = engine;
      cache.combined = combined;
      cache.graph = this.graph;
      cache.boxes = this.pieceBoxes;
      cache.changes = this.changes;
      cache.bands = this.bandsVersion;
      cache.tables = this.tablesChanged;
      cache.sent = new Uint8Array(combined.count);
      cache.seen = new Uint32Array(combined.count);
      cache.queue = new Int32Array(combined.count);
      cache.epoch = 0;
      cache.shared.clear();
    }
    const points = new Float64Array(stroke.points * 3);
    stroke.copyInto(points, 0);
    const frame = { x: this.planningFrame.xLdu, z: this.planningFrame.zLdu };
    const bounds = cache.bounds;
    bounds[0] = Number.POSITIVE_INFINITY;
    bounds[1] = Number.POSITIVE_INFINITY;
    bounds[2] = Number.NEGATIVE_INFINITY;
    bounds[3] = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < points.length; i += 3) {
      const x = (points[i] ?? 0) + frame.x;
      const z = (points[i + 1] ?? 0) + frame.z;
      bounds[0] = Math.min(bounds[0] ?? x, x);
      bounds[1] = Math.min(bounds[1] ?? z, z);
      bounds[2] = Math.max(bounds[2] ?? x, x);
      bounds[3] = Math.max(bounds[3] ?? z, z);
    }
    let pieces = NO_STROKE_DATA;
    let pieceCount = 0;
    let reachability = NO_STROKE_DATA;
    if (cache.sent[start] !== 1) {
      cache.initial[0] = start;
      pieceCount = this.packStrokePieces(
        cache.initial,
        1,
        start,
        asked.kind === "leave",
        reachable,
      );
      pieces = this.packedStrokeData(pieceCount);
    }
    for (;;) {
      const out = engine.trackStrokeLines({
        ...asked,
        start,
        frame,
        stroke: points,
        generation: cache.generation,
        placements: combined.count,
        pieceCount,
        pieces,
        reachability,
      });
      pieces = NO_STROKE_DATA;
      pieceCount = 0;
      reachability = NO_STROKE_DATA;
      const status = out[0];
      if (status === STROKE_RESET) {
        cache.sent.fill(0);
        cache.shared.clear();
        cache.initial[0] = start;
        pieceCount = this.packStrokePieces(
          cache.initial,
          1,
          start,
          asked.kind === "leave",
          reachable,
        );
        pieces = this.packedStrokeData(pieceCount);
        continue;
      }
      if (status === STROKE_MISSING) {
        const count = out.length - 1;
        for (let i = 1; i < out.length; i++) {
          if (cache.sent[out[i] ?? 0] === 1) {
            cache.sent.fill(0);
            cache.shared.clear();
            break;
          }
        }
        pieceCount = this.packStrokePieces(
          out.subarray(1),
          count,
          start,
          asked.kind === "leave",
          reachable,
        );
        pieces = this.packedStrokeData(pieceCount);
        continue;
      }
      const checked = out[1] ?? 0;
      let changed = 0;
      for (let i = 0; i < checked; i++) {
        const placement = out[2 + i * 2] ?? 0;
        if (reachable(placement) !== (out[3 + i * 2] === 1)) changed++;
      }
      if (changed > 0) {
        reachability = new Float64Array(changed * 2);
        let at = 0;
        for (let i = 0; i < checked; i++) {
          const placement = out[2 + i * 2] ?? 0;
          const now = reachable(placement);
          if (now !== (out[3 + i * 2] === 1)) {
            reachability[at++] = placement;
            reachability[at++] = now ? 1 : 0;
          }
        }
        continue;
      }
      if (status !== STROKE_FOUND) return null;
      const at = 2 + checked * 2;
      return {
        piece: out[at] ?? start,
        arc: out[at + 1] ?? 0,
        side: out[at + 2] === 1 ? { x: out[at + 3] ?? 0, z: out[at + 4] ?? 0 } : null,
        last: out[at + 5] ?? start,
      };
    }
  }

  private strokeNeighbours(placement: number): ReadonlyArray<number> {
    return placement >= this.layout.count
      ? this.besideRun(placement).pieces
      : this.runNeighbours(placement);
  }

  private strokeOverlaps(placement: number): boolean {
    const outline = this.smartOutline(placement);
    const bounds = this.strokeCache.bounds;
    let minX = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < outline.length; i += 2) {
      const x = outline[i] ?? 0;
      const z = outline[i + 1] ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return (
      maxX >= (bounds[0] ?? 0) &&
      minX <= (bounds[2] ?? 0) &&
      maxZ >= (bounds[1] ?? 0) &&
      minZ <= (bounds[3] ?? 0)
    );
  }

  private packStrokePieces(
    requested: ArrayLike<number>,
    requestedCount: number,
    start: number,
    leaving: boolean,
    reachable: (placement: number) => boolean,
  ): number {
    const cache = this.strokeCache;
    const { seen, queue, sent } = cache;
    cache.epoch = (cache.epoch + 1) >>> 0;
    if (cache.epoch === 0) {
      seen.fill(0);
      cache.epoch = 1;
    }
    const epoch = cache.epoch;
    let queued = 0;
    let nearbyOnly = false;
    if (requestedCount > SMART_SITE_PIECES) {
      for (let i = 0; i < requestedCount; i++) {
        if (this.strokeOverlaps(requested[i] ?? start)) {
          nearbyOnly = true;
          break;
        }
      }
    }
    for (let i = 0; i < requestedCount; i++) {
      const placement = requested[i] ?? start;
      if (nearbyOnly && !this.strokeOverlaps(placement)) continue;
      if (seen[placement] === epoch) continue;
      seen[placement] = epoch;
      queue[queued++] = placement;
    }
    let expandedModel: ReadonlyArray<number> | null = null;
    for (let i = 0; i < queued; i++) {
      const placement = queue[i] ?? start;
      const model = placement >= this.layout.count;
      if (!model && placement !== start && !this.strokeOverlaps(placement)) continue;
      const near = this.strokeNeighbours(placement);
      if (model) {
        if (near === expandedModel) continue;
        expandedModel = near;
      }
      for (let k = 0; k < near.length; k++) {
        const next = near[k] ?? placement;
        if (seen[next] === epoch) continue;
        if (model && !this.strokeOverlaps(next)) continue;
        seen[next] = epoch;
        queue[queued++] = next;
      }
    }

    const { combined } = this;
    const boxes = this.pieceBoxes;
    cache.length = 0;
    let count = 0;
    for (let i = 0; i < queued; i++) {
      const placement = queue[i] ?? start;
      if (sent[placement] === 1) continue;
      const laid = placement < this.layout.count;
      const at = placement * PIECE_BOX_FLOATS;
      const frame = combined.frame(placement);
      const outline = this.smartOutline(placement);
      const routes = this.pieces[combined.piece(placement)]?.routes ?? NO_STROKE_ROUTES;
      const near = this.strokeNeighbours(placement);
      const shared = laid ? undefined : cache.shared.get(near);
      const size =
        15 + outline.length + routes.length * 4 + (shared === undefined ? near.length : 1);
      if (cache.length + size > cache.data.length) {
        const grown = new Float64Array(Math.max(cache.data.length * 2, cache.length + size));
        grown.set(cache.data.subarray(0, cache.length));
        cache.data = grown;
      }
      const data = cache.data;
      let w = cache.length;
      data[w++] = placement;
      data[w++] = this.curved(placement) ? 1 : 0;
      data[w++] = !leaving || reachable(placement) ? 1 : 0;
      data[w++] = laid ? 1 : 0;
      data[w++] = laid ? (boxes[at] ?? 0) : 0;
      data[w++] = laid ? (boxes[at + 2] ?? 0) : 0;
      data[w++] = laid ? (boxes[at + 3] ?? 0) : 0;
      data[w++] = laid ? (boxes[at + 5] ?? 0) : 0;
      data[w++] = frame.xLdu;
      data[w++] = frame.zLdu;
      const pose = this.placementStuds(combined.pose(placement));
      data[w++] = (pose[0] ?? 0) * STUD_LDU;
      data[w++] = (pose[1] ?? 0) * STUD_LDU;
      data[w++] = outline.length / 2;
      data.set(outline, w);
      w += outline.length;
      data[w++] = routes.length;
      for (let r = 0; r < routes.length; r++) {
        const route = routes[r];
        if (!route) continue;
        const from = this.placementStuds(combined.connectorPose(placement, route.from));
        data[w++] = (from[0] ?? 0) * STUD_LDU;
        data[w++] = (from[1] ?? 0) * STUD_LDU;
        const to = this.placementStuds(combined.connectorPose(placement, route.to));
        data[w++] = (to[0] ?? 0) * STUD_LDU;
        data[w++] = (to[1] ?? 0) * STUD_LDU;
      }
      if (shared !== undefined) {
        data[w++] = -1;
        data[w++] = shared;
      } else {
        data[w++] = near.length;
        for (let k = 0; k < near.length; k++) data[w++] = near[k] ?? 0;
        if (!laid) cache.shared.set(near, placement);
      }
      cache.length = w;
      sent[placement] = 1;
      count++;
    }
    return count;
  }

  private packedStrokeData(count: number): Float64Array<ArrayBuffer> {
    const cache = this.strokeCache;
    return count === 0 ? NO_STROKE_DATA : cache.data.slice(0, cache.length);
  }

  private endAhead(placement: number, localX: number, localZ: number): Pose16 | null {
    const x = localX + this.planningFrame.xLdu;
    const z = localZ + this.planningFrame.zLdu;
    let nearest: Pose16 | null = null;
    let nearestLdu = Number.POSITIVE_INFINITY;
    const world = this.ends.length;
    for (let index = 0; index < this.openList.length; index++) {
      const open = this.openList[index];
      if (!open || this.openEndOwners[index] !== placement) continue;
      if (index < world && !this.endJoinable[index]) continue;
      if (open.yPlates !== this.dragPlates || open.frame.id !== this.planningFrame.id) continue;
      const end = open.pose;
      const at = framedLdu(end, open.frame);
      const steps = normalizeHeading16(end.heading);
      const dx = x - at.x;
      const dz = z - at.z;
      const distance = planeHypot(dx, dz);
      if (dx * (HEADING_COS[steps] ?? 0) + dz * (HEADING_SIN[steps] ?? 0) < 0) continue;
      if (distance >= nearestLdu) continue;
      nearest = end;
      nearestLdu = distance;
    }
    return nearest;
  }

  private curved(placement: number): boolean {
    return this.straightLineOf(placement) === null;
  }

  private offCrossoverSpacing(a: number, b: number): boolean {
    if (this.combined.frame(a).id !== this.combined.frame(b).id) return false;
    const spacing = this.crossoverOffset();
    const from = this.straightLineOf(a);
    const to = this.straightLineOf(b);
    if (!spacing || !from || !to) return false;
    if (normalizeHeading16(from.heading - to.heading) % HALF_TURN_16 !== 0) return false;
    const offset = sidewaysOffset(from, to.position);
    return (
      !zeta16Equals(offset, spacing) && !zeta16Equals(subtractZeta16(ZETA16_ZERO, offset), spacing)
    );
  }

  private crossoverOffset(): Zeta16 | null {
    const crossover = this.blueprint("crossover", 0, 0);
    if (!crossover) return null;
    const turnouts = new Set(
      this.smartParts()
        .filter(({ roles }) => roles.turnout.length > 0)
        .map(({ catalogIndex }) => catalogIndex),
    );
    const [first, second] = crossover.pieces
      .filter(({ piece }) => turnouts.has(piece))
      .map(({ piece, placement }) => this.straightRouteStart(piece, placement));
    return first && second ? sidewaysOffset(first, second.position) : null;
  }

  private straightRouteStart(catalogIndex: number, placement: Pose16): Pose16 | null {
    return this.straightRouteStarts(catalogIndex, placement)[0] ?? null;
  }

  private straightRouteStarts(catalogIndex: number, placement: Pose16): ReadonlyArray<Pose16> {
    const { def } = this.pieceByIndex(catalogIndex);
    const starts: Pose16[] = [];
    for (const { from, to } of this.pieces[catalogIndex]?.routes ?? []) {
      const start = def.connectors[from];
      const end = def.connectors[to];
      if (!start || !end) continue;
      const entry = composePose16(placement, start);
      const exit = composePose16(placement, end);
      if (normalizeHeading16(exit.heading - entry.heading) !== HALF_TURN_16) continue;
      if (zeta16Equals(sidewaysOffset(entry, exit.position), ZETA16_ZERO)) starts.push(entry);
    }
    return starts;
  }

  private onLaidTrack(localX: number, localZ: number): boolean {
    return this.pieceAt(localX, localZ) !== null;
  }

  private pieceAt(localX: number, localZ: number): number | null {
    if (this.planningFrame.id !== WORLD_TRACK_FRAME.id) {
      return this.pieceAtWorld(localX + this.planningFrame.xLdu, localZ + this.planningFrame.zLdu);
    }
    return this.pieceAtWorld(localX, localZ);
  }

  private pieceAtWorld(x: number, z: number): number | null {
    const boxes = this.pieceBoxes;
    const bottomLdu = this.bands.bandBottomLdu(this.dragPlates);
    const topLdu = this.bands.bandTopLdu(this.dragPlates);
    for (let p = 0; p < this.layout.count; p++) {
      if (!this.bands.sharesSpan(p, bottomLdu, topLdu)) continue;
      const at = p * PIECE_BOX_FLOATS;
      if (x < (boxes[at] ?? 0) || x > (boxes[at + 3] ?? 0)) continue;
      if (z < (boxes[at + 2] ?? 0) || z > (boxes[at + 5] ?? 0)) continue;
      if (outlineContains(this.smartOutline(p), x, z)) return p;
    }
    return null;
  }

  private trackUnder(x: number, z: number, last: number | null): number | null {
    const holding = last === null ? null : this.framed[last];
    if (holding && outlineContains(holding, x, z)) return last;
    const laid = this.pieceAtWorld(x, z);
    if (laid !== null) return laid;
    const bottomLdu = this.bands.bandBottomLdu(this.dragPlates);
    const topLdu = this.bands.bandTopLdu(this.dragPlates);
    for (let p = this.layout.count; p < this.combined.count; p++) {
      const outline = this.framed[p];
      if (!outline || !this.bands.sharesSpan(p, bottomLdu, topLdu)) continue;
      if (outlineContains(outline, x, z)) return p;
    }
    return null;
  }

  private entered(stroke: StrokePath, except: number | null): EnteredEnd | null {
    const at = this.strokeAt;
    let piece: number | null = null;
    let arcLdu = stroke.length;
    for (; arcLdu >= 0; arcLdu -= STUD_LDU) {
      stroke.pointAt(arcLdu, at);
      const under = this.trackUnder(at[0] ?? 0, at[1] ?? 0, piece);
      if (under === null) break;
      piece = under;
    }
    if (piece === null || arcLdu < 0) return null;
    const outX = at[0] ?? 0;
    const outZ = at[1] ?? 0;
    const end = this.endNear(outX, outZ, except, END_PICK_FLOOR_LDU);
    const pose = end === null ? undefined : this.ends[end];
    if (end === null || !pose || this.endOwners[end] !== piece) return null;
    stroke.pointAt(arcLdu - ENTRY_SPAN_LDU, at);
    const outward = normalizeHeading16(pose.heading);
    const dx = (at[0] ?? 0) - outX;
    const dz = (at[1] ?? 0) - outZ;
    const ahead = dx * (HEADING_COS[outward] ?? 0) + dz * (HEADING_SIN[outward] ?? 0);
    const aside = dz * (HEADING_COS[outward] ?? 0) - dx * (HEADING_SIN[outward] ?? 0);
    return ahead > Math.abs(aside) ? { end, arcLdu } : null;
  }

  private retraced(stroke: StrokePath, start: Pose16, reachLdu: number): boolean {
    const at = this.strokeAt;
    stroke.pointAt(stroke.length, at);
    const hitX = at[0] ?? 0;
    const hitZ = at[1] ?? 0;
    const { x, z } = poseLdu(start);
    for (let arcLdu = STUD_LDU; arcLdu <= reachLdu; arcLdu += STUD_LDU) {
      stroke.pointAt(arcLdu, at);
      if (planeHypot(hitX - (at[0] ?? 0), hitZ - (at[1] ?? 0)) > END_PICK_FLOOR_LDU) continue;
      stroke.pointAt(stroke.length - arcLdu, at);
      if (planeHypot(x - (at[0] ?? 0), z - (at[1] ?? 0)) <= END_PICK_FLOOR_LDU) return true;
    }
    return false;
  }

  private smartOutline(placement: number): Float64Array {
    this.freshSmartFits();
    let outline = this.smartOutlines.get(placement);
    if (!outline) {
      const placed = placement < this.layout.count ? this.placedAt(placement) : null;
      if (placed) {
        outline = framedOutline(
          placed.part.outline,
          placed.placement,
          placed.frame ?? WORLD_TRACK_FRAME,
        );
      } else {
        const part = this.byCatalogIndex.get(this.combined.piece(placement));
        if (!part) throw new Error(`placement ${placement} is not a placeable track piece`);
        outline = framedOutline(
          part.outline,
          this.combined.pose(placement),
          this.combined.frame(placement),
        );
      }
      this.smartOutlines.set(placement, outline);
    }
    return outline;
  }

  private freshSmartFits(): void {
    if (
      this.smartFitsVersion === this.changes &&
      this.smartFitsBands === this.bandsVersion &&
      this.smartFitsTables === this.tablesChanged
    ) {
      return;
    }
    this.smartFits.clear();
    this.smartOutlines.clear();
    this.smartNeighbours.clear();
    this.besideRuns.clear();
    this.besideFits.clear();
    this.smartFitsVersion = this.changes;
    this.smartFitsBands = this.bandsVersion;
    this.smartFitsTables = this.tablesChanged;
  }

  private fitsNear(
    placement: number,
    thirdParty: boolean,
    role: SmartRole,
    wholeRun = false,
  ): ReadonlyArray<SmartFit> {
    const frame = this.planningFrame;
    const fits =
      placement >= this.layout.count
        ? this.fitsBeside(placement, thirdParty, role)
        : this.fitsOnLaid(placement, thirdParty, role, wholeRun);
    if (frame.id === WORLD_TRACK_FRAME.id) return fits.filter((fit) => fit.frame.id === frame.id);
    return fits
      .filter((fit) => fit.frame.id === frame.id)
      .map((fit) => ({
        ...fit,
        outline: fit.outline.map((v, i) => v - (i % 2 === 0 ? frame.xLdu : frame.zLdu)),
        centreX: fit.centreX - frame.xLdu,
        centreZ: fit.centreZ - frame.zLdu,
      }));
  }

  private fitsOnLaid(
    placement: number,
    thirdParty: boolean,
    role: SmartRole,
    wholeRun: boolean,
  ): ReadonlyArray<SmartFit> {
    const line = this.straightLineOf(placement);
    if (!line) return NO_SMART_FITS;
    const seen = new Set<string>();
    const fits: SmartFit[] = [];
    let run: ReadonlyArray<number>;
    if (wholeRun) {
      this.freshSmartFits();
      const { graph } = this;
      run = this.engine().trackStraightRun(
        {
          endStart: graph.endStart,
          endPartner: graph.endPartner,
          endPlacement: graph.endPlacement,
          straight: Array.from({ length: graph.placementCount }, (_, at) => {
            if (at >= this.layout.count) return [];
            const placed = this.placedAt(at);
            return this.straightRouteStarts(placed.part.catalogIndex, placed.placement);
          }),
        },
        placement,
      );
    } else {
      run = this.runNeighbours(placement);
    }
    for (const through of run) {
      const along = this.straightLineOf(through);
      if (!this.levelWithDrag(through)) continue;
      if (!wholeRun && (!along || !onLine(line, along))) continue;
      for (const fit of this.fitsThrough(through, thirdParty, role)) {
        const matched = fit.piece.connectors[fit.matched[0]];
        if (wholeRun && (!matched || !onLine(line, composePose16(fit.placement, matched))))
          continue;
        const key = this.fitKey(fit);
        if (seen.has(key)) continue;
        seen.add(key);
        fits.push(fit);
      }
    }
    return fits;
  }

  private straightLineOf(placement: number): Pose16 | null {
    if (placement >= this.layout.count) {
      const { combined } = this;
      const part = this.byCatalogIndex.get(combined.piece(placement));
      if (!part) return null;
      return this.straightRouteStart(part.catalogIndex, combined.pose(placement));
    }
    const placed = this.placedAt(placement);
    return this.straightRouteStart(placed.part.catalogIndex, placed.placement);
  }

  private fitKey({ piece, placement, carries, replaces }: SmartFit): string {
    const ends = carries
      .map((connector) => this.connectorKey(piece, placement, connector))
      .toSorted();
    return `${piece.id}|${ends.join("|")}|${[...replaces].join(",")}`;
  }

  private connectorKey(piece: TrackPieceDef, placement: Pose16, connector: number): string {
    const local = piece.connectors[connector];
    if (!local) throw new RangeError(`${piece.id} has no connector ${connector}`);
    const end = composePose16(placement, local);
    return `${normalizeHeading16(end.heading)}:${end.position.join(",")}`;
  }

  private runNeighbours(placement: number): ReadonlyArray<number> {
    this.freshSmartFits();
    const known = this.smartNeighbours.get(placement);
    if (known) return known;
    const { graph } = this;
    const found = [placement];
    for (let at = 0; at < found.length && found.length < SMART_SITE_PIECES; at++) {
      const piece = found[at] ?? placement;
      const last = graph.endStart[piece + 1] ?? 0;
      for (let end = graph.endStart[piece] ?? 0; end < last; end++) {
        const partner = graph.endPartner[end] ?? NO_END;
        if (partner === NO_END) continue;
        const next = graph.endPlacement[partner] ?? placement;
        if (next < this.layout.count && !found.includes(next)) found.push(next);
      }
    }
    const near = found.slice(0, SMART_SITE_PIECES);
    this.smartNeighbours.set(placement, near);
    return near;
  }

  private besideRun(placement: number): BesideRun {
    this.freshSmartFits();
    const known = this.besideRuns.get(placement);
    if (known) return known;
    const { graph, combined } = this;
    const laid = this.layout.count;
    const pieces: KernelBesidePiece[] = [];
    for (let p = 0; p < graph.placementCount; p++) {
      const ends: KernelBesideEnd[] = [];
      for (let end = graph.endStart[p] ?? 0; end < (graph.endStart[p + 1] ?? 0); end++) {
        const connector = graph.endConnector[end] ?? 0;
        ends.push({
          pose: combined.connectorPose(p, connector),
          yPlates: graph.endYPlates[end] ?? 0,
          frame: graph.endFrame[end] ?? 0,
          partner: graph.endPartner[end] ?? NO_END,
        });
      }
      const routes = this.pieces[combined.piece(p)]?.routes ?? NO_STROKE_ROUTES;
      pieces.push({ liftable: p < laid, routes, ends });
    }
    const offered = this.smartParts();
    const sites = this.engine().trackBeside({
      start: placement,
      pieces,
      candidates: offered.map(({ catalogIndex }) => {
        const { def, piece } = this.pieceByIndex(catalogIndex);
        return { routes: piece.routes, ends: def.connectors };
      }),
    });
    const run = new Set<number>([placement]);
    for (const site of sites) run.add(site.piece);
    const found: BesideRun = { pieces: [...run], sites, offered };
    for (const reached of run) this.besideRuns.set(reached, found);
    return found;
  }

  private fitsBeside(
    placement: number,
    thirdParty: boolean,
    role: SmartRole,
  ): ReadonlyArray<SmartFit> {
    this.freshSmartFits();
    const key = `${role}:${placement}:${thirdParty}`;
    const known = this.besideFits.get(key);
    if (known) return known;
    const run = this.besideRun(placement);
    const fits: SmartFit[] = [];
    const seen = new Set<string>();
    for (const site of run.sites) {
      const found = this.besideFit(run, site, thirdParty, role);
      for (const fit of found) {
        const id = `${this.fitKey(fit)}|${fit.frame.id}`;
        if (seen.has(id)) continue;
        seen.add(id);
        fits.push(fit);
      }
    }
    this.besideFits.set(key, fits);
    return fits;
  }

  private besideFit(
    run: BesideRun,
    site: KernelBesideSite,
    thirdParty: boolean,
    role: SmartRole,
  ): ReadonlyArray<SmartFit> {
    const { combined } = this;
    switch (site.kind) {
      case "reached":
        return NO_SMART_FITS;
      case "liftable":
        return this.straightLineOf(site.piece)
          ? this.fitsThrough(site.piece, thirdParty, role)
          : NO_SMART_FITS;
      case "standing": {
        if (site.role !== role) return NO_SMART_FITS;
        const catalogIndex = combined.piece(site.piece);
        const kit = this.byCatalogIndex.get(catalogIndex);
        if (!kit) return NO_SMART_FITS;
        const frame = combined.frame(site.piece);
        const placement = combined.pose(site.piece);
        const at = framedLdu(this.connectorPose(catalogIndex, placement, site.carries[0]), frame);
        return [
          {
            catalogIndex,
            piece: this.pieceByIndex(catalogIndex).def,
            placement,
            frame,
            replaces: NO_PLACEMENTS,
            matched: site.matched,
            carries: site.carries,
            outline: framedOutline(kit.outline, placement, frame),
            centreX: at.x,
            centreZ: at.z,
            block: null,
            onOneTable: true,
            standing: true,
          },
        ];
      }
      case "attached": {
        const smart = run.offered[site.candidate];
        if (!smart || site.role !== role) return NO_SMART_FITS;
        const { catalogIndex } = smart;
        const part = this.pieceByIndex(catalogIndex);
        const kit = this.byCatalogIndex.get(catalogIndex);
        if (!kit || (part.piece.thirdParty && !thirdParty)) return NO_SMART_FITS;
        const frame = combined.frame(site.piece);
        const { placement, matched, carries } = site;
        const yPlates = combined.yPlates(site.piece);
        const entry = framedLdu(this.connectorPose(catalogIndex, placement, carries[0]), frame);
        const exit = framedLdu(this.connectorPose(catalogIndex, placement, carries[1]), frame);
        const centre = role === "crossing" ? midpoint(entry, exit) : exit;
        return [
          {
            catalogIndex,
            piece: part.def,
            placement,
            frame,
            replaces: NO_PLACEMENTS,
            matched,
            carries,
            outline: framedOutline(kit.outline, placement, frame),
            centreX: centre.x,
            centreZ: centre.z,
            block: this.pieceBlock(
              catalogIndex,
              placement,
              yPlates,
              0,
              NO_PLACEMENTS,
              NO_OWNERS,
              frame,
            ),
            onOneTable: this.onOneTable(catalogIndex, placement, frame),
            standing: false,
          },
        ];
      }
      default: {
        const unhandled: never = site;
        throw new Error(`unhandled beside site ${String(unhandled)}`);
      }
    }
  }

  private fitsThrough(
    through: number,
    thirdParty: boolean,
    role: SmartRole,
  ): ReadonlyArray<SmartFit> {
    this.freshSmartFits();
    const key = `${role}:${through}:${thirdParty}`;
    const known = this.smartFits.get(key);
    if (known) return known;
    const fits: SmartFit[] = [];
    for (const { catalogIndex, roles } of this.smartParts()) {
      const part = this.pieceByIndex(catalogIndex);
      if (part.piece.thirdParty && !thirdParty) continue;
      const carried = role === "crossing" ? roles.crossing : roles.turnout;
      if (carried.length === 0) continue;
      const arrangement = this.arrangementOfPiece(catalogIndex);
      const insertions = this.cutIns(through, arrangement);
      for (const { placement, yPlates, replaces, ends, otherRuns } of insertions) {
        if (otherRuns > 0) continue;
        const route = carried.find(({ matched }) => routeMatches(matched, ends));
        if (!route) continue;
        const { matched, carries } = route;
        const [entry, exit] = carries.map((connector) =>
          poseLdu(this.connectorPose(catalogIndex, placement, connector)),
        );
        if (!entry || !exit) continue;
        const centre = role === "crossing" ? midpoint(entry, exit) : exit;
        fits.push({
          catalogIndex,
          piece: part.def,
          placement,
          replaces,
          matched,
          carries,
          outline: placedOutline(part.outline, placement),
          centreX: centre.x,
          centreZ: centre.z,
          block: this.pieceBlock(catalogIndex, placement, yPlates, 0, replaces),
          onOneTable: this.onOneTable(catalogIndex, placement),
          standing: false,
          frame: WORLD_TRACK_FRAME,
        });
      }
    }
    this.smartFits.set(key, fits);
    return fits;
  }

  private smartParts(): ReadonlyArray<SmartPart> {
    if (this.smartPartList) return this.smartPartList;
    this.smartPartList = this.pieceSet.palette().flatMap((catalogIndex) => {
      const { def, piece } = this.pieceByIndex(catalogIndex);
      const crossing = crossingOf(def, piece.routes);
      const turnout = turnoutOf(def, piece.routes);
      const roles: SmartRoles = {
        crossing: crossing
          ? [
              { matched: crossing.routes[0], carries: crossing.routes[1] },
              { matched: crossing.routes[1], carries: crossing.routes[0] },
            ]
          : [],
        turnout: turnout
          ? [
              {
                matched: [turnout.points, turnout.straight],
                carries: [turnout.points, turnout.branch],
              },
              {
                matched: [turnout.points, turnout.branch],
                carries: [turnout.points, turnout.straight],
              },
            ]
          : [],
      };
      return roles.crossing.length + roles.turnout.length === 0 ? [] : [{ catalogIndex, roles }];
    });
    return this.smartPartList;
  }

  setBands(source: SupportBandAt): void {
    this.bandsChanges++;
    this.bands.setSource(source);
    this.skipped.clear();
    this.reseatDrag(this.dragPlates);
    this.endsChanged(true);
  }

  private readonly supportedOn = (seats: StudSeats): SupportedPiece => {
    const { support } = this;
    return (
      frame: MoveFrame,
      pose: Pose16,
      studlessTops: TrackClearance,
      runFrame: TrackFrame = WORLD_TRACK_FRAME,
    ): boolean => {
      const part = this.byDef.get(frame.move.piece.id);
      if (!part || !support) return false;
      const { catalogIndex, piece } = part;
      return support.rests(
        catalogIndex,
        piece.partFrame,
        pose,
        runFrame,
        null,
        seats,
        studlessTops,
      );
    };
  };

  setSupport(support: TrackSupport): void {
    this.support = support;
    this.laidSetList = null;
    this.laidSetsRevision++;
    this.bands.clear();
    this.skipped.clear();
    this.reseatDrag(this.dragPlates);
    this.endsChanged(true);
  }

  supportVerdicts(): TrackSupportVerdicts {
    const support = this.support;
    const count = this.combined.count;
    const unmeasured: number[] = [];
    if (!support) {
      for (let p = 0; p < count; p++) {
        const entry = this.placements.at(p);
        if (this.outlines.has(entry.piece) && this.pieces[entry.piece]) unmeasured.push(p);
      }
      return { unsupported: [], unmeasured };
    }
    const bands = this.supportBands(support);
    const found: UnsupportedPiece[] = [];
    const level = new Uint8Array(count);
    const ramps: number[] = [];
    const engine = this.engine();
    engine.askEach(count, (p) => {
      const entry = this.placements.at(p);
      if (!this.outlines.has(entry.piece) || !this.pieces[entry.piece]) return;
      const band = builtBand(bands, entry.yPlates);
      if (band.pending) {
        level[p] = LEVEL_UNMEASURED;
        unmeasured.push(p);
        return;
      }
      if (entry.rise !== 0) {
        ramps.push(p);
        return;
      }
      const verdict = this.levelVerdicts.of(entry, support, band);
      if (verdict.held) level[p] = LEVEL_HELD;
      else found.push({ piece: p, block: verdict.block, tilted: false });
    });
    engine.askEach(ramps.length, (index) => {
      const p = ramps[index] ?? 0;
      const rests = this.rampRests(
        p,
        support,
        (yPlates) => builtBand(bands, yPlates),
        (neighbour) =>
          level[neighbour] === LEVEL_UNMEASURED ? null : level[neighbour] === LEVEL_HELD,
      );
      if (rests === null) unmeasured.push(p);
      else if (!rests) found.push({ piece: p, block: null, tilted: true });
    });
    return { unsupported: found, unmeasured };
  }

  supportAfter(pieces: ReadonlyArray<number>, bandFor: SupportBandFor): SupportAfter {
    const support = this.support;
    if (!support) return SUPPORT_PENDING;
    const reachAt = new Map<number, number[]>();
    const judged: number[] = [];
    for (const p of pieces) {
      const entry = this.placements.at(p);
      if (!this.outlines.has(entry.piece) || !this.pieces[entry.piece]) continue;
      const boxes = this.supportReach.of(entry, support);
      if (!boxes) continue;
      judged.push(p);
      const heights = entry.rise === 0 ? [entry.yPlates] : this.endHeightsOf(p);
      for (const yPlates of heights) {
        const reach = reachAt.get(yPlates) ?? [];
        reachAt.set(yPlates, reach);
        reach.push(...boxes);
      }
    }
    const bands = new Map<number, LayingBand>();
    for (const [yPlates, reach] of reachAt) {
      const bottomLdu = this.bands.bandBottomLdu(yPlates);
      const topLdu = this.bands.bandTopLdu(yPlates);
      bands.set(
        yPlates,
        this.bands.detached(bandFor([bottomLdu, topLdu], Float64Array.from(reach))),
      );
    }
    const held = new Set<number>();
    const ramps: number[] = [];
    let stopped: SupportAfter | null = null;
    this.engine().askEach(judged.length, (index) => {
      if (stopped !== null) return;
      const p = judged[index] ?? 0;
      const entry = this.placements.at(p);
      const band = builtBand(bands, entry.yPlates);
      if (band.pending) stopped = SUPPORT_PENDING;
      else if (entry.rise !== 0) ramps.push(p);
      else if (this.judgeLevel(entry, support, band).held) held.add(p);
      else stopped = { kind: "lost", piece: p };
    });
    if (stopped !== null) return stopped;
    const levelHeldAt = (neighbour: number): boolean | null => {
      if (held.has(neighbour)) return true;
      if (judged.includes(neighbour)) return false;
      const entry = this.placements.at(neighbour);
      const band = this.bands.laying(entry.yPlates, entry.yPlates);
      return band.pending ? null : this.levelVerdicts.of(entry, support, band).held;
    };
    for (const p of ramps) {
      const rests = this.rampRests(p, support, (yPlates) => builtBand(bands, yPlates), levelHeldAt);
      if (rests === null) return SUPPORT_PENDING;
      if (!rests) return { kind: "lost", piece: p };
    }
    return SUPPORT_KEPT;
  }

  private judgeLevel(entry: TrackPlacement, support: TrackSupport, band: LayingBand): LevelVerdict {
    const outline = this.outlines.get(entry.piece);
    const piece = this.pieces[entry.piece];
    if (!outline || !piece) throw new Error(`track piece ${entry.piece} has no outline to judge`);
    const box = this.collisionBox;
    const onTable = entry.yPlates === GROUND_PLATES;
    const placed = framedOutlineInto(
      outline,
      entry.pose,
      entry.frame,
      this.framedScratchFor(outline.length),
    );
    outlineBox(placed, box, 0);
    const { studlessTops } = band.field.support;
    const top = studlessTops.blocker(placed, box, 0, 0, 0, NO_OBSTACLE, NO_OBSTACLE);
    if (
      (onTable ? top === NO_OBSTACLE : this.restsOnStuddedTop(placed, box, band)) ||
      support.rests(
        entry.piece,
        piece.partFrame,
        entry.pose,
        entry.frame,
        null,
        band.seats,
        studlessTops,
        onTable,
        band.field.flatTops,
      )
    ) {
      return HELD_LEVEL;
    }
    return {
      held: false,
      block: top === NO_OBSTACLE ? null : band.field.describe(studlessTopBlocker(top)),
    };
  }

  private restsOnStuddedTop(placed: Float64Array, box: Float64Array, band: LayingBand): boolean {
    const cellX0 = Math.floor((box[0] ?? 0) / STUD_LDU);
    const cellZ0 = Math.floor((box[1] ?? 0) / STUD_LDU);
    const cellX1 = Math.floor((box[2] ?? 0) / STUD_LDU);
    const cellZ1 = Math.floor((box[3] ?? 0) / STUD_LDU);
    const most = 2 * (cellX1 - cellX0 + 1) * (cellZ1 - cellZ0 + 1);
    if (this.studCells.length < most) this.studCells = new Uint32Array(most);
    const cells = this.studCells;
    let studs = 0;
    for (let cellZ = cellZ0; cellZ <= cellZ1; cellZ++) {
      for (let cellX = cellX0; cellX <= cellX1; cellX++) {
        const key = cellKey(cellX, cellZ);
        if (!(band.seats.hasTop?.(key) ?? band.seats.has(key))) continue;
        cells[2 * studs] = cellX;
        cells[2 * studs + 1] = cellZ;
        studs++;
      }
    }
    if (studs === 0) return false;
    const mirror = TOPS_MIRRORS.get(this.closureEngine());
    if (!mirror) throw new Error("track drawing has no tops mirror");
    return this.kernel.trackStuddedRest(
      mirror(band.field.support.studlessTops),
      placed,
      cells,
      studs,
    );
  }

  private rampRests(
    p: number,
    support: TrackSupport,
    bandAt: (yPlates: number) => LayingBand,
    levelHeldAt: (neighbour: number) => boolean | null,
  ): boolean | null {
    const graph = this.graph;
    const layout = this.combined;
    const catalogIndex = layout.piece(p);
    const piece = this.pieces[catalogIndex];
    if (!piece) return false;
    const last = graph.endStart[p + 1] ?? 0;
    for (let end = graph.endStart[p] ?? 0; end < last; end++) {
      const partner = graph.endPartner[end] ?? -1;
      const neighbour = partner < 0 ? -1 : (graph.endPlacement[partner] ?? -1);
      const joinsLevel = neighbour >= 0 && layout.rise(neighbour) === 0;
      const held = joinsLevel && levelHeldAt(neighbour);
      if (held) continue;
      const yPlates = graph.endYPlates[end] ?? GROUND_PLATES;
      const band = bandAt(yPlates);
      if (band.pending) return null;
      const at = {
        xLdu: graph.endXLdu[end] ?? 0,
        zLdu: graph.endZLdu[end] ?? 0,
        heading: graph.endHeading[end] ?? 0,
      };
      const rests = support.rests(
        catalogIndex,
        piece.partFrame,
        layout.pose(p),
        layout.frame(p),
        at,
        band.seats,
        band.field.support.studlessTops,
        yPlates === GROUND_PLATES,
        band.field.flatTops,
      );
      if (!rests) return held === null ? null : false;
    }
    return true;
  }

  private measureReach(entry: TrackPlacement, support: TrackSupport): ReadonlyArray<number> | null {
    const outline = this.outlines.get(entry.piece);
    const piece = this.pieces[entry.piece];
    if (!outline || !piece) return null;
    const box = this.collisionBox;
    outlineBox(
      framedOutlineInto(outline, entry.pose, entry.frame, this.framedScratchFor(outline.length)),
      box,
      0,
    );
    const reach = Array.from(box);
    const antiStuds = support.antiStudPoints(entry.piece, piece.partFrame, entry.pose, entry.frame);
    if (antiStuds.length > 0) {
      outlineBox(antiStuds, box, 0);
      reach.push(...box);
    }
    return reach;
  }

  private supportBands(support: TrackSupport): ReadonlyMap<number, LayingBand> {
    const reachAt = new Map<number, number[]>();
    const reachAtHeight = (yPlates: number, boxes: ReadonlyArray<number>): void => {
      const reach = reachAt.get(yPlates) ?? [];
      reachAt.set(yPlates, reach);
      reach.push(...boxes);
    };
    for (let p = 0; p < this.combined.count; p++) {
      const entry = this.placements.at(p);
      const boxes = this.supportReach.of(entry, support);
      if (!boxes) continue;
      if (entry.rise === 0) reachAtHeight(entry.yPlates, boxes);
      else for (const yPlates of this.endHeightsOf(p)) reachAtHeight(yPlates, boxes);
    }
    const bands = new Map<number, LayingBand>();
    for (const [yPlates, reach] of reachAt) {
      bands.set(yPlates, this.bands.supporting(yPlates, Float64Array.from(reach)));
    }
    return bands;
  }

  supportReaches(box: WorldBox): boolean {
    const support = this.support;
    if (!support) return true;
    let whole = this.wholeReach;
    if (!whole || whole.version !== this.changes || whole.support !== support) {
      const boxes: number[] = [];
      for (let p = 0; p < this.combined.count; p++) {
        const reach = this.supportReach.of(this.placements.at(p), support);
        if (reach) for (const edge of reach) boxes.push(edge);
      }
      whole = { version: this.changes, support, reach: PlanReach.of(Float64Array.from(boxes)) };
      this.wholeReach = whole;
    }
    return whole.reach.reaches(box);
  }

  private endHeightsOf(p: number): ReadonlyArray<number> {
    const graph = this.graph;
    const heights: number[] = [];
    const last = graph.endStart[p + 1] ?? 0;
    for (let end = graph.endStart[p] ?? 0; end < last; end++) {
      heights.push(graph.endYPlates[end] ?? GROUND_PLATES);
    }
    return heights;
  }

  supportParts(): ReadonlyArray<SupportPart> {
    return this.supportPartList;
  }

  verticalRange(): readonly [number, number] {
    let bottom = Number.POSITIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    for (const part of this.byDef.values()) {
      bottom = Math.min(bottom, part.yLdu + part.meshY[0]);
      top = Math.max(top, part.yLdu + part.meshY[1]);
    }
    return [bottom, top];
  }

  pieceBlock(
    catalogIndex: number,
    placement: Pose16,
    yPlates = GROUND_PLATES,
    rise = 0,
    moving: ReadonlySet<number> = NO_PLACEMENTS,
    movingOwners: ReadonlySet<number> = NO_OWNERS,
    frame: TrackFrame = WORLD_TRACK_FRAME,
  ): TrackBlock | null {
    const part = this.pieceByIndex(catalogIndex);
    const low = Math.min(yPlates, yPlates + rise);
    const high = Math.max(yPlates, yPlates + rise);
    const headLdu = part.yLdu + part.meshY[1] - this.bands.bandTopLdu(GROUND_PLATES);
    let bands = this.bands;
    for (;;) {
      const band = bands.laying(low, high).field;
      const field = frame.id === WORLD_TRACK_FRAME.id ? band : band.inFrame(frame);
      const joined =
        frame.id === WORLD_TRACK_FRAME.id
          ? this.joinedAt(field, part.def.connectors, placement, yPlates, rise, moving)
          : this.joinedInFrame(field, part.def.connectors, placement, yPlates, frame);
      const { outline, box } = this.headingOutline(part, placement.heading);
      const studs = this.placementStuds(placement);
      const xStuds = studs[0] ?? 0;
      const zStuds = studs[1] ?? 0;
      const skipping = this.skippedIds(field, moving, movingOwners);
      const blocker =
        rise === 0
          ? this.meetingBlocker(
              field,
              part,
              xStuds,
              zStuds,
              placement.heading,
              yPlates,
              outline,
              box,
              joined,
              skipping,
            )
          : this.rampBlocker(
              field,
              catalogIndex,
              placement,
              yPlates,
              rise,
              outline,
              box,
              joined,
              skipping,
            );
      const block = field.describe(blocker);
      if (block !== null || bands !== this.bands || !(headLdu > 0)) return block;
      bands = this.bands.reachingAbove(headLdu);
    }
  }

  private joinedInFrame(
    field: DragField,
    connectors: ReadonlyArray<Pose16>,
    placement: Pose16,
    yPlates: number,
    frame: TrackFrame,
  ): ReadonlyArray<number> {
    const { graph, combined } = this;
    const joined: number[] = [];
    for (const local of connectors) {
      const end = composePose16(placement, local);
      for (let at = 0; at < graph.endPlacement.length; at++) {
        const owner = graph.endPlacement[at] ?? 0;
        if (graph.endYPlates[at] !== yPlates || !inSameRun(frame, combined.frame(owner))) continue;
        if (!posesJoin16(combined.connectorPose(owner, graph.endConnector[at] ?? 0), end)) continue;
        const id = field.pieceOwner(owner);
        if (!joined.includes(id)) joined.push(id);
      }
    }
    return joined;
  }

  private rampBlocker(
    field: DragField,
    catalogIndex: number,
    placement: Pose16,
    yPlates: number,
    rise: number,
    outline: Float64Array,
    box: Float64Array,
    joined: ArrayLike<number>,
    skipping: ArrayLike<number>,
  ): number {
    const studs = this.placementStuds(placement);
    const x = (studs[0] ?? 0) * STUD_LDU;
    const z = (studs[1] ?? 0) * STUD_LDU;
    const skips = this.rampSkips;
    const nearby = this.nearbySkips(field, box, x, z, joined, skipping, skips);
    if (!nearby) {
      skips.clear();
      skips.pushAll(skipping);
    }
    this.rampKit();
    for (;;) {
      if (nearby && !this.nearby.anyLeft(skips)) return NO_OBSTACLE;
      const blocker = field.clearance.blockerExcept(
        outline,
        box,
        x,
        z,
        joined,
        skips.ids,
        skips.length,
      );
      const owner = field.ownerOf(blocker);
      if (
        owner === NO_OBSTACLE ||
        !this.rampInputs.rests(this.bands, field, blocker, catalogIndex, placement, yPlates, rise)
      ) {
        return blocker;
      }
      skips.push(blocker);
      field.pushOwnerIds(owner, skips);
    }
  }

  private readonly rampSkips = new ObstacleSkips();

  private joinedAt(
    field: Pick<DragField, "pieceOwner">,
    connectors: ReadonlyArray<Pose16>,
    placement: Pose16,
    yPlates: number,
    rise: number,
    moving: ReadonlySet<number>,
  ): ReadonlyArray<number> {
    const joined = this.joinedOwners;
    joined.length = 0;
    for (let c = 0; c < connectors.length; c++) {
      const local = connectors[c];
      if (!local) continue;
      const end = composePose16(placement, local);
      const plates = c === RAMP_HIGH_END ? yPlates + rise : yPlates;
      for (let index = 0; index < this.ends.length; index++) {
        const open = this.ends[index];
        const placed = this.endOwners[index];
        if (!open || this.endPlates[index] !== plates || !posesJoin16(open, end)) continue;
        if (!this.aloneAtPoint(index, moving)) continue;
        const owner = field.pieceOwner(placed);
        if (!joined.includes(owner)) joined.push(owner);
      }
      if (moving.size === 0) continue;
      const freed = this.freedEnds(moving);
      for (let index = 0; index < freed.owners.length; index++) {
        const open = freed.poses[index];
        if (!open || freed.plates[index] !== plates || !posesJoin16(open, end)) continue;
        const owner = field.pieceOwner(freed.owners[index]);
        if (!joined.includes(owner)) joined.push(owner);
      }
    }
    return joined;
  }

  pieceSpec(catalogIndex: number): TrackPieceSpec | undefined {
    return this.combined.pieces[catalogIndex];
  }

  outerConnectors(moving: ReadonlySet<number>, placement: number, connectors: number): number {
    const { graph, joinedWithin } = this.movingBoundary(moving);
    let mask = (1 << connectors) - 1;
    const last = graph.endStart[placement + 1] ?? 0;
    for (let end = graph.endStart[placement] ?? 0; end < last; end++) {
      if (joinedWithin[end] === 1) mask &= ~(1 << (graph.endConnector[end] ?? 0));
    }
    return mask;
  }

  opensJoins(moving: ReadonlySet<number>, moved: MovedTrackEnds): number {
    if (moving.size === 0) return 0;
    const { joins, openAfter } = this.movingBoundary(moving);
    if (joins === 0) return 0;
    return Math.max(0, joins - openAfter.rejoined(moved));
  }

  private movingBoundary(moving: ReadonlySet<number>): MovingBoundary {
    const graph = this.graph;
    const cached = this.boundary;
    if (cached?.graph === graph && cached.moving === moving) return cached;
    let joins = 0;
    const openAfter = new StillOpenEnds();
    const joinedWithin = new Uint8Array(graph.endPartner.length);
    for (let end = 0; end < graph.endPartner.length; end++) {
      const owner = graph.endPlacement[end] ?? 0;
      const partner = graph.endPartner[end] ?? NO_END;
      const partnerMoves = partner !== NO_END && moving.has(graph.endPlacement[partner] ?? 0);
      if (moving.has(owner)) {
        if (partnerMoves) joinedWithin[end] = 1;
        else if (partner !== NO_END && graph.endFrame[end] === WORLD_TRACK_FRAME.id) joins++;
        continue;
      }
      if (graph.endFrame[end] !== WORLD_TRACK_FRAME.id) continue;
      if (partner !== NO_END && !partnerMoves) continue;
      const at = this.placementEnds.of(this.placements.at(owner), this.combined.pieces).ends[
        graph.endConnector[end] ?? 0
      ];
      if (at) openAfter.add(at.pose, at.yPlates);
    }
    openAfter.seal();
    this.boundary = { graph, moving, joins, openAfter, joinedWithin };
    return this.boundary;
  }

  private freedEnds(moving: ReadonlySet<number>): FreedEnds {
    const cached = this.freed;
    if (cached?.graph === this.graph && cached.moving === moving) return cached;
    this.freed = this.freedEndsOf(moving);
    return this.freed;
  }

  private freedEndsOf(moving: ReadonlySet<number>): FreedEnds {
    const graph = this.graph;
    const poses: Pose16[] = [];
    const plates: number[] = [];
    const owners: number[] = [];
    for (const placement of moving) {
      const last = graph.endStart[placement + 1] ?? 0;
      for (let end = graph.endStart[placement] ?? 0; end < last; end++) {
        const partner = graph.endPartner[end] ?? NO_END;
        if (partner === NO_END || graph.endFrame[partner] !== WORLD_TRACK_FRAME.id) continue;
        const owner = graph.endPlacement[partner] ?? 0;
        if (moving.has(owner)) continue;
        poses.push(this.combined.connectorPose(owner, graph.endConnector[partner] ?? 0));
        plates.push(graph.endYPlates[partner] ?? 0);
        owners.push(owner);
      }
    }
    return { graph, moving, poses, plates, owners, ...numbersOf(poses) };
  }

  private skippedIds(
    field: DragField,
    moving: ReadonlySet<number>,
    movingOwners: ReadonlySet<number>,
  ): ArrayLike<number> {
    if (moving.size === 0 && movingOwners.size === 0) return NO_JOINS;
    const cached = this.skipped.get(field);
    if (cached?.moving === moving && cached.movingOwners === movingOwners) return cached.ids;
    const ids = field.ownedIds(moving, movingOwners);
    this.skipped.set(field, { moving, movingOwners, ids, moved: null });
    return ids;
  }

  private nearbySkips(
    field: DragField,
    box: Float64Array,
    x: number,
    z: number,
    joined: ArrayLike<number>,
    skipping: ArrayLike<number>,
    skips: ObstacleSkips,
  ): boolean {
    if (skipping.length === 0) return false;
    const cached = this.skipped.get(field);
    if (cached?.ids !== skipping) return false;
    const { count } = field.clearance;
    cached.moved ??= new MovedPieceSkips(count, cached.ids, () => fieldBoxes(field));
    return this.nearby.gather(cached.moved, count, box, x, z, joined, skips);
  }

  private headingOutline(part: KitPart, heading: number): HeadingOutline {
    const steps = normalizeHeading16(heading);
    const key = part.catalogIndex * ZETA16_ORDER + steps;
    const cached = this.headingOutlines.get(key);
    if (cached) return cached;
    const outline = rotateOutline(part.outline, steps, 0, 0);
    const box = new Float64Array(OUTLINE_BOX_FLOATS);
    outlineBox(outline, box, 0);
    const turned = { outline, box };
    this.headingOutlines.set(key, turned);
    return turned;
  }

  placementsWithin(contains: (box: WorldBox) => boolean, out: number[]): void {
    out.length = 0;
    this.placementsWithinInto(contains, out);
  }

  placementsWithinInto(contains: (box: WorldBox) => boolean, out: number[]): number {
    let count = 0;
    const boxes = this.pieceBoxes;
    const box = this.scratchBox;
    for (let p = 0; p < this.layout.count; p++) {
      const at = p * PIECE_BOX_FLOATS;
      box.minX = boxes[at] ?? 0;
      box.minY = boxes[at + 1] ?? 0;
      box.minZ = boxes[at + 2] ?? 0;
      box.maxX = boxes[at + 3] ?? 0;
      box.maxY = boxes[at + 4] ?? 0;
      box.maxZ = boxes[at + 5] ?? 0;
      if (contains(box)) out[count++] = p;
    }
    return count;
  }

  connectorPose(catalogIndex: number, placement: Pose16, connector: number): Pose16 {
    const local = this.pieces[catalogIndex]?.connectors[connector]?.pose;
    if (!local) throw new RangeError(`catalog piece ${catalogIndex} has no connector ${connector}`);
    return composePose16(placement, local);
  }

  pieceBox(
    catalogIndex: number,
    placement: PiecePose,
    yPlates = GROUND_PLATES,
    rise = 0,
    frame = this.runFrame(placement.runFrame),
  ): WorldBox {
    return partBox({ part: this.pieceByIndex(catalogIndex), placement, yPlates, rise, frame });
  }

  toolPieces(tool: string): ReadonlyArray<ArrangedPiece> {
    const kit = this.systemKits.get(systemOfTool(tool))?.kit;
    if (!kit) return [];
    return layMoves(POSE16_IDENTITY, [kit.straight, kit.left]).placed.map(
      ({ piece, placement }) => ({
        piece: this.placeablePiece(piece.id).catalogIndex,
        placement,
      }),
    );
  }

  arrangedInstances(pieces: ReadonlyArray<ArrangedPiece>, tool: string | null): ChunkInstances {
    const brush = tool === null ? null : this.brushOfTool(tool);
    const lifted = pieces.map(({ piece, placement }) => ({
      piece,
      pose: placement,
      yPlates: 0,
      rise: 0,
      color: this.colorIn(brush, this.pieceByIndex(piece)),
    }));
    return this.piecesGhost(lifted, ORIGIN_FRAME);
  }

  laidInstances(visibility: Pick<LayerTable, "isHidden">): ChunkInstances {
    const shown: TrackPieceAt[] = [];
    for (let placement = 0; placement < this.layout.count; placement++) {
      if (!visibility.isHidden(this.layout.layer(placement))) shown.push(this.laidPiece(placement));
    }
    return this.piecesGhost(shown, ORIGIN_FRAME);
  }

  pricedLaidInstances(pieces: ReadonlyArray<ArrangedPiece>, tool: string | null): ChunkInstances {
    const brush = tool === null ? this.activeBrush : this.brushForTool(tool);
    const lifted = pieces.map(({ piece, placement }) => ({
      piece,
      pose: placement,
      yPlates: 0,
      rise: 0,
      color: this.colorIn(brush, this.pieceByIndex(piece)),
    }));
    return this.piecesGhost(lifted, ORIGIN_FRAME);
  }

  piecesGhost(pieces: ReadonlyArray<LiftedPiece>, frame: PieceFrame): ChunkInstances {
    const count = pieces.length;
    const partIndex = new Uint16Array(count);
    const colorIndex = new Uint16Array(count);
    const matrices = new Float32Array(count * INSTANCE_MATRIX_FLOATS);
    const lift = frame.yPlates * PLATE_LDU;
    pieces.forEach(({ piece, pose, yPlates, rise, color, frame: laid }, slot) => {
      const part = this.pieceByIndex(piece);
      partIndex[slot] = part.partIndex;
      colorIndex[slot] = this.colorIndexOf(part, color);
      const local = pieceRelativePose(pose, frame);
      const placed = { part, placement: local, yPlates, rise };
      const yLdu = part.yLdu + yPlates * PLATE_LDU - lift;
      const { xLdu, zLdu } = local.runFrame ?? laid ?? WORLD_TRACK_FRAME;
      const shear = rampShear(placed);
      writeMatrix(matrices, slot, local, part.piece.partFrame, yLdu, -xLdu, -zLdu, shear);
    });
    const base: ChunkPartInstances = {
      originX: 0,
      originZ: 0,
      count,
      partIndex,
      colorIndex,
      matrices,
    };
    return withStuds(base, this.parts, this.colors);
  }

  crossingPieces(): ReadonlyArray<PlacedTrackPiece> {
    this.crossingPieceList ??= this.worldCrossingPieces();
    return this.crossingPieceList;
  }

  private worldCrossingPieces(): ReadonlyArray<PlacedTrackPiece> {
    const layout = this.combined;
    const pieces: PlacedTrackPiece[] = [];
    for (let p = 0; p < layout.count; p++) {
      if (layout.frame(p).id !== WORLD_TRACK_FRAME.id) continue;
      const shape = this.crossingShapes.get(layout.piece(p));
      if (!shape) continue;
      pieces.push({
        placement: p,
        outline: this.worldOutline(p, shape),
        bedLdu: layout.yPlates(p) * PLATE_LDU + shape.bedLdu,
        system: shape.system,
      });
    }
    return pieces;
  }

  laidOutline(piece: number): PlacedOutline {
    const shape = this.crossingShapes.get(this.layout.piece(piece));
    if (!shape) throw new Error(`placement ${piece} is not a placeable track piece`);
    return this.worldOutline(piece, shape);
  }

  private worldOutline(p: number, shape: CrossingShape): PlacedOutline {
    const pose = p < this.layout.count ? this.placements.at(p).pose : this.combined.pose(p);
    const key = crossingOutlineKey(this.combined.piece(p), pose);
    let outline = this.crossingOutlines.get(key) ?? this.previousCrossingOutlines.get(key);
    if (!outline) outline = PlacedOutline.ofTrackPiece(shape.planOutline, pose);
    this.crossingOutlines.set(key, outline);
    return outline;
  }

  runFrameOutlines(): ReadonlyArray<Float64Array> {
    const layout = this.combined;
    const outlines: Float64Array[] = [];
    for (let p = 0; p < layout.count; p++) {
      if (layout.frame(p).id === WORLD_TRACK_FRAME.id) continue;
      const part = this.byCatalogIndex.get(layout.piece(p));
      if (part) outlines.push(framedOutline(part.outline, layout.pose(p), layout.frame(p)));
    }
    return outlines;
  }

  modelBlocker(
    rectsIn: SolidRects,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    movingOwners: ReadonlySet<number>,
    seated: StudSeatProbe | null = null,
    takes: StudTakeProbe | null = null,
    meets: HeldMeets | null = null,
  ): TrackBlock | null {
    const block = this.firstModelBlock(
      rectsIn,
      held,
      moving,
      movingOwners,
      seated,
      false,
      takes,
      meets,
    );
    if (block.studs) return TRACK_BLOCK;
    return block.field === null ? null : block.field.describe(block.id);
  }

  private heldScene: HeldScene | null = null;
  private readonly heldPieceFields: DragField[][] = [];
  private readonly heldSceneInput = new HeldModelsInput();

  private servedHeldScene(link: HeldModelsLink): HeldScene {
    const known = this.heldScene;
    if (
      known !== null &&
      link.sceneOf === known &&
      known.bands === this.pieceBands &&
      known.support === this.support &&
      known.pieces === this.pieces
    ) {
      return known;
    }
    const input = this.heldSceneInput;
    const words = input.reset();
    const layers: SolidLayer[] = [];
    const studs: StudLayer[] = [];
    const laid = this.combined.count;
    words.push(laid);
    for (let p = 0; p < laid; p++) this.writeHeldPiece(link, words, p);
    words.push(this.pieceBands.length);
    for (const [low, high] of this.pieceBands) {
      const solid = this.bands.solidLayers(low, high);
      words.push(solid.length);
      for (const layer of solid) {
        layers.push(layer);
        input.clearance(layer.field.clearance.engineHandle());
        words.push(layer.bottomLdu);
        words.push(layer.topLdu);
        words.push(layer.exact);
        words.list(layer.placementOf);
      }
      const studLayers = this.studLayers(low, high);
      words.push(studLayers.length);
      for (const layer of studLayers) {
        studs.push(layer);
        words.push(layer.bottomLdu);
        words.push(layer.topLdu);
        const countAt = words.count;
        words.push(0);
        let last = NO_OBSTACLE;
        for (let s = 0; s < layer.placement.length; s++) {
          const placement = layer.placement[s] ?? NO_OBSTACLE;
          if (placement === last) continue;
          words.push(placement);
          last = placement;
        }
        words.words[countAt] = words.count - countAt - 1;
      }
    }
    link.setScene(input);
    const scene: HeldScene = {
      bands: this.pieceBands,
      support: this.support,
      pieces: this.pieces,
      layers,
      studs,
    };
    this.heldScene = scene;
    link.sceneOf = scene;
    return scene;
  }

  private readonly heldPieceInput = new HeldModelsInput();
  private readonly heldTurn = new Float64Array(2);

  private writeHeldPiece(link: HeldModelsLink, words: LayoutWords, p: number): void {
    const entry = this.placements.at(p);
    const surface = this.framedSurfaces[p] ? this.surfaces.get(entry.piece) : undefined;
    const studs = this.support?.surfaceStuds(entry.piece);
    const piece = this.pieces[entry.piece];
    if (!surface || !studs || !piece) {
      words.push(NO_OBSTACLE);
      for (let k = 1; k < HELD_PIECE_WORDS; k++) words.push(0);
      return;
    }
    words.push(link.pieceId(surface, studs) ?? this.addHeldPiece(link, surface, studs));
    const at = poseLdu(entry.pose);
    const turn = rotateOutlineOffsetInto(UNIT_X, entry.pose.heading, NO_OFFSET, 0, this.heldTurn);
    words.push(at.x);
    words.push(at.z);
    words.push(turn[0] ?? 0);
    words.push(turn[1] ?? 0);
    words.push(entry.frame.xLdu);
    words.push(entry.frame.zLdu);
    const part = placedStudsInto(piece.partFrame, entry.pose, entry.frame, NO_ORIGINS, turn);
    words.push(part.x);
    words.push(part.z);
    words.push(part.cos);
    words.push(part.sin);
    words.push(part.exact ? 1 : 0);
    words.push(this.spanSurface[p] ?? Number.NaN);
  }

  private addHeldPiece(link: HeldModelsLink, surface: PieceSurface, studs: TrackStuds): number {
    const words = this.heldPieceInput.reset();
    words.push(0);
    for (const rings of [surface.body, surface.raised]) {
      words.push(rings.length);
      for (const ring of rings) {
        words.push(ring.length / 2);
        words.copy(ring, 0, ring.length);
      }
    }
    words.push(studs.shape.length);
    for (let s = 0; s < studs.shape.length; s++) {
      words.push(studs.origins[2 * s] ?? 0);
      words.push(studs.origins[2 * s + 1] ?? 0);
      words.push(studs.shape[s] ?? NO_STUD_SHAPE);
      const first = studs.sectionStart[s] ?? 0;
      const last = studs.sectionStart[s + 1] ?? 0;
      words.push(last - first);
      for (let k = first; k < last; k++) {
        const o = k * STUD_SECTION_FLOATS;
        words.push(studs.sections[o + STUD_SECTION_CODE] ?? 0);
        words.push(studs.sections[o + STUD_SECTION_SIZE] ?? 0);
        words.push(studs.sections[o + STUD_SECTION_FROM] ?? 0);
        words.push(studs.sections[o + STUD_SECTION_TO] ?? 0);
      }
    }
    return link.addPiece(surface, studs, this.heldPieceInput);
  }

  beginHeldModels(
    link: HeldModelsLink,
    input: HeldModelsInput,
    moving: ReadonlySet<number>,
    count: number,
  ): LayoutWords {
    this.servedHeldScene(link);
    this.heldReachCount = 0;
    const words = input.reset();
    words.ids(moving);
    words.push(count);
    return words;
  }

  private heldReach = new Float64Array(OUTLINE_BOX_FLOATS * 16);
  private heldReachHeights = new Float64Array(16);
  private heldReachCount = 0;
  private readonly heldReachSquares = new Map<number, Float64Array>();

  reachHeldModel(held: Readonly<HeldTrackPose>): void {
    const turn = held.turn;
    if (turn === null) return;
    for (let p = 0; p < turn.pieces; p++) {
      const pieceOutline = this.outlines.get(turn.catalogIndex[p] ?? NO_PIECE);
      if (!pieceOutline) continue;
      const outline = this.heldOutlineInto(
        pieceOutline,
        turn,
        p,
        held,
        this.framedScratchFor(pieceOutline.length),
      );
      if (this.heldReachCount === this.heldReachHeights.length) {
        const reach = new Float64Array(this.heldReach.length * 2);
        reach.set(this.heldReach);
        this.heldReach = reach;
        const heights = new Float64Array(this.heldReachHeights.length * 2);
        heights.set(this.heldReachHeights);
        this.heldReachHeights = heights;
      }
      const k = this.heldReachCount++;
      outlineBox(outline, this.heldReach, k * OUTLINE_BOX_FLOATS);
      this.heldReachHeights[k] = held.yPlates + (turn.yPlates[p] ?? 0);
    }
  }

  reachHeldModels(): void {
    const heights = this.heldReachHeights;
    for (let k = 0; k < this.heldReachCount; k++) {
      const yPlates = heights[k] ?? 0;
      if (Number.isNaN(yPlates)) continue;
      let count = 0;
      for (let j = k; j < this.heldReachCount; j++) {
        if (heights[j] === yPlates) count++;
      }
      const length = count * OUTLINE_BOX_FLOATS;
      let squares = this.heldReachSquares.get(yPlates);
      if (squares?.length !== length) {
        squares = new Float64Array(length);
        this.heldReachSquares.set(yPlates, squares);
      }
      let at = 0;
      for (let j = k; j < this.heldReachCount; j++) {
        if (heights[j] !== yPlates) continue;
        heights[j] = Number.NaN;
        for (let e = 0; e < OUTLINE_BOX_FLOATS; e++) {
          squares[at++] = this.heldReach[j * OUTLINE_BOX_FLOATS + e] ?? 0;
        }
      }
      this.bands.reaching(yPlates, yPlates, writeChunkSquares(squares, squares));
    }
    this.heldReachCount = 0;
  }

  writeHeldModel(
    input: HeldModelsInput,
    model: number,
    x: number,
    z: number,
    yLdu: number,
    cos: number,
    sin: number,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    movingOwners: ReadonlySet<number>,
    seated: StudSeatProbe,
    member: number,
  ): void {
    const words = input.floats;
    words.push(model);
    words.push(x);
    words.push(z);
    words.push(yLdu);
    words.push(cos);
    words.push(sin);
    const turn = held.turn;
    const carried = this.carriedJoinOwners;
    carried.clear();
    if (turn !== null) {
      this.addHeldJoins(PLACEMENT_OWNERS, turn, 0, turn.pieces, held, moving, carried);
    }
    const joined = this.withSeatedRamps(PLACEMENT_OWNERS, carried, seated);
    words.list(joined.ids, joined.count);
    words.list(carried.ids, carried.count);
    const fields = (this.heldPieceFields[member] ??= []);
    fields.length = 0;
    const countAt = words.count;
    words.push(0);
    if (turn === null) return;
    const box = this.collisionBox;
    for (let p = 0; p < turn.pieces; p++) {
      const pieceOutline = this.outlines.get(turn.catalogIndex[p] ?? NO_PIECE);
      if (!pieceOutline) continue;
      const outline = this.heldOutlineInto(
        pieceOutline,
        turn,
        p,
        held,
        this.framedScratchFor(pieceOutline.length),
      );
      outlineBox(outline, box, 0);
      const yPlates = held.yPlates + (turn.yPlates[p] ?? 0);
      const field = this.bands.reaching(
        yPlates,
        yPlates,
        writeChunkSquares(box, this.chunkSquareScratch),
      ).field;
      fields.push(field);
      input.clearance(field.clearance.engineHandle());
      words.push(outline.length / 2);
      words.copy(outline, 0, outline.length);
      const owners = this.heldPieceOwners;
      owners.clear();
      this.addHeldJoins(field, turn, p, p + 1, held, moving, owners);
      words.list(owners.ids, owners.count);
      words.list(this.skippedIds(field, moving, movingOwners));
    }
    words.words[countAt] = fields.length;
  }

  readHeldModel(
    answer: LayoutCursor,
    member: number,
    takes: StudTakeProbe,
    meets: HeldMeets,
  ): TrackBlock | null {
    const scene = this.heldScene;
    let block: TrackBlock | null = null;
    let stopped = false;
    let begun = false;
    for (let kind = answer.next(); kind !== HELD_MODEL_EVENT.end; kind = answer.next()) {
      const at = answer.next();
      const id = answer.next();
      if (stopped || scene === null) continue;
      switch (kind) {
        case HELD_MODEL_EVENT.blocked:
        case HELD_MODEL_EVENT.joined: {
          const field = scene.layers[at]?.field;
          if (!field) break;
          if (kind === HELD_MODEL_EVENT.joined) {
            if (!begun) this.beginHeldVerdicts();
            begun = true;
            if (this.heldClearOf(field.placementOf(id) ?? NO_OBSTACLE, meets)) break;
          }
          block = field.describe(id);
          stopped = true;
          break;
        }
        case HELD_MODEL_EVENT.stud: {
          const layer = scene.studs[at];
          if (!layer) break;
          const taken = takes(
            layer.x16[id] ?? 0,
            layer.z16[id] ?? 0,
            layer.bottomLdu * SIXTEENTHS_PER_LDU,
            layer.shape[id] ?? NO_STUD_SHAPE,
          );
          if (taken) break;
          block = TRACK_BLOCK;
          stopped = true;
          break;
        }
        case HELD_MODEL_EVENT.studBlocked:
          block = TRACK_BLOCK;
          stopped = true;
          break;
        case HELD_MODEL_EVENT.pieceBlocked:
          block = this.heldPieceFields[member]?.[at]?.describe(id) ?? null;
          stopped = true;
          break;
        default:
          throw new RangeError(`unknown held model event ${kind}`);
      }
    }
    return block;
  }

  modelTrackPlacement(
    rectsIn: SolidRects,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    seated: StudSeatProbe,
    meets: HeldMeets | null = null,
  ): number {
    const block = this.engine().withBatchedBlockers(() =>
      this.firstModelBlock(rectsIn, held, moving, NO_OWNERS, seated, true, null, meets),
    );
    return block.field?.placementOf(block.id) ?? NO_OBSTACLE;
  }

  tableCover(tablePlates: number, moving: ReadonlySet<number>, out: TableCover): TableCover | null {
    const field = this.bands.lyingAt(tablePlates);
    if (field.clearance.count === 0) return null;
    out.clearance = field.clearance.engineHandle();
    out.tracks = field.tracks;
    out.skipped = this.skippedIds(field, moving, NO_OWNERS);
    return out;
  }

  private firstModelBlock(
    rectsIn: SolidRects,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    movingOwners: ReadonlySet<number>,
    seated: StudSeatProbe | null,
    trackOnly: boolean,
    takes: StudTakeProbe | null,
    meets: HeldMeets | null,
  ): ModelBlock {
    const block = this.modelBlock;
    block.field = null;
    block.id = NO_OBSTACLE;
    block.studs = false;
    const turn = held.turn;
    const box = this.collisionBox;
    const rect = this.rectOutline;
    if (meets) this.beginHeldVerdicts();
    let studBlocked = false;
    const bands = this.pieceBands;
    for (let b = 0; b < bands.length; b++) {
      const band = bands[b];
      if (!band) continue;
      const low = band[0];
      const high = band[1];
      const layers = this.bands.solidLayers(low, high);
      for (let l = 0; l < layers.length; l++) {
        const layer = layers[l];
        if (!layer) continue;
        const field = layer.field;
        const skipped = this.skippedIds(field, moving, movingOwners);
        const carriedJoined = this.carriedJoinOwners;
        carriedJoined.clear();
        if (turn !== null)
          this.addHeldJoins(field, turn, 0, turn.pieces, held, moving, carriedJoined);
        const joined = seated ? this.withSeatedRamps(field, carriedJoined, seated) : carriedJoined;
        const solid = rectsIn(layer.bottomLdu, layer.topLdu);
        const rects = solid.rects;
        const floats = solid.floats;
        for (let r = 0; r < floats; r += OBSTACLE_RECT_FLOATS) {
          writeRectOutline(rect, rects, r);
          outlineBox(rect, box, 0);
          const hit = this.layerBlocker(layer, rects, r, joined, skipped, meets);
          if (field.isTrack(hit)) return this.blockAt(field, hit);
        }
      }
      if (!studBlocked && this.studBlocks(rectsIn, low, high, held, moving, takes)) {
        if (!trackOnly) return this.studBlock();
        studBlocked = true;
      }
    }
    if (turn === null) return studBlocked ? this.studBlock() : block;
    for (let p = 0; p < turn.pieces; p++) {
      const pieceOutline = this.outlines.get(turn.catalogIndex[p] ?? NO_PIECE);
      if (!pieceOutline) continue;
      const outline = this.heldOutlineInto(
        pieceOutline,
        turn,
        p,
        held,
        this.framedScratchFor(pieceOutline.length),
      );
      outlineBox(outline, box, 0);
      const yPlates = held.yPlates + (turn.yPlates[p] ?? 0);
      const field = trackOnly
        ? this.bands.solid(yPlates, yPlates)
        : this.bands.reaching(yPlates, yPlates, writeChunkSquares(box, this.chunkSquareScratch))
            .field;
      const skipped = this.skippedIds(field, moving, movingOwners);
      const joined = this.heldPieceOwners;
      joined.clear();
      this.addHeldJoins(field, turn, p, p + 1, held, moving, joined);
      const hit = field.clearance.blockerExcept(outline, box, 0, 0, joined.ids, skipped);
      if (hit !== NO_OBSTACLE) return this.blockAt(field, hit);
    }
    return studBlocked ? this.studBlock() : block;
  }

  private blockAt(field: DragField, id: number): ModelBlock {
    const block = this.modelBlock;
    block.field = field;
    block.id = id;
    block.studs = false;
    return block;
  }

  private studBlock(): ModelBlock {
    const block = this.modelBlock;
    block.field = null;
    block.id = NO_OBSTACLE;
    block.studs = true;
    return block;
  }

  private framedSurface(entry: TrackPlacement, surface: PieceSurface): FramedSurface {
    const known = this.framedSurfaceOf.get(entry);
    if (known) return known;
    const framed = (ring: Float64Array): Float64Array =>
      framedOutline(ring, entry.pose, entry.frame);
    const placed = {
      body: surface.body.map(framed),
      raised: surface.raised.map(framed),
      raisedHull: surface.raisedHull ? framed(surface.raisedHull) : null,
    };
    this.framedSurfaceOf.set(entry, placed);
    return placed;
  }

  private exactRings(layer: SolidLayer, placement: number): ReadonlyArray<Float64Array> {
    const framed = this.framedSurfaces[placement];
    if (!framed) return NO_RINGS;
    return layer.exact === EXACT_BODY ? framed.body : framed.raised;
  }

  private layerBlocker(
    layer: SolidLayer,
    rects: Float64Array,
    r: number,
    joined: OwnerList,
    skipped: ArrayLike<number>,
    meets: HeldMeets | null,
  ): number {
    const { field } = layer;
    const box = this.collisionBox;
    const rect = this.rectOutline;
    if (layer.exact === EXACT_NONE) {
      return meets
        ? this.heldBlocker(field, rect, box, joined, skipped, meets)
        : field.clearance.blockerExcept(rect, box, 0, 0, joined.ids, skipped);
    }
    const cleared = this.exactSkipped;
    cleared.take(skipped);
    const excused = meets ? NO_JOINS : joined.ids;
    for (;;) {
      const hit = field.clearance.blockerExcept(rect, box, 0, 0, excused, cleared.ids);
      if (!field.isTrack(hit)) return hit;
      const placement = layer.placementOf[hit] ?? NO_OBSTACLE;
      const touches = rectMeetsRings(rects, r, this.exactRings(layer, placement));
      if (touches && !this.heldExcuses(hit, placement, joined, meets)) return hit;
      cleared.add(hit);
    }
  }

  private heldExcuses(
    hit: number,
    placement: number,
    joined: OwnerList,
    meets: HeldMeets | null,
  ): boolean {
    return meets !== null && joined.has(hit) && this.heldClearOf(placement, meets);
  }

  private latticeStudSets(sets: LatticeStudSet[]): void {
    const support = this.support;
    if (!support) return;
    for (let p = 0; p < this.pieceCount; p++) {
      const entry = this.placements.at(p);
      if (entry.rise !== 0 || entry.frame.id !== WORLD_TRACK_FRAME.id) continue;
      const cached = this.studSetOf.get(entry);
      const set = cached?.support === support ? cached.set : this.latticeStudSet(p, entry, support);
      if (cached?.support !== support) this.studSetOf.set(entry, { support, set });
      if (set) sets.push(set);
    }
  }

  private latticeStudSet(
    p: number,
    entry: TrackPlacement,
    support: TrackSupport,
  ): LatticeStudSet | null {
    const outline = this.framed[p];
    const surfaceLdu = this.spanSurface[p] ?? Number.NaN;
    const table = outline ? this.latticeStudTable(entry, surfaceLdu, support) : null;
    if (!outline || !table) return null;
    const box = new Float64Array(OUTLINE_BOX_FLOATS);
    outlineBox(outline, box, 0);
    return {
      kind: "studs",
      key: laidPieceKey(entry),
      table,
      box: {
        minX: box[0] ?? 0,
        minY: this.spanBottom[p] ?? 0,
        minZ: box[1] ?? 0,
        maxX: box[2] ?? 0,
        maxY: this.spanTop[p] ?? 0,
        maxZ: box[3] ?? 0,
      },
    };
  }

  private latticeStudTable(
    entry: Pick<TrackPlacement, "piece" | "pose" | "frame">,
    surfaceLdu: number,
    support: TrackSupport,
  ): ConnectorTable | null {
    const studs = support.surfaceStuds(entry.piece);
    const piece = this.pieces[entry.piece];
    const y16 = surfaceLdu * SIXTEENTHS_PER_LDU;
    if (!studs || !piece || !Number.isInteger(y16)) return null;
    const count = studs.shape.length;
    const points = new Float64Array(count * PLACED_STUD_FLOATS);
    placedStudsInto(piece.partFrame, entry.pose, entry.frame, studs.origins, points);
    const kept: number[] = [];
    for (let s = 0; s < count; s++) {
      if (points[s * PLACED_STUD_FLOATS + 2] === 1) kept.push(s);
    }
    if (kept.length === 0) return null;
    const origin = new Int32Array(kept.length * ORIGIN_COORDINATES);
    const axisFree = new Float64Array(kept.length * ORIGIN_COORDINATES);
    const originFree = new Float64Array(kept.length * ORIGIN_COORDINATES);
    kept.forEach((s, k) => {
      origin[k * ORIGIN_COORDINATES] = points[s * PLACED_STUD_FLOATS] ?? 0;
      origin[k * ORIGIN_COORDINATES + 1] = y16;
      origin[k * ORIGIN_COORDINATES + 2] = points[s * PLACED_STUD_FLOATS + 1] ?? 0;
      for (let axis = 0; axis < ORIGIN_COORDINATES; axis++) {
        axisFree[k * ORIGIN_COORDINATES + axis] =
          studs.axisFree[s * ORIGIN_COORDINATES + axis] ?? 0;
        originFree[k * ORIGIN_COORDINATES + axis] =
          studs.originFree[s * ORIGIN_COORDINATES + axis] ?? 0;
      }
    });
    return new ConnectorTable(
      Uint16Array.from(kept, (s) => studs.shape[s] ?? 0),
      new Uint8Array(kept.length).fill(GENDER_MALE),
      Uint8Array.from(kept, (s) => studs.source[s] ?? 0),
      Uint8Array.from(kept, (s) => studs.status[s] ?? 0),
      origin,
      new Int8Array(kept.length).fill(AXIS_POS_Y),
      axisFree,
      Uint16Array.from(kept, (s) => studs.piece[s] ?? 0),
      originFree,
      NO_UNREADABLE,
    );
  }

  private studLayers(lowPlates: number, highPlates: number): ReadonlyArray<StudLayer> {
    let band = this.studLayerBands.get(lowPlates, highPlates);
    if (band && band.support === this.support && band.pieces === this.pieces) {
      if (band.surfaces === this.spanSurface) return band.layers;
    } else {
      band = {
        layers: [],
        groups: new Map(),
        entries: [],
        surfaces: this.spanSurface,
        bottoms: this.spanBottom,
        tops: this.spanTop,
        support: this.support,
        pieces: this.pieces,
      };
      this.studLayerBands.set(lowPlates, highPlates, band);
    }
    const kept = this.keptStudPieces(band);
    const groups = band.groups;
    for (const [group, layer] of groups) {
      let studs = layer.placement.length;
      while (studs > 0 && (layer.placement[studs - 1] ?? 0) >= kept) studs--;
      if (studs === 0) groups.delete(group);
      if (studs === 0 || studs === layer.placement.length) continue;
      layer.clearance.truncate(studs);
      layer.placement.length = studs;
      layer.x16.length = studs;
      layer.z16.length = studs;
      layer.shape.length = studs;
      layer.code.length = studs;
      layer.size.length = studs;
      layer.cells = null;
    }
    const spanBottomLdu = this.bands.bandBottomLdu(lowPlates);
    const spanTopLdu = this.bands.bandTopLdu(highPlates);
    const laid = this.combined.count;
    band.entries.length = Math.min(band.entries.length, kept);
    for (let p = kept; p < laid; p++) {
      const entry = this.placements.at(p);
      band.entries.push(entry);
      const surfaceLdu = this.spanSurface[p] ?? Number.NaN;
      if (Number.isNaN(surfaceLdu)) continue;
      if ((this.spanBottom[p] ?? 0) >= spanTopLdu || spanBottomLdu >= (this.spanTop[p] ?? 0)) {
        continue;
      }
      const studs = this.support?.surfaceStuds(entry.piece);
      const piece = this.pieces[entry.piece];
      if (!studs || !piece) continue;
      const count = studs.shape.length;
      if (this.studPoints.length < count * PLACED_STUD_FLOATS) {
        this.studPoints = new Float64Array(count * PLACED_STUD_FLOATS);
      }
      const points = this.studPoints;
      placedStudsInto(piece.partFrame, entry.pose, entry.frame, studs.origins, points);
      for (let s = 0; s < count; s++) {
        const at = s * PLACED_STUD_FLOATS;
        const x16 = points[at] ?? 0;
        const z16 = points[at + 1] ?? 0;
        const exact = points[at + 2] === 1;
        const last = studs.sectionStart[s + 1] ?? 0;
        for (let k = studs.sectionStart[s] ?? 0; k < last; k++) {
          const o = k * STUD_SECTION_FLOATS;
          const bottomLdu = surfaceLdu + (studs.sections[o + STUD_SECTION_FROM] ?? 0);
          const topLdu = surfaceLdu + (studs.sections[o + STUD_SECTION_TO] ?? 0);
          const size = studs.sections[o + STUD_SECTION_SIZE] ?? 0;
          const group = `${bottomLdu}:${topLdu}`;
          let layer = groups.get(group);
          if (!layer) {
            const clearance = new TrackClearance();
            this.serveClearances(clearance);
            layer = {
              bottomLdu,
              topLdu,
              clearance,
              placement: [],
              x16: [],
              z16: [],
              shape: [],
              code: [],
              size: [],
              cells: null,
            };
            groups.set(group, layer);
          }
          const x = x16 / SIXTEENTHS_PER_LDU;
          const z = z16 / SIXTEENTHS_PER_LDU;
          layer.clearance.addRect(x - size, z - size, x + size, z + size);
          layer.placement.push(p);
          layer.x16.push(x16);
          layer.z16.push(z16);
          layer.shape.push(exact ? (studs.shape[s] ?? NO_STUD_SHAPE) : NO_STUD_SHAPE);
          layer.code.push(studs.sections[o + STUD_SECTION_CODE] ?? 0);
          layer.size.push(size);
          layer.cells = null;
        }
      }
    }
    band.surfaces = this.spanSurface;
    band.bottoms = this.spanBottom;
    band.tops = this.spanTop;
    band.layers = [...groups.values()];
    return band.layers;
  }

  private keptStudPieces(band: StudLayerBand): number {
    const count = Math.min(band.entries.length, this.combined.count);
    let kept = 0;
    while (
      kept < count &&
      band.entries[kept] === this.placements.at(kept) &&
      Object.is(band.surfaces[kept], this.spanSurface[kept]) &&
      band.bottoms[kept] === this.spanBottom[kept] &&
      band.tops[kept] === this.spanTop[kept]
    ) {
      kept++;
    }
    return kept;
  }

  private studsToAsk(
    layer: StudLayer,
    box: Float64Array,
    moving: ReadonlySet<number>,
    joined: OwnerList,
  ): boolean {
    const near = this.nearStuds;
    const skipped = this.studSkips;
    const passed = this.studsPassed;
    layer.cells ??= studCells(layer);
    layer.cells.near(box, near);
    skipped.clear();
    for (let k = 0; k < near.length; k++) {
      const stud = near.ids[k] ?? NO_OBSTACLE;
      const placement = layer.placement[stud] ?? NO_OBSTACLE;
      if (!passed.known(placement)) {
        passed.mark(placement, moving.has(placement) || joined.has(placement));
      }
      if (passed.has(placement)) skipped.push(stud);
    }
    return skipped.length < near.length;
  }

  private studBlocks(
    rectsIn: SolidRects,
    lowPlates: number,
    highPlates: number,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    takes: StudTakeProbe | null,
  ): boolean {
    const layers = this.studLayers(lowPlates, highPlates);
    if (layers.length === 0) return false;
    const joined = this.studJoinOwners;
    joined.clear();
    const turn = held.turn;
    if (turn !== null)
      this.addHeldJoins(PLACEMENT_OWNERS, turn, 0, turn.pieces, held, moving, joined);
    const box = this.collisionBox;
    const rect = this.rectOutline;
    const excused = this.studExcused;
    const skipped = this.studSkips;
    this.studsPassed.begin(this.combined.count);
    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l];
      if (!layer) continue;
      const { rects, floats } = rectsIn(layer.bottomLdu, layer.topLdu);
      if (floats === 0) continue;
      for (let r = 0; r < floats; r += OBSTACLE_RECT_FLOATS) {
        writeRectOutline(rect, rects, r);
        outlineBox(rect, box, 0);
        if (!this.studsToAsk(layer, box, moving, joined)) continue;
        excused.clear();
        for (;;) {
          const hit = layer.clearance.blockerExcept(
            rect,
            box,
            0,
            0,
            excused.ids,
            skipped.ids,
            skipped.length,
          );
          if (hit === NO_OBSTACLE) break;
          excused.add(hit);
          const x16 = layer.x16[hit] ?? 0;
          const z16 = layer.z16[hit] ?? 0;
          const solid = rectMeetsSection(
            rects,
            r,
            x16 / SIXTEENTHS_PER_LDU,
            z16 / SIXTEENTHS_PER_LDU,
            layer.code[hit] ?? 0,
            layer.size[hit] ?? 0,
          );
          if (!solid) continue;
          const shape = layer.shape[hit] ?? NO_STUD_SHAPE;
          const taken =
            takes !== null &&
            shape !== NO_STUD_SHAPE &&
            takes(x16, z16, layer.bottomLdu * SIXTEENTHS_PER_LDU, shape);
          if (!taken) return true;
        }
      }
    }
    return false;
  }

  private heldOutlineInto(
    outline: Float64Array,
    turn: HeldTrackTurn,
    piece: number,
    held: Readonly<HeldTrackPose>,
    out: Float64Array,
  ): Float64Array {
    if (turn.inNumbers[piece] !== 1 || !shiftInNumbers(held)) {
      return this.exactHeldOutlineInto(outline, turn, piece, held, out);
    }
    const offset = this.heldOffset;
    writeZeta16NumberStuds(
      turn.coefficients,
      piece * ZETA16_COEFFICIENT_COUNT,
      held.xStuds,
      held.zStuds,
      offset,
    );
    offset[0] = (offset[0] ?? 0) * STUD_LDU;
    offset[1] = (offset[1] ?? 0) * STUD_LDU;
    const placed = rotateOutlineOffsetInto(outline, turn.heading[piece] ?? 0, offset, 0, out);
    const frameX = turn.frameXLdu[piece] ?? 0;
    const frameZ = turn.frameZLdu[piece] ?? 0;
    for (let i = 0; i < placed.length; i += 2) {
      placed[i] = (placed[i] ?? 0) + frameX;
      placed[i + 1] = (placed[i + 1] ?? 0) + frameZ;
    }
    return placed;
  }

  private exactHeldOutlineInto(
    outline: Float64Array,
    turn: HeldTrackTurn,
    piece: number,
    held: Readonly<HeldTrackPose>,
    out: Float64Array,
  ): Float64Array {
    const placement = turn.placements[piece] ?? POSE16_IDENTITY;
    const frameId = turn.frameId[piece] ?? WORLD_TRACK_FRAME.id;
    return framedOutlineInto(
      outline,
      pose16(shiftedPosition(placement.position, held), placement.heading),
      frameId === WORLD_TRACK_FRAME.id
        ? WORLD_TRACK_FRAME
        : { id: frameId, xLdu: turn.frameXLdu[piece] ?? 0, zLdu: turn.frameZLdu[piece] ?? 0 },
      out,
    );
  }

  private heldBlocker(
    field: DragField,
    rect: Float64Array,
    box: Float64Array,
    joined: OwnerList,
    skipped: ArrayLike<number>,
    meets: HeldMeets,
  ): number {
    const cleared = this.heldSkips;
    cleared.clear();
    const first = field.clearance.blockerExcept(rect, box, 0, 0, NO_JOINS, skipped, skipped.length);
    if (!field.isTrack(first) || !joined.has(first)) return first;
    if (!this.heldClearOf(field.placementOf(first) ?? NO_OBSTACLE, meets)) return first;
    cleared.pushAll(skipped);
    cleared.push(first);
    for (;;) {
      const hit = field.clearance.blockerExcept(
        rect,
        box,
        0,
        0,
        NO_JOINS,
        cleared.ids,
        cleared.length,
      );
      if (!field.isTrack(hit) || !joined.has(hit)) return hit;
      if (!this.heldClearOf(field.placementOf(hit) ?? NO_OBSTACLE, meets)) return hit;
      cleared.push(hit);
    }
  }

  private beginHeldVerdicts(): void {
    const combined = this.combined;
    if (this.heldVerdictAt.length < combined.count) {
      this.heldVerdictAt = new Int32Array(combined.count);
      this.heldVerdictClear = new Uint8Array(combined.count);
      this.heldVerdictCheck = 0;
    }
    if (this.heldVerdictCheck === HELD_VERDICT_CHECKS) {
      this.heldVerdictAt.fill(0);
      this.heldVerdictCheck = 0;
    }
    this.heldVerdictCheck++;
    const stale = this.heldPosesOf !== combined || this.heldPosesVersion !== this.changes;
    if (this.heldPoseKnown.length < combined.count) {
      this.heldPoseKnown = new Uint8Array(combined.count);
      this.heldPoseStuds = new Float64Array(2 * combined.count);
      this.heldPoseHeading = new Uint8Array(combined.count);
    } else if (stale) {
      this.heldPoseKnown.fill(0);
    }
    this.heldPosesOf = combined;
    this.heldPosesVersion = this.changes;
  }

  private heldClearOf(placement: number, meets: HeldMeets): boolean {
    const combined = this.combined;
    if (placement < 0 || placement >= combined.count) return true;
    if (this.heldVerdictAt[placement] === this.heldVerdictCheck) {
      return this.heldVerdictClear[placement] === 1;
    }
    const part = this.byCatalogIndex.get(combined.piece(placement));
    const posable = part !== undefined && combined.rise(placement) === 0;
    let clear = true;
    if (posable) {
      this.knowHeldPose(placement);
      clear = !meets(
        part,
        this.heldPoseStuds[2 * placement] ?? 0,
        this.heldPoseStuds[2 * placement + 1] ?? 0,
        this.heldPoseHeading[placement] ?? 0,
        combined.yPlates(placement),
      );
    }
    this.heldVerdictAt[placement] = this.heldVerdictCheck;
    this.heldVerdictClear[placement] = clear ? 1 : 0;
    return clear;
  }

  private knowHeldPose(placement: number): void {
    if (this.heldPoseKnown[placement] === 1) return;
    const pose = this.combined.pose(placement);
    const frame = this.combined.frame(placement);
    const studs = this.placementStuds(pose);
    this.heldPoseStuds[2 * placement] = (studs[0] ?? 0) + frame.xLdu / STUD_LDU;
    this.heldPoseStuds[2 * placement + 1] = (studs[1] ?? 0) + frame.zLdu / STUD_LDU;
    this.heldPoseHeading[placement] = pose.heading;
    this.heldPoseKnown[placement] = 1;
  }

  private addHeldJoins(
    field: Pick<DragField, "pieceOwner">,
    turn: HeldTrackTurn,
    fromPiece: number,
    toPiece: number,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    owners: OwnerList,
  ): void {
    const ends = this.heldEndsOf(turn);
    const open = this.openEndNumbers();
    const openInNumbers = this.openEndsInNumbers;
    const shiftFits = shiftInNumbers(held);
    const last = ends.firstEnd[toPiece] ?? 0;
    for (let piece = fromPiece; piece < toPiece; piece++) {
      const plates = held.yPlates + (turn.yPlates[piece] ?? 0);
      if (turn.frameId[piece] !== WORLD_TRACK_FRAME.id) {
        this.addRunJoins(field, turn, piece, plates, held, moving, owners);
        continue;
      }
      const pieceLast = ends.firstEnd[piece + 1] ?? last;
      for (let end = ends.firstEnd[piece] ?? last; end < pieceLast; end++) {
        const heading = ends.heading[end] ?? 0;
        const at = end * ZETA16_COEFFICIENT_COUNT;
        const endFits = shiftFits && ends.inNumbers[end] === 1;
        for (let index = 0; index < this.ends.length; index++) {
          const placedEnd = this.ends[index];
          const placed = this.endOwners[index];
          if (!placedEnd || this.endPlates[index] !== plates) continue;
          if (normalizeHeading16(placedEnd.heading - heading) !== HALF_TURN_16) continue;
          const placedAt = index * ZETA16_COEFFICIENT_COUNT;
          const meets =
            endFits && openInNumbers[index] === 1
              ? sameShiftedCoefficients(
                  open,
                  placedAt,
                  ends.coefficients,
                  at,
                  held.xStuds,
                  held.zStuds,
                )
              : this.heldEndMeets(placedEnd, ends, end, held);
          if (!meets) continue;
          if (placed !== undefined && moving.has(placed)) continue;
          owners.add(field.pieceOwner(placed));
        }
        if (moving.size === 0) continue;
        const freed = this.freedEnds(moving);
        for (let index = 0; index < freed.owners.length; index++) {
          const freedEnd = freed.poses[index];
          if (!freedEnd || freed.plates[index] !== plates) continue;
          if (normalizeHeading16(freedEnd.heading - heading) !== HALF_TURN_16) continue;
          const freedAt = index * ZETA16_COEFFICIENT_COUNT;
          const meets =
            endFits && freed.inNumbers[index] === 1
              ? sameShiftedCoefficients(
                  freed.coefficients,
                  freedAt,
                  ends.coefficients,
                  at,
                  held.xStuds,
                  held.zStuds,
                )
              : this.heldEndMeets(freedEnd, ends, end, held);
          if (!meets) continue;
          owners.add(field.pieceOwner(freed.owners[index]));
        }
      }
    }
  }

  private addRunJoins(
    field: Pick<DragField, "pieceOwner">,
    turn: HeldTrackTurn,
    piece: number,
    plates: number,
    held: Readonly<HeldTrackPose>,
    moving: ReadonlySet<number>,
    owners: OwnerList,
  ): void {
    const placed = this.runEndsPlaced();
    const ends = this.heldEndsOf(turn);
    const shiftFits = shiftInNumbers(held);
    const xLdu = turn.frameXLdu[piece] ?? 0;
    const zLdu = turn.frameZLdu[piece] ?? 0;
    const last = ends.firstEnd[piece + 1] ?? 0;
    for (let end = ends.firstEnd[piece] ?? last; end < last; end++) {
      const heading = ends.heading[end] ?? 0;
      const endFits = shiftFits && ends.inNumbers[end] === 1;
      for (let index = 0; index < placed.poses.length; index++) {
        const placedEnd = placed.poses[index];
        const offset = placed.offsets[index];
        const owner = placed.owners[index] ?? NO_OBSTACLE;
        if (!placedEnd || placed.plates[index] !== plates || moving.has(owner)) continue;
        if (offset?.xLdu !== xLdu || offset.zLdu !== zLdu) continue;
        if (normalizeHeading16(placedEnd.heading - heading) !== HALF_TURN_16) continue;
        const meets =
          endFits && placed.inNumbers[index] === 1
            ? sameShiftedCoefficients(
                placed.coefficients,
                index * ZETA16_COEFFICIENT_COUNT,
                ends.coefficients,
                end * ZETA16_COEFFICIENT_COUNT,
                held.xStuds,
                held.zStuds,
              )
            : this.heldEndMeets(placedEnd, ends, end, held);
        if (meets) owners.add(field.pieceOwner(owner));
      }
    }
  }

  private runEndsPlaced(): RunEnds {
    if (this.placedRunEnds) return this.placedRunEnds;
    const poses: Pose16[] = [];
    const plates: number[] = [];
    const offsets: RunOffset[] = [];
    const owners: number[] = [];
    this.placedEnds.forEach(({ placement: { frame }, ends }, p) => {
      if (frame.id === WORLD_TRACK_FRAME.id) return;
      for (const { pose, yPlates } of ends) {
        poses.push(pose);
        plates.push(yPlates);
        offsets.push(frame);
        owners.push(p);
      }
    });
    this.placedRunEnds = { poses, plates, offsets, owners, ...numbersOf(poses) };
    return this.placedRunEnds;
  }

  private heldEndMeets(
    placedEnd: Pose16,
    ends: HeldTurnEnds,
    end: number,
    held: Readonly<HeldTrackPose>,
  ): boolean {
    const heldEnd = ends.poses[end] ?? POSE16_IDENTITY;
    return zeta16Equals(placedEnd.position, shiftedPosition(heldEnd.position, held));
  }

  private heldEndsOf(turn: HeldTrackTurn): HeldTurnEnds {
    const known = this.heldTurnEnds.get(turn);
    if (known) return known;
    const firstEnd = new Int32Array(turn.pieces + 1);
    const ends: Pose16[] = [];
    for (let piece = 0; piece < turn.pieces; piece++) {
      firstEnd[piece] = ends.length;
      const placement = turn.placements[piece];
      if (!placement) continue;
      const connectors =
        this.layout.pieces[turn.catalogIndex[piece] ?? NO_PIECE]?.connectors ?? NO_POSES;
      for (const local of connectors) {
        if (local) ends.push(composePose16(placement, local));
      }
    }
    firstEnd[turn.pieces] = ends.length;
    const coefficients = new Float64Array(ends.length * ZETA16_COEFFICIENT_COUNT);
    const heading = new Int32Array(ends.length);
    const inNumbers = new Uint8Array(ends.length);
    for (let e = 0; e < ends.length; e++) {
      const end = ends[e] ?? POSE16_IDENTITY;
      const at = e * ZETA16_COEFFICIENT_COUNT;
      inNumbers[e] = writeZeta16Numbers(end.position, coefficients, at) ? 1 : 0;
      heading[e] = end.heading;
    }
    const turned: HeldTurnEnds = { firstEnd, heading, coefficients, inNumbers, poses: ends };
    this.heldTurnEnds.set(turn, turned);
    return turned;
  }

  private openEndNumbers(): Float64Array {
    const known = this.openEndCoefficients;
    if (known) return known;
    const coefficients = new Float64Array(this.ends.length * ZETA16_COEFFICIENT_COUNT);
    const inNumbers = new Uint8Array(this.ends.length);
    for (let index = 0; index < this.ends.length; index++) {
      const pose = this.ends[index] ?? POSE16_IDENTITY;
      const at = index * ZETA16_COEFFICIENT_COUNT;
      inNumbers[index] = writeZeta16Numbers(pose.position, coefficients, at) ? 1 : 0;
    }
    this.openEndsInNumbers = inNumbers;
    this.openEndCoefficients = coefficients;
    return coefficients;
  }

  private withSeatedRamps(
    field: Pick<DragField, "pieceOwner">,
    joined: OwnerList,
    seated: StudSeatProbe,
  ): OwnerList {
    const rows = this.rampEndRows();
    if (rows.length === 0) return joined;
    const owners = this.seatedRampOwners;
    owners.copy(joined);
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      const owner = field.pieceOwner(row.piece);
      if (owners.has(owner)) continue;
      for (let i = 0; i < row.cells.length; i += 2) {
        if (!seated(row.cells[i] ?? 0, row.cells[i + 1] ?? 0, row.baseLdu)) continue;
        owners.add(owner);
        break;
      }
    }
    return owners;
  }

  private rampEndRows(): ReadonlyArray<RampEndRow> {
    const support = this.support;
    if (this.rampRowsGraph === this.graph && this.rampRowsSupport === support) {
      return this.rampRows;
    }
    this.rampRowsGraph = this.graph;
    this.rampRowsSupport = support;
    const rows: RampEndRow[] = [];
    this.rampRows = rows;
    if (!support) return rows;
    const graph = this.graph;
    const layout = this.combined;
    for (let p = 0; p < layout.count; p++) {
      if (layout.rise(p) === 0 || layout.frame(p).id !== WORLD_TRACK_FRAME.id) continue;
      const catalogIndex = layout.piece(p);
      const piece = this.pieces[catalogIndex];
      if (!piece) continue;
      const last = graph.endStart[p + 1] ?? 0;
      for (let end = graph.endStart[p] ?? 0; end < last; end++) {
        const at = {
          xLdu: graph.endXLdu[end] ?? 0,
          zLdu: graph.endZLdu[end] ?? 0,
          heading: graph.endHeading[end] ?? 0,
        };
        const cells = support.endRowCells(catalogIndex, piece.partFrame, layout.pose(p), at);
        if (cells.length === 0) continue;
        const baseLdu = this.bandBottomLdu(graph.endYPlates[end] ?? GROUND_PLATES);
        rows.push({ piece: p, baseLdu, cells });
      }
    }
    return rows;
  }

  private framedScratchFor(floats: number): Float64Array {
    let scratch = this.framedScratch.get(floats);
    if (!scratch) {
      scratch = new Float64Array(floats);
      this.framedScratch.set(floats, scratch);
    }
    return scratch;
  }

  closure(from: number, to: number): ExtensionJoin {
    const start = this.ends[from];
    const goal = this.ends[to];
    if (!start || !goal) throw new RangeError(`no open ends ${from} and ${to} to join`);
    if (!this.endJoinable[from] || !this.endJoinable[to]) {
      return { kind: "refused", refusal: "impossible", blocked: null };
    }
    const startPlates = this.endHeight(from);
    const { field, pending } = this.bands.laying(startPlates, startPlates);
    if (pending) return { kind: "refused", refusal: "pending", blocked: null };
    const result = this.active.closures.solveWhole(
      start,
      goal,
      field,
      field.pieceOwner(this.endOwners[from]),
      field.pieceOwner(this.endOwners[to]),
    );
    switch (result.kind) {
      case "exact": {
        const moves = runMoves(this.kit, result.run);
        const plan = this.runPlan(startPlates, moves, this.endHeight(to));
        if (plan.kind === "too-steep") {
          return { kind: "refused", refusal: "too-steep", blocked: null };
        }
        const blocked = this.raisedBlock(start, startPlates, moves, plan.heights);
        if (blocked) return { kind: "refused", refusal: "blocked", blocked: blocked.block };
        return result;
      }
      case "blocked":
        return { kind: "refused", refusal: "blocked", blocked: field.describe(result.blocker) };
      case "impossible":
      case "limit":
        return { kind: "refused", refusal: result.kind, blocked: null };
      default: {
        const unhandled: never = result;
        throw new Error(`unhandled closure ${String(unhandled)}`);
      }
    }
  }

  joinedEnd(from: number, move: TrackMove): number | null {
    const start = this.ends[from];
    if (!start) throw new RangeError(`no open end ${from} to lay ${move.piece.id} on`);
    const { end } = layMoves(start, [move]);
    return this.openEndJoining(end, this.pieceHeights(from, move).endPlates);
  }

  pieceFit(from: number, move: TrackMove): PieceFit {
    const start = this.ends[from];
    const laid = start ? layMoves(start, [move]) : null;
    const piece = laid?.placed[0];
    if (!laid || !piece) throw new RangeError(`no open end ${from} to lay ${move.piece.id} on`);
    const yPlates = this.endHeight(from);
    return {
      joins: this.openEndJoining(laid.end, yPlates),
      blocked: this.pieceBlock(this.movePart(move).catalogIndex, piece.placement, yPlates),
    };
  }

  descent(from: number): DescentRun | null {
    const start = this.ends[from];
    if (!start) throw new RangeError(`there is no open end ${from}`);
    const startPlates = this.endHeight(from);
    const query = {
      plates: startPlates,
      risePerPiece: this.risePerPiece,
      heading: start.heading,
      obstacles: null,
    };
    const planned = this.descentPlan(query);
    if (!planned) return null;
    const { kit } = this;
    const candidates = [kit.straight, kit.left, kit.right].map((move) => {
      const moves = Array.from({ length: planned.yPlates.length }, () => move);
      const { placed, end } = layMoves(start, moves);
      const blocked = placed.map((piece, at) =>
        this.pieceBlock(
          this.movePart(move).catalogIndex,
          piece.placement,
          planned.yPlates[at] ?? startPlates,
          planned.rises[at] ?? 0,
        ),
      );
      return { moves, end, blocked };
    });
    const obstacles = candidates.flatMap((candidate) => candidate.blocked.map((b) => b !== null));
    const chosen = this.descentPlan({ ...query, obstacles });
    const at = chosen?.chosen ?? planned.chosen;
    const run = candidates[at];
    if (!run) return null;
    const loops = planned.loopsAt[at] ?? null;
    const blocked =
      run.blocked.find((b) => b !== null) ?? (loops === null ? null : DESCENT_LOOPS_BLOCK);
    return {
      moves: run.moves,
      joins: this.openEndJoining(run.end, GROUND_PLATES),
      blocked,
      rises: planned.rises,
    };
  }

  private descentPlan(query: Omit<KernelDescent, "kit">): KernelDescentPlan | null {
    const engine = this.dragEngine();
    return engine.descent({ ...query, kit: this.active.router.kitHandle(engine) });
  }

  pieceLabel(piece: TrackPieceDef): string {
    return this.pieceSet.label(this.placeablePiece(piece.id).catalogIndex);
  }

  branchEnd(end: number): boolean {
    const owner = this.endOwners[end];
    if (owner === undefined) return false;
    return (this.pieces[this.combined.piece(owner)]?.connectors.length ?? 0) > ENDS_PER_RUN;
  }

  private openEndJoining(end: Pose16, plates: number): number | null {
    const joined = this.ends.findIndex(
      (open, index) =>
        this.endPlates[index] === plates &&
        this.endJoinable[index] === true &&
        posesJoin16(end, open),
    );
    return joined < 0 ? null : joined;
  }

  private pieceHeights(from: number, move: TrackMove): RunHeights {
    const plan = this.runPlan(this.endHeight(from), [move], this.levelJoinPlates(from, move));
    if (plan.kind === "too-steep")
      throw new Error("a run that ends level or without a goal height is never too steep");
    return plan.heights;
  }

  private levelJoinPlates(from: number, move: TrackMove): number | null {
    const start = this.ends[from];
    if (this.heightChosen || !start) return null;
    const plates = this.endHeight(from);
    const joins = this.openEndJoining(layMoves(start, [move]).end, plates);
    return joins === null ? null : plates;
  }

  onSeam(from: number, moves: ReadonlyArray<TrackMove>): boolean {
    const start = this.ends[from];
    if (!start || !this.seamRuns.active) return false;
    return this.seamPrefix(start, moves) < moves.length;
  }

  crosses(from: number, move: TrackMove, joins: number | null): TrackBlock | null {
    const start = this.ends[from];
    const placed = start ? layMoves(start, [move]).placed[0] : undefined;
    if (!start || !placed) throw new RangeError(`no open end ${from} to lay ${move.piece.id} on`);
    const startPlates = this.endHeight(from);
    const heights = this.pieceHeights(from, move);
    const raised = this.raisedBlock(start, startPlates, [move], heights);
    if (raised) return raised.block;
    const { field } = this.bands.laying(startPlates, startPlates);
    const part = this.movePart(move);
    const exceptA = field.pieceOwner(this.endOwners[from]);
    const exceptB = joins === null ? NO_OBSTACLE : field.pieceOwner(this.endOwners[joins]);
    const studs = this.placementStuds(placed.placement);
    const xStuds = studs[0] ?? 0;
    const zStuds = studs[1] ?? 0;
    const skips = this.blockSkips;
    skips.clear();
    for (;;) {
      const blocker = field.clearance.pieceBlocker(
        part.outline,
        placed.placement,
        exceptA,
        exceptB,
        skips.ids,
        skips.length,
      );
      const heading = placed.placement.heading;
      if (this.clearsModel(field, blocker, part, xStuds, zStuds, heading, startPlates, skips)) {
        continue;
      }
      const owner = field.ownerOf(blocker);
      this.rampKit();
      if (
        owner === NO_OBSTACLE ||
        !this.rampInputs.rests(
          this.bands,
          field,
          blocker,
          part.catalogIndex,
          placed.placement,
          heights.yPlates[0] ?? startPlates,
          heights.rise[0] ?? 0,
        )
      ) {
        return field.describe(blocker);
      }
      field.pushOwnerIds(owner, skips);
      skips.push(blocker);
    }
  }

  private meetingBlocker(
    field: DragField,
    part: KitPart,
    xStuds: number,
    zStuds: number,
    heading: number,
    yPlates: number,
    outline: Float64Array,
    box: Float64Array,
    joined: ArrayLike<number>,
    skipping: ArrayLike<number>,
  ): number {
    const skips = this.blockSkips;
    const x = xStuds * STUD_LDU;
    const z = zStuds * STUD_LDU;
    const nearby = this.nearbySkips(field, box, x, z, joined, skipping, skips);
    if (!nearby) {
      skips.clear();
      skips.pushAll(skipping);
    }
    for (;;) {
      if (nearby && !this.nearby.anyLeft(skips)) return NO_OBSTACLE;
      const blocker = field.clearance.blockerExcept(
        outline,
        box,
        x,
        z,
        joined,
        skips.ids,
        skips.length,
      );
      if (!this.clearsModel(field, blocker, part, xStuds, zStuds, heading, yPlates, skips)) {
        return blocker;
      }
    }
  }

  moveDrag(hitX: number, hitZ: number): void {
    const drag = this.drag;
    if (!drag) return;
    const began = performance.now();
    drag.extend(hitX, hitZ);
    this.lastSolveMs = performance.now() - began;
    this.solveSamples.push(this.lastSolveMs);
  }

  solveStats(): TrackSolveStats | null {
    return this.solveSamples.live();
  }

  isDragging(): boolean {
    return this.drag !== null;
  }

  dragLaidAny(): boolean {
    return this.drag?.laidAny ?? false;
  }

  currentDrag(): object | null {
    return this.drag;
  }

  dragView(): TrackDragView | null {
    const view = this.drag?.view(this.lastSolveMs);
    if (!view) return null;
    const run = this.dragRun();
    if (!run) return view;
    const shown = this.shownDragView;
    if (
      shown !== null &&
      view === this.shownDragFrom &&
      run === this.shownDragRun &&
      this.graph === this.shownDragGraph
    ) {
      return shown;
    }
    const derived = this.derivedDragViewOf(view, run);
    this.shownDragFrom = view;
    this.shownDragRun = run;
    this.shownDragGraph = this.graph;
    this.shownDragView = derived;
    return derived;
  }

  private derivedDragViewOf(view: TrackDragView, run: DragRun): TrackDragView {
    if (run.refusal) return derivedDragView(view, { closure: run.refusal, blocked: run.blocked });
    if (run.strokeMiss.length > 0) return derivedDragView(view, { fitMiss: run.strokeMiss });
    const moves = run.moves;
    let straights = 0;
    for (let i = 0; i < moves.length; i++) {
      if (moves[i]?.turn === 0) straights++;
    }
    const counted = {
      pieces: moves.length,
      straights,
      curves: moves.length - straights,
      blocked: run.blocked,
    };
    const mixed =
      view.noFit === null && view.smartSkip === null ? this.dragJoinedRails(run) : NO_MISMATCHES;
    if (run.lifts.length > 0) {
      return derivedDragView(view, {
        ...counted,
        replaces: run.lifts.length,
        smart: this.smartPieces(run, mixed.filter(namesPart)),
        mixedJoins: mixed.filter((join) => !namesPart(join)),
      });
    }
    if (mixed.length === 0) {
      return moves.length === view.pieces ? view : derivedDragView(view, counted);
    }
    return derivedDragView(view, { ...counted, mixedJoins: mixed });
  }

  private joinedRailMismatches(
    run: RunRails,
    leaving: ReadonlySet<number> = NO_REPLACED,
    named: ReadonlySet<number> = NO_REPLACED,
  ): ReadonlyArray<RailMismatch> {
    const known = this.runRails.get(run);
    if (known && known.graph === this.graph) return known.found;
    const { placed } = layMoves(run.start, run.moves);
    const found = this.mixedJoinsOf(
      this.railSet(
        run.moves.flatMap((move, i) => {
          const at = placed[i];
          if (!at) return [];
          return [
            {
              catalogIndex: this.movePart(move).catalogIndex,
              placement: at.placement,
              plates: run.heights.yPlates[i] ?? this.dragPlates,
              rise: run.heights.rise[i] ?? 0,
            },
          ];
        }),
      ),
      leaving,
      named,
    );
    this.runRails.set(run, { graph: this.graph, found });
    return found;
  }

  private dragJoinedRails(run: DragRun): ReadonlyArray<RailMismatch> {
    const known = this.runRails.get(run);
    if (known && known.graph === this.graph) return known.found;
    const joined = this.joinedRailMismatches(
      run,
      new Set(run.lifts),
      new Set(run.lifts.length > 0 ? run.replaces.partAt : []),
    );
    const notes =
      run.lifts.length > 0
        ? this.bandNotes(run).filter(
            (note) => !joined.some((join) => join.piece === note.piece && join.run === note.run),
          )
        : NO_MISMATCHES;
    const found = notes.length === 0 ? joined : [...joined, ...notes];
    this.runRails.set(run, { graph: this.graph, found });
    return found;
  }

  private bandNotes({ moves, replaces: { pieces, partAt } }: DragRun): ReadonlyArray<RailMismatch> {
    const rails = this.mixedRails();
    const found: RailMismatch[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const move = moves[partAt[i] ?? -1];
      const laid = pieces[i];
      if (!move || laid === undefined) continue;
      const inserted = this.movePart(move);
      const replaced = this.placedAt(laid).part;
      if (!rails.bandOnly(inserted.catalogIndex, replaced.catalogIndex)) continue;
      const note = {
        ...this.namedJoin(
          inserted.catalogIndex,
          this.railJoin(inserted.piece, 0, replaced.piece, 0),
        ),
        mixedSystems: false,
      };
      if (!found.some((other) => other.piece === note.piece && other.run === note.run)) {
        found.push(note);
      }
    }
    return found;
  }

  private smartPieces(
    { moves, replaces, lifts }: DragRun,
    mismatched: ReadonlyArray<RailMismatch>,
  ): SmartPieces {
    const insertedAt = new Set(replaces.partAt);
    const inserted: Array<Omit<NamedPieceCount, "count">> = [];
    const leads: PieceKind[] = [];
    moves.forEach((move, at) => {
      const { catalogIndex, piece } = this.movePart(move);
      if (insertedAt.has(at)) {
        inserted.push({ kind: piece.kind, part: this.pieceSet.partNumber(catalogIndex) });
      } else {
        leads.push(piece.kind);
      }
    });
    return {
      inserted: partCounts(inserted),
      leads: kindCounts(leads),
      lifted: kindCounts(lifts.map((laid) => this.placedAt(laid).part.piece.kind)),
      mismatched,
    };
  }

  private systemName({ part, system, title }: TrackPiece): string {
    const kit = this.systemKits.get(system);
    if (kit) {
      return trackSystemName(
        [kit.straight, kit.curve].flatMap((drawn) => (drawn ? [drawn.piece.title] : [])),
      );
    }
    if (isCustomPartId(part)) return trackSystemName([title]);
    return trackSystemName(
      this.pieces
        .filter((piece) => piece.system === system && !isCustomPartId(piece.part))
        .map((piece) => piece.title),
    );
  }

  private runPlan(
    startPlates: number,
    moves: ReadonlyArray<TrackMove>,
    goalPlates: number | null,
    levelUntil = 0,
  ): RunHeightsResult {
    const toward = goalPlates ?? this.heightPlates;
    const free = Math.max(0, moves.length - levelUntil);
    const reached = reachablePlates(startPlates, toward, free, this.risePerPiece);
    const straights = moves.slice(moves.length - free).map((move) => move.turn === 0);
    const ramp = rampRises(startPlates, reached, straights, this.risePerPiece);
    if (!ramp) throw new Error(`a run of ${free} pieces can't reach ${reached} plates`);
    const rises = new Int8Array(moves.length);
    rises.set(ramp, moves.length - free);
    const heights = runHeights(moves, startPlates, rises);
    return {
      kind: goalPlates === null || reached === goalPlates ? "heights" : "too-steep",
      heights,
    };
  }

  private raisedBlock(
    start: Pose16,
    startPlates: number,
    moves: ReadonlyArray<TrackMove>,
    heights: RunHeights,
  ): RaisedBlock | null {
    const { placed } = layMoves(start, moves);
    for (let at = 0; at < placed.length; at++) {
      const move = moves[at];
      const piece = placed[at];
      const yPlates = heights.yPlates[at] ?? startPlates;
      const rise = heights.rise[at] ?? 0;
      if (!move || !piece || (rise === 0 && yPlates === startPlates)) continue;
      const block = this.pieceBlock(
        this.movePart(move).catalogIndex,
        piece.placement,
        yPlates,
        rise,
      );
      if (block) return { at, block };
    }
    return null;
  }

  private dragRun(): DragRun | null {
    const drag = this.drag;
    if (!drag) return null;
    const route = drag.route();
    if (
      this.dragRunComputed &&
      route === this.dragRunRoute &&
      this.dragPlates === this.dragRunStartPlates &&
      this.heightPlates === this.dragRunHeightPlates &&
      this.risePerPiece === this.dragRunRise &&
      this.bands.version === this.dragRunBands &&
      this.seamRuns.version === this.dragRunTables
    ) {
      return this.lastDragRun;
    }
    const planned = this.planDragRun(route);
    const run = planned && this.seamClearRun(planned);
    this.dragRunComputed = true;
    this.dragRunTables = this.seamRuns.version;
    this.dragRunRoute = route;
    this.dragRunStartPlates = this.dragPlates;
    this.dragRunHeightPlates = this.heightPlates;
    this.dragRunRise = this.risePerPiece;
    this.dragRunBands = this.bands.version;
    this.lastDragRun = run;
    return run;
  }

  private planDragRun(route: DragRoute): DragRun | null {
    if (!route.start) return null;
    const { start } = route;
    const startPlates = this.dragPlates;
    const joining = route.closure === "exact" && route.withheld === null;
    const goalPlates = joining && route.goalEnd !== null ? this.endHeight(route.goalEnd) : null;
    const shown = route.blockedMove ? [...route.moves, route.blockedMove] : route.moves;
    const { replaces } = route;
    const planned = this.runPlan(startPlates, shown, goalPlates, levelThrough(replaces));
    const { heights } = planned;
    const whole = {
      route,
      start,
      heights,
      moves: route.moves,
      refused: route.blockedMove,
      replaces,
      fitGhost: route.fitGhost ? { fit: route.fitGhost, yPlates: startPlates } : null,
      strokeMiss: this.strokeMiss(route, start, startPlates),
    };
    if (planned.kind === "too-steep") {
      return { ...whole, refusal: "too-steep", blocked: null, lifts: NO_LIFTS };
    }
    const raised = this.raisedBlock(start, startPlates, route.moves, heights);
    if (!raised)
      return { ...whole, refusal: null, blocked: route.blocked, lifts: liftsOf(replaces) };
    const kept = replacementsBefore(replaces, raised.at);
    const cut = {
      ...whole,
      moves: route.moves.slice(0, raised.at),
      refused: route.moves[raised.at] ?? null,
      replaces: kept,
    };
    return joining
      ? { ...cut, refusal: "blocked", blocked: raised.block, lifts: NO_LIFTS }
      : { ...cut, refusal: null, blocked: raised.block, lifts: liftsOf(kept) };
  }

  private loopOnSeam(loop: LoopClosure): boolean {
    if (!this.seamRuns.active) return false;
    return this.seamPrefix(loop.start, loop.moves, loop.goal) < loop.moves.length;
  }

  private seamPrefix(
    start: Pose16,
    moves: ReadonlyArray<TrackMove>,
    goal: Pose16 | null = null,
    frame?: TrackFrame,
  ): number {
    const { outlines } = this.active;
    return this.seamRuns.clearPrefix(outlines, this.seamOutlineOf, start, moves, goal, frame);
  }

  private readonly seamOutlineOf = (move: TrackMove): KernelPlanOutline => this.seamOutline(move);

  private seamClearRun(run: DragRun): DragRun {
    if (run.refusal !== null || !this.seamRuns.active) return run;
    const clear = this.seamPrefix(run.start, run.moves, null, run.route.frame);
    if (clear >= run.moves.length) return run;
    const joining = run.route.closure === "exact" && run.route.withheld === null;
    const kept = replacementsBefore(run.replaces, clear);
    return {
      ...run,
      moves: run.moves.slice(0, clear),
      heights: heightsBefore(run.heights, clear),
      refused: run.moves[clear] ?? run.refused,
      replaces: kept,
      lifts: joining ? NO_LIFTS : liftsOf(kept),
      refusal: joining ? "blocked" : null,
    };
  }

  private strokeMiss(route: DragRoute, start: Pose16, startPlates: number): ReadonlyArray<Reason> {
    const { goal } = route;
    if (route.closure !== "impossible" || goal === null || route.withheld !== null) {
      return NO_FIT_MISS;
    }
    const { end } = layMoves(start, route.reachable);
    const { heights } = this.runPlan(startPlates, route.reachable, null);
    const owner = route.goalEnd === null ? -1 : (this.endOwners[route.goalEnd] ?? -1);
    const goalPlates = route.goalEnd === null ? startPlates : this.endHeight(route.goalEnd);
    const subjects = [trackPieceSubject(owner, this.blockerPiece(owner)?.label ?? null)];
    const reasons: Reason[] = [];
    const say = (code: TrackReasonCode, count?: number): void => {
      reasons.push(count === undefined ? { code, subjects } : { code, subjects, count });
    };
    const miss = this.missScratch;
    if (this.engine().trackEndFit(STROKE_FRAME, end, heights.endPlates, goal, goalPlates, miss)) {
      if (miss.turn !== 0) say(TRACK_REASON.strokeTurned, Math.abs(miss.turn));
      if (miss.quarter !== 0) say(TRACK_REASON.strokeQuarter, Math.abs(miss.quarter));
      if (miss.rise > 0) say(TRACK_REASON.strokeHigher, miss.rise);
      if (miss.rise < 0) say(TRACK_REASON.strokeLower, -miss.rise);
      if (miss.skewed) say(TRACK_REASON.strokeApart);
      if (miss.along > 0) say(TRACK_REASON.strokeAhead, miss.along);
      if (miss.along < 0) say(TRACK_REASON.strokeBehind, -miss.along);
      if (miss.aside > 0) say(TRACK_REASON.strokeRight, miss.aside);
      if (miss.aside < 0) say(TRACK_REASON.strokeLeft, -miss.aside);
      say(route.reachable.length > 0 ? TRACK_REASON.strokeReach : TRACK_REASON.strokeStart);
      if (owner >= this.layout.count) {
        if (!miss.fitted) {
          say(TRACK_REASON.moduleUnreachable);
        } else {
          if (miss.quarter !== 0) say(TRACK_REASON.moduleTurned, Math.abs(miss.quarter));
          if (miss.rise > 0) say(TRACK_REASON.moduleLower, miss.rise);
          if (miss.rise < 0) say(TRACK_REASON.moduleHigher, -miss.rise);
          if (miss.along > 0) say(TRACK_REASON.moduleBehind, miss.along);
          if (miss.along < 0) say(TRACK_REASON.moduleAhead, -miss.along);
          if (miss.aside > 0) say(TRACK_REASON.moduleLeft, miss.aside);
          if (miss.aside < 0) say(TRACK_REASON.moduleRight, -miss.aside);
        }
      }
    } else {
      say(route.reachable.length > 0 ? TRACK_REASON.strokeReach : TRACK_REASON.strokeStart);
    }
    return reasons;
  }

  private laidRun(start: Pose16, moves: ReadonlyArray<TrackMove>): LaidRun {
    return this.laidRunEnd(start, moves).run;
  }

  private readonly laidRunEnd = (start: Pose16, moves: ReadonlyArray<TrackMove>): LaidRunEnd => {
    const last = this.lastLaid;
    if (last && start === this.laidStart && moves === this.laidMoves) return last;
    const run = layMoves(start, moves);
    const end = zeta16ToStuds(run.end.position);
    const laid: LaidRunEnd = { run, endXStuds: end.x, endZStuds: end.z };
    this.lastLaid = laid;
    this.laidStart = start;
    this.laidMoves = moves;
    return laid;
  };

  dragTarget(): DragTargetView | null {
    return this.drag?.targetView() ?? null;
  }

  ghost(): PreviewGhost | null {
    const preview = this.previewLaid();
    const tables = this.tablesChanged;
    if (this.ghostComputed && preview === this.ghostSource && tables === this.ghostTables) {
      return this.lastGhost;
    }
    this.lastGhost = preview ? this.buildGhost(preview) : null;
    this.ghostComputed = true;
    this.ghostSource = preview;
    this.ghostTables = tables;
    return this.lastGhost;
  }

  aimTables(regions: ReadonlyArray<PlanRegionContext>): boolean {
    if (this.seamRuns.aim(regions)) this.extension.tablesChanged();
    if (regions === this.tableRegions) return false;
    this.tableRegions = regions;
    this.tablesChanged++;
    return true;
  }

  private get tablesActive(): boolean {
    return this.tableRegions.length > 0;
  }

  private batchPiece(
    index: number,
    catalogIndex: number,
    pose: Pose16,
    offset: RunOffset = WORLD_TRACK_FRAME,
  ): void {
    this.planBatch.catalogs[index] = catalogIndex;
    this.planBatch.poses[index] = pose;
    this.planBatch.offsets[index] = offset;
  }

  private onOneTable(catalogIndex: number, pose: Pose16, offset?: RunOffset): boolean {
    if (!this.tablesActive) return true;
    this.batchPiece(0, catalogIndex, pose, offset);
    return (this.planRun(1, this.planBatch, this.tableRegions, PLAN_ASK_ONE_TABLE)[0] ?? 0) === 1;
  }

  overhangingLaid({ lay }: TrackChange): number {
    if (!this.tablesActive || lay.length === 0) return 0;
    for (let i = 0; i < lay.length; i++) {
      const laid = lay[i];
      if (laid) this.batchPiece(i, laid.piece, laid.pose, laid.frame);
    }
    const found = this.planRun(lay.length, this.planBatch, this.tableRegions, PLAN_ASK_FINDINGS);
    let overhangs = 0;
    for (let i = 0; i < lay.length; i++) {
      if ((planVerdict(found[i] ?? 0) & OVERHANGS) !== 0) overhangs++;
    }
    return overhangs;
  }

  get tablesVersion(): number {
    return this.tablesChanged;
  }

  private tableFitAlong(
    { moves: laying }: PreviewRun,
    placed: ReadonlyArray<PlacedPiece>,
    frame: TrackFrame,
  ): TrackRoom {
    const count = laying.length;
    if (this.fitVerdicts.length < count) {
      this.fitVerdicts = new Uint8Array(Math.max(count, this.fitVerdicts.length * 2));
    }
    const verdicts = this.fitVerdicts;
    let batched = 0;
    for (let i = 0; i < count; i++) {
      const move = laying[i];
      const piece = placed[i];
      if (!move || !piece) continue;
      this.batchPiece(batched++, this.movePart(move).catalogIndex, piece.placement, frame);
    }
    if (batched === 0) return NO_ROOM;
    const found = this.roomRun(batched, this.planBatch, this.tableRegions, false);
    batched = 0;
    for (let i = 0; i < count; i++) {
      const move = laying[i];
      const piece = placed[i];
      if (!move || !piece) {
        verdicts[i] = FITS_TABLES;
        continue;
      }
      verdicts[i] = this.tablesActive ? planVerdict(found[batched] ?? 0) : FITS_TABLES;
      batched++;
    }
    this.lastRoom = trackRoomOf(this.engine(), found, batched, this.planSizes, this.lastRoom);
    return this.lastRoom;
  }

  private previewLaid(): LaidPreview | null {
    const source = this.drag
      ? this.dragRun()
      : (this.closer.previewed() ?? this.extension.chosen());
    const seams = this.seamRuns.version;
    if (
      this.previewLaidComputed &&
      source === this.previewLaidSource &&
      seams === this.previewLaidSeams
    ) {
      return this.lastPreviewLaid;
    }
    this.lastPreviewLaid = this.layPreview(this.previewRun());
    this.previewLaidComputed = true;
    this.previewLaidSeams = seams;
    this.previewLaidSource = source;
    return this.lastPreviewLaid;
  }

  private layPreview(run: PreviewRun | null): LaidPreview | null {
    if (!run) return null;
    const moves = run.refused ? [...run.moves, run.refused] : run.moves;
    if (moves.length === 0 && !run.fitGhost) return null;
    return { run, moves, laid: this.laidRun(run.start, moves) };
  }

  private reachablePreview(run: DragRun): PreviewRun {
    const { route } = run;
    if (route.reachable.length === 0 || run.refusal !== null) return run;
    if (this.reachableFrom === run && this.reachableShown) return this.reachableShown;
    const { heights } = this.runPlan(this.dragPlates, route.reachable, null);
    const shown: PreviewRun = {
      start: run.start,
      moves: route.reachable,
      refused: null,
      heights,
      lifts: NO_LIFTS,
    };
    this.reachableFrom = run;
    this.reachableShown = shown;
    return shown;
  }

  private previewRun(): PreviewRun | null {
    if (this.drag) {
      const run = this.dragRun();
      return run ? this.reachablePreview(run) : null;
    }
    const loop = this.closer.previewed();
    if (loop) {
      const { heights } = this.loopHeights(loop);
      if (this.loopOnSeam(loop)) {
        return {
          start: loop.start,
          moves: [],
          refused: loop.moves[0] ?? null,
          heights,
          lifts: NO_LIFTS,
        };
      }
      return { start: loop.start, moves: loop.moves, refused: null, heights, lifts: NO_LIFTS };
    }
    const run = this.extension.chosen();
    if (!run) return null;
    const { choice } = run;
    const { heights } = this.extensionHeights(run);
    if (choice.blocked === null && !this.onSeam(run.from, choice.moves)) {
      return { start: run.start, moves: choice.moves, refused: null, heights, lifts: NO_LIFTS };
    }
    const refused = choice.moves[0] ?? null;
    return { start: run.start, moves: [], refused, heights, lifts: NO_LIFTS };
  }

  private extensionHeights({ from, choice }: ExtensionRun): RunHeightsResult {
    const startPlates = this.endHeight(from);
    if (choice.kind === "piece") {
      const level = new Int8Array(choice.moves.length);
      return { kind: "heights", heights: runHeights(choice.moves, startPlates, level) };
    }
    if (choice.kind === "descent") {
      return { kind: "heights", heights: runHeights(choice.moves, startPlates, choice.rises) };
    }
    const goal = choice.joins === null ? null : this.endHeight(choice.joins);
    return this.runPlan(startPlates, choice.moves, goal);
  }

  private loopHeights(loop: LoopClosure): RunHeightsResult {
    return this.runPlan(this.endHeight(loop.from), loop.moves, this.endHeight(loop.to));
  }

  private buildGhost({ run: route, moves, laid }: LaidPreview): PreviewGhost {
    const { start, lifts } = route;
    const { placed } = laid;
    const fitGhost = route.fitGhost ?? null;
    const count = placed.length + lifts.length + (fitGhost ? 1 : 0);
    const partIndex = new Uint16Array(count);
    const colorIndex = new Uint16Array(count);
    const marks = new Uint8Array(count);
    const matrices = new Float32Array(count * INSTANCE_MATRIX_FLOATS);
    const origin = zeta16ToStuds(start.position);
    const frame = this.shownFrame();
    const originX = origin.x * STUD_LDU;
    const originZ = origin.z * STUD_LDU;
    const room = this.tableFitAlong(route, placed, frame);
    const fit = this.fitVerdicts;
    let overhangs = 0;
    let seams = 0;
    for (let i = 0; i < placed.length; i++) {
      const move = moves[i];
      const piece = placed[i];
      if (!move || !piece) continue;
      const part = this.movePart(move);
      partIndex[i] = part.partIndex;
      const laying = i < route.moves.length;
      const verdict = laying ? (fit[i] ?? FITS_TABLES) : FITS_TABLES;
      const over = (verdict & OVERHANGS) !== 0;
      if (over) overhangs++;
      if ((verdict & CROSSES_SEAM) !== 0) seams++;
      colorIndex[i] = !laying
        ? this.refusedColor
        : over
          ? this.overhangColor
          : this.colorIndexOf(part, this.drawnColor(part));
      marks[i] = !laying ? GHOST_PART_REFUSED : over ? GHOST_PART_WARNED : GHOST_PART_PLAIN;
      const yPlates = route.heights.yPlates[i] ?? GROUND_PLATES;
      const rise = route.heights.rise[i] ?? 0;
      const lifted = { part, placement: piece.placement, yPlates, rise };
      const yLdu = part.yLdu + yPlates * PLATE_LDU;
      const { partFrame } = part.piece;
      const ramp = rampShear(lifted);
      writeMatrix(
        matrices,
        i,
        piece.placement,
        partFrame,
        yLdu,
        originX - frame.xLdu,
        originZ - frame.zLdu,
        ramp,
      );
    }
    const slots = { partIndex, colorIndex, marks, matrices };
    this.writeLiftedMarks(lifts, placed.length, slots, originX, originZ);
    if (fitGhost) {
      const slot = count - 1;
      const part = this.pieceByIndex(fitGhost.fit.catalogIndex);
      const yPlates = fitGhost.yPlates;
      slots.partIndex[slot] = part.partIndex;
      slots.colorIndex[slot] = this.colorIndexOf(part, this.drawnColor(part));
      slots.marks[slot] = GHOST_PART_PLAIN;
      writeMatrix(
        matrices,
        slot,
        fitGhost.fit.placement,
        part.piece.partFrame,
        part.yLdu + yPlates * PLATE_LDU,
        originX - frame.xLdu,
        originZ - frame.zLdu,
        rampShear({ part, placement: fitGhost.fit.placement, yPlates, rise: 0 }),
      );
    }
    const base: ChunkPartInstances = { originX, originZ, count, partIndex, colorIndex, matrices };
    const instances = withStuds(base, this.parts, this.colors);
    this.dragStudMarks = studMarks(instances, this.parts, marks, this.dragStudMarks);
    return {
      instances,
      glyphs: partGlyphs(marks, this.dragStudMarks),
      x: originX,
      z: originZ,
      overhangs,
      seams,
      fitCopy: fitGhost !== null,
      room,
    };
  }

  private writeLiftedMarks(
    lifted: Iterable<number>,
    from: number,
    out: GhostSlots,
    originX: number,
    originZ: number,
  ): void {
    let slot = from;
    for (const laid of lifted) {
      const placed = this.placedAt(laid);
      const { part, placement, yPlates } = placed;
      const { xLdu, zLdu } = this.layout.frame(laid);
      out.partIndex[slot] = part.partIndex;
      out.colorIndex[slot] = this.liftedColor;
      out.marks[slot] = GHOST_PART_LIFTED;
      const yLdu = part.yLdu + yPlates * PLATE_LDU + LIFTED_MARK_LIFT_LDU;
      const { partFrame } = part.piece;
      writeMatrix(
        out.matrices,
        slot,
        placement,
        partFrame,
        yLdu,
        originX - xLdu,
        originZ - zLdu,
        rampShear(placed),
      );
      slot++;
    }
  }

  cancelDrag(): void {
    this.drag = null;
    this.rampInputs.disarm();
    this.active.closures.cancel();
  }

  dragSearching(): boolean {
    return this.drag?.searching ?? false;
  }

  continueDragClosure(deadlineMs: number): boolean {
    const drag = this.drag;
    if (!drag) return false;
    const { closures } = this.active;
    if (!drag.routeOwed) {
      if (!drag.searching) {
        closures.prepare(drag.currentField, deadlineMs);
        return false;
      }
      if (!closures.continueUntil(deadlineMs)) return false;
    }
    drag.reroute();
    return true;
  }

  settleDragSearch(): void {
    const searching = this.drag;
    searching?.keepReadout();
    if (searching?.routeOwed) searching.reroute();
    if (searching?.searching) {
      this.active.closures.finish();
      searching.reroute();
    }
  }

  endDrag(): DragOutcome {
    this.settleDragSearch();
    const smartSkip = this.drag?.route().smartSkip ?? null;
    return { ...this.dragOutcome(), smartSkip };
  }

  private dragOutcome(): Omit<DragOutcome, "smartSkip"> {
    const run = this.dragRun();
    const route = this.drag?.route();
    this.drag = null;
    this.rampInputs.disarm();
    if (!route) return NOTHING_LAID;
    const { closure, withheld } = route;
    if (run?.refusal) return { ...NOTHING_LAID, refusal: run.refusal, blocked: run.blocked };
    if (
      withheld === null &&
      (closure === "impossible" || closure === "blocked" || closure === "limit")
    ) {
      return {
        ...NOTHING_LAID,
        refusal: closure,
        blocked: route.blocked,
        noFit: route.noFit,
        fitMiss: run && run.strokeMiss.length > 0 ? run.strokeMiss : route.fitMiss,
      };
    }
    const blocked = run?.blocked ?? route.blocked;
    const { noFit, fitMiss } = route;
    if (!run || run.moves.length === 0)
      return { ...NOTHING_LAID, blocked, withheld, noFit, fitMiss };
    const { change, end } = this.runChange(
      run.start,
      run.moves,
      run.heights,
      run.replaces,
      route.frame,
    );
    const whole = run.moves.length === route.moves.length;
    const goal = withheld === null && whole ? route.goal : null;
    const mismatched =
      noFit === null && route.smartSkip === null ? this.dragJoinedRails(run) : NO_MISMATCHES;
    return { change, goal, end, mismatched, refusal: null, blocked, withheld, noFit, fitMiss };
  }

  previewSupport(): TrackPreviewSupport | null {
    const support = this.support;
    const run = this.drag ? this.dragRun() : this.extension.chosen();
    if (!support || !run) return null;
    if ("choice" in run && this.onSeam(run.from, run.choice.moves)) return null;
    const at = this.bands.version * 1_000_003 + this.version;
    if (run === this.previewFor && at === this.previewAt) return this.previewSupportView;
    this.previewSupportView = this.judgedPreview(support, this.previewRunChange(run));
    this.previewFor = run;
    this.previewAt = at;
    return this.previewSupportView;
  }

  private previewRunChange(run: PreviewRun | ExtensionRun): TrackChange {
    if ("choice" in run) {
      const { heights } = this.extensionHeights(run);
      return this.runChange(run.start, run.choice.moves, heights).change;
    }
    const { start, moves, heights } = run;
    return this.runChange(start, moves, heights, NO_REPLACEMENTS, this.shownFrame()).change;
  }

  private shownFrame(): TrackFrame {
    return this.drag?.route().frame ?? WORLD_TRACK_FRAME;
  }

  private judgedPreview(support: TrackSupport, change: TrackChange): TrackPreviewSupport | null {
    let unsupported = 0;
    let block: TrackBlock | null = null;
    let piers = 0;
    const heldOnTable: TrackPieceAt[] = [];
    const { lay } = change;
    const engine = this.engine();
    engine.askEach(lay.length, (index) => {
      const at = lay[index];
      if (at === undefined || at.rise !== 0) return;
      if (at.yPlates === GROUND_PLATES) {
        const entry = {
          piece: at.piece,
          pose: at.pose,
          yPlates: 0,
          rise: 0,
          frame: at.frame ?? WORLD_TRACK_FRAME,
        };
        const verdict = this.judgeLevel(
          entry,
          support,
          this.bands.laying(GROUND_PLATES, GROUND_PLATES),
        );
        if (verdict.held) {
          heldOnTable.push(at);
          return;
        }
        unsupported++;
        block ??= verdict.block;
        return;
      }
      const raised = {
        index: at.index,
        catalogIndex: at.piece,
        placement: at.pose,
        yPlates: at.yPlates,
      };
      if (!this.seated(raised)) piers++;
    });
    engine.askEach(lay.length, (index) => {
      const at = lay[index];
      if (at === undefined || at.rise === 0) return;
      if (!this.previewRampRestsOnTable(support, at, heldOnTable)) unsupported++;
    });
    const rampEnds = this.rampEndsAbove(change);
    engine.askEach(rampEnds.length, (index) => {
      const rest = rampEnds[index];
      if (rest !== undefined && !this.rampEndSeated(rest)) piers++;
    });
    return unsupported === 0 && piers === 0 ? null : { unsupported, block, piers };
  }

  private previewRampRestsOnTable(
    support: TrackSupport,
    at: TrackPieceAt,
    heldOnTable: ReadonlyArray<TrackPieceAt>,
  ): boolean {
    const piece = this.pieces[at.piece];
    if (!piece) return false;
    const band = this.bands.laying(GROUND_PLATES, GROUND_PLATES);
    if (band.pending) return true;
    const ends = piece.connectors.length;
    const frame = at.frame ?? WORLD_TRACK_FRAME;
    for (let c = 0; c < ends; c++) {
      const plates = c === RAMP_HIGH_END ? at.yPlates + at.rise : at.yPlates;
      if (plates !== GROUND_PLATES) continue;
      const pose = this.connectorPose(at.piece, at.pose, c);
      if (this.joinsHeldOnTable(support, pose, heldOnTable, frame)) continue;
      const { x, z } = framedLdu(pose, frame);
      const end = { xLdu: x, zLdu: z, heading: pose.heading };
      const rests = support.rests(
        at.piece,
        piece.partFrame,
        at.pose,
        frame,
        end,
        band.seats,
        band.field.support.studlessTops,
        true,
        band.field.flatTops,
      );
      if (!rests) return false;
    }
    return true;
  }

  private joinsHeldOnTable(
    support: TrackSupport,
    end: Pose16,
    heldOnTable: ReadonlyArray<TrackPieceAt>,
    frame: TrackFrame,
  ): boolean {
    for (const level of heldOnTable) {
      const ends = this.pieces[level.piece]?.connectors.length ?? 0;
      for (let c = 0; c < ends; c++) {
        if (posesJoin16(this.connectorPose(level.piece, level.pose, c), end)) return true;
      }
    }
    if (frame.id !== WORLD_TRACK_FRAME.id) return false;
    for (let index = 0; index < this.ends.length; index++) {
      const open = this.ends[index];
      const owner = this.endOwners[index];
      if (!open || owner === undefined || this.endPlates[index] !== GROUND_PLATES) continue;
      if (!this.endJoinable[index] || !posesJoin16(open, end)) continue;
      if (this.combined.rise(owner) !== 0) continue;
      const band = this.bands.laying(GROUND_PLATES, GROUND_PLATES);
      if (this.levelVerdicts.of(this.placements.at(owner), support, band).held) return true;
    }
    return false;
  }

  extensionPlan(): ExtensionPlan | null {
    const run = this.drag ? null : this.extension.chosen();
    if (!run || this.onSeam(run.from, run.choice.moves)) return null;
    const { heights } = this.extensionHeights(run);
    const { change, end } = this.runChange(run.start, run.choice.moves, heights);
    const goal = run.choice.joins === null ? null : (this.ends[run.choice.joins] ?? null);
    const laid = { start: run.start, moves: run.choice.moves, heights };
    return { run, change, goal, end, mismatched: this.joinedRailMismatches(laid) };
  }

  extensionMixedRails(): ReadonlyArray<RailMismatch> {
    const run = this.drag ? null : this.extension.chosen();
    if (!run) return NO_MISMATCHES;
    const known = this.extensionRails;
    if (known && known.run === run && known.graph === this.graph) return known.found;
    const { heights } = this.extensionHeights(run);
    const found = this.joinedRailMismatches({ start: run.start, moves: run.choice.moves, heights });
    this.extensionRails = { run, graph: this.graph, found };
    return found;
  }

  loopPlan(key: string | null): LoopPlan | null {
    const closure = this.drag ? null : this.closer.find(key);
    if (!closure || this.loopOnSeam(closure)) return null;
    const { heights } = this.loopHeights(closure);
    const laid = { start: closure.start, moves: closure.moves, heights };
    return {
      closure,
      change: this.runChange(closure.start, closure.moves, heights).change,
      mismatched: this.joinedRailMismatches(laid),
    };
  }

  loops(): TrackLoopsView {
    const { closer } = this;
    const seams = this.seamRuns.version;
    if (this.loopsView && closer.version === this.loopsViewAt && seams === this.loopsViewSeams) {
      return this.loopsView;
    }
    const version = closer.version;
    const closures = closer.closures().filter((closure) => !this.loopOnSeam(closure));
    const views: LoopClosureView[] = [];
    if (closures.length > 0) {
      this.engine().askEach(closures.length, (index) => {
        const closure = closures[index];
        if (closure !== undefined) views[index] = this.loopView(closure);
      });
    }
    const view: TrackLoopsView = {
      closures: views,
      checked: closer.checked,
      pairs: closer.pairCount,
      waiting: closer.waiting,
      previewed: closer.previewed()?.key ?? null,
    };
    this.loopsView = view;
    this.loopsViewAt = version;
    this.loopsViewSeams = seams;
    return view;
  }

  private loopMixedRails(closure: LoopClosure): string | null {
    let run = this.loopRails.get(closure);
    if (run === undefined) {
      run = {
        start: closure.start,
        moves: closure.moves,
        heights: this.loopHeights(closure).heights,
      };
      this.loopRails.set(closure, run);
    }
    const found = this.joinedRailMismatches(run);
    return found.length === 0 ? null : found.map(mixedRailText).join("; ");
  }

  private loopView(closure: LoopClosure): LoopClosureView {
    const counts = new Map<string, LoopPartCount>();
    for (const move of closure.moves) {
      const { element, title } = this.pieceSet.element(this.movePart(move).catalogIndex);
      const counted = counts.get(element)?.count ?? 0;
      counts.set(element, { part: element.replace(/^[a-z]+:/u, ""), title, count: counted + 1 });
    }
    return {
      key: closure.key,
      from: endView(closure.start, WORLD_TRACK_FRAME, this.endHeight(closure.from)),
      to: endView(closure.goal, WORLD_TRACK_FRAME, this.endHeight(closure.to)),
      gapLdu: closure.gapLdu,
      pieces: closure.moves.length,
      parts: [...counts.values()].toSorted((a, b) => a.part.localeCompare(b.part)),
      mixedRails: this.loopMixedRails(closure),
    };
  }

  onExtension(xLdu: number, zLdu: number): boolean {
    const run = this.drag ? null : this.extension.chosen();
    if (!run) return false;
    const at = zeta16ToStuds(run.start.position);
    const dx = xLdu - at.x * STUD_LDU;
    const dz = zLdu - at.z * STUD_LDU;
    if (planeHypot(dx, dz) <= reachToward(run.start.heading, dx, dz, this.endReachLdu)) {
      return true;
    }
    return layMoves(run.start, run.choice.moves).placed.some((piece, i) => {
      const move = run.choice.moves[i];
      if (!move) return false;
      const box = this.pieceBox(this.movePart(move).catalogIndex, piece.placement);
      return xLdu >= box.minX && xLdu <= box.maxX && zLdu >= box.minZ && zLdu <= box.maxZ;
    });
  }

  private runChange(
    start: Pose16,
    moves: ReadonlyArray<TrackMove>,
    heights: RunHeights,
    replaces: Replacements = NO_REPLACEMENTS,
    frame: TrackFrame = WORLD_TRACK_FRAME,
  ): { readonly change: TrackChange; readonly end: Pose16 } {
    const { placed, end } = layMoves(start, moves);
    const entries: Placed[] = [];
    placed.forEach((piece, i) => {
      const move = moves[i];
      if (!move) return;
      entries.push({
        part: this.movePart(move),
        placement: piece.placement,
        yPlates: heights.yPlates[i] ?? GROUND_PLATES,
        rise: heights.rise[i] ?? 0,
      });
    });
    return { change: this.appended(entries, replaces, frame), end };
  }

  private appended(
    entries: ReadonlyArray<Placed>,
    replaces: Replacements,
    frame: TrackFrame = WORLD_TRACK_FRAME,
  ): TrackChange {
    const lifted = [...new Set(replaces.pieces)].toSorted((a, b) => a - b);
    const lift = lifted.map((p) => this.laidPiece(p));
    const count = this.layout.count;
    return {
      lift,
      lay: entries.map((entry, i) => ({
        index: lifted[i] ?? count + i - lifted.length,
        piece: entry.part.catalogIndex,
        pose: entry.placement,
        yPlates: entry.yPlates,
        rise: entry.rise,
        color: this.drawnColor(entry.part),
        layer: BASE_LAYER_ID,
        group: sharedGroup(lift),
        ...sharedOwner(lift),
        ...(frame.id === WORLD_TRACK_FRAME.id ? {} : { frame }),
      })),
    };
  }

  applyTrack(change: TrackChange, touched: Set<number> = new Set()): ReadonlyArray<number> {
    for (let i = change.lift.length - 1; i >= 0; i--) {
      const at = change.lift[i];
      if (!at) continue;
      const laid = this.placedAt(at.index);
      const same =
        laid.part.catalogIndex === at.piece &&
        laid.yPlates === at.yPlates &&
        laid.rise === at.rise &&
        this.layout.layer(at.index) === at.layer &&
        this.layout.group(at.index) === at.group &&
        this.layout.color(at.index) === at.color &&
        this.owners.owner(at.index) === (at.owner ?? null) &&
        pose16Equals(laid.placement, at.pose);
      if (!same) throw new Error(`laid track piece ${at.index} is not the piece the edit lifts`);
      touched.add(this.chunkOfPlaced(laid));
      this.layout.remove(at.index);
      this.owners.remove(at.index);
      this.placements.lifted(at.index);
    }
    for (const at of change.lay) {
      this.layout.insert(
        at.index,
        at.piece,
        at.pose,
        at.yPlates,
        at.rise,
        this.runFrame(at.frame),
        at.layer,
        at.group,
        at.color,
      );
      this.owners.insert(at.index, at.owner);
      this.placements.laid(at.index, contentOf(this.layout, at.index));
      touched.add(this.chunkOfPlaced(this.placedAt(at.index)));
    }
    if (change.lay.some((at) => at.frame)) this.adoptHeldFrames();
    this.laidChanges++;
    this.indexChunks();
    this.recomputeEnds();
    return [...touched];
  }

  private indexChunks(): void {
    this.chunkMembers.clear();
    this.pieceBoxes = new Float64Array(this.layout.count * PIECE_BOX_FLOATS);
    this.pieceCentres = new Float64Array(this.layout.count * PLAN_POINT_FLOATS);
    this.pieceKeys = new Float64Array(this.layout.count);
    this.indexOutlines();
    for (let p = 0; p < this.layout.count; p++) {
      const placed = this.placedAt(p);
      const box = partBox(placed);
      const centre = partCentre(placed);
      this.pieceCentres[p * PLAN_POINT_FLOATS] = centre.x;
      this.pieceCentres[p * PLAN_POINT_FLOATS + 1] = centre.z;
      const at = p * PIECE_BOX_FLOATS;
      this.pieceBoxes[at] = box.minX;
      this.pieceBoxes[at + 1] = box.minY;
      this.pieceBoxes[at + 2] = box.minZ;
      this.pieceBoxes[at + 3] = box.maxX;
      this.pieceBoxes[at + 4] = box.maxY;
      this.pieceBoxes[at + 5] = box.maxZ;
      const key = this.chunkOfPlaced(placed);
      this.pieceKeys[p] = key;
      const members = this.chunkMembers.get(key);
      if (members) members.push(p);
      else this.chunkMembers.set(key, [p]);
    }
  }

  private indexOutlines(): void {
    const count = this.layout.count;
    let floats = 0;
    for (let p = 0; p < count; p++) floats += this.placedAt(p).part.outline.length;
    const all = new Float64Array(floats);
    const outlines: Float64Array[] = [];
    this.pieceOutlineBoxes = new Float64Array(count * OUTLINE_BOX_FLOATS);
    let start = 0;
    for (let p = 0; p < count; p++) {
      const placed = this.placedAt(p);
      const end = start + placed.part.outline.length;
      const outline = placedOutlineInto(
        placed.part.outline,
        placed.placement,
        all.subarray(start, end),
      );
      outlineBox(outline, this.pieceOutlineBoxes, p * OUTLINE_BOX_FLOATS);
      outlines.push(outline);
      start = end;
    }
    this.pieceOutlines = outlines;
  }

  private chunkOfPlaced(placed: Placed): number {
    const centre = partCentre(placed);
    return trackChunkKey(chunkOf(centre.x), chunkOf(centre.z));
  }

  arrangementOfPiece(catalogIndex: number): TrackArrangement {
    const cached = this.pieceArrangements.get(catalogIndex);
    if (cached) return cached;
    const made = pieceArrangement(catalogIndex, this.pieceByIndex(catalogIndex).def.connectors);
    this.pieceArrangements.set(catalogIndex, made);
    return made;
  }

  blueprints(system: string): ReadonlyArray<TrackBlueprint> {
    return TRACK_BLUEPRINTS.filter((blueprint) => this.offers(system, blueprint));
  }

  private offers(system: string, blueprint: TrackBlueprint): boolean {
    switch (blueprint) {
      case "oval":
        return true;
      case "double-oval":
      case "yard-ladder": {
        const kit = this.systemKits.get(system);
        return (
          kit !== undefined && this.blueprintIn(kit, blueprint, SMALLEST_BLUEPRINT, 0) !== null
        );
      }
      case "passing-siding":
      case "crossover":
      case "reversing-loop":
        return this.turnouts(system, 0) !== null;
      default: {
        const unhandled: never = blueprint;
        throw new Error(`unhandled blueprint ${String(unhandled)}`);
      }
    }
  }

  modelInsertions(track: ModelTrackEnds, xLdu: number, zLdu: number): ReadonlyArray<PieceSnap> {
    const arrangement = this.modelArrangement(track);
    if (arrangement === null) return [];
    const held = this.modelHeightsOf(track);
    this.heldModel = held;
    try {
      const near = this.insertionsNear(arrangement, xLdu, zLdu);
      const byLineHeight = Map.groupBy(near, ({ insertion }) => matchedPlates(held, insertion));
      return [...byLineHeight]
        .toSorted(([a], [b]) => b - a)
        .flatMap(([, level]) => this.insertionAt(arrangement, level, 0, xLdu, zLdu, null) ?? []);
    } finally {
      this.heldModel = undefined;
    }
  }

  private modelArrangement(track: ModelTrackEnds): TrackArrangement | null {
    const known = this.modelArrangements.get(track);
    if (known !== undefined) return known;
    const carried = [...track.pieces, ...track.runs.flatMap((run) => run.pieces)];
    const whole =
      carried.length > 0 &&
      track.openEnds.length > 0 &&
      track.unidentified.length === 0 &&
      carried.every((piece) => this.byCatalogIndex.has(piece.catalogIndex));
    const made = whole
      ? {
          pieces: carried.map((piece) => ({
            piece: piece.catalogIndex,
            placement: piece.placement,
          })),
          ends: track.openEnds.map((end) => end.pose),
        }
      : null;
    this.modelArrangements.set(track, made);
    return made;
  }

  blueprint(
    blueprint: TrackBlueprint,
    size: number,
    hand: number,
    system = this.active.system,
  ): TrackArrangement | null {
    const kit = this.systemKits.get(system);
    return kit ? this.blueprintIn(kit, blueprint, size, hand) : null;
  }

  arrangementSketch(arrangement: TrackArrangement): string | null {
    const known = this.sketches.get(arrangement);
    if (known !== undefined) return known;
    const sketch = planSketch(
      arrangement.pieces.map(({ piece, placement }) =>
        placedOutline(this.pieceByIndex(piece).outline, placement),
      ),
    );
    this.sketches.set(arrangement, sketch);
    return sketch;
  }

  private blueprintIn(
    systemKit: SystemKit,
    blueprint: TrackBlueprint,
    size: number,
    hand: number,
  ): TrackArrangement | null {
    const key = `${systemKit.system}:${blueprint}:${size}:${hand}`;
    const cached = this.blueprintArrangements.get(key);
    if (cached !== undefined) return cached;
    const placed = this.blueprintPieces(systemKit, blueprint, size, hand);
    const made =
      placed.length === 0
        ? null
        : arranged(placed, (def) => this.placeablePiece(def.id).catalogIndex);
    const clear = made && !this.crossesItself(made) ? made : null;
    this.blueprintArrangements.set(key, clear);
    return clear;
  }

  private blueprintPieces(
    { system, kit }: SystemKit,
    blueprint: TrackBlueprint,
    size: number,
    hand: number,
  ): ReadonlyArray<PlacedPiece> {
    const pair = this.turnouts(system, hand);
    switch (blueprint) {
      case "oval":
        return ovalBlueprint(kit, size);
      case "double-oval":
        return pair ? doubleOvalBlueprint(kit, pair[0], pair[1], size) : [];
      case "passing-siding":
        return pair ? passingSidingBlueprint(kit, pair[0], pair[1], size, CLOSURE_BUDGET) : [];
      case "crossover":
        return pair ? crossoverBlueprint(kit, pair[0]) : [];
      case "reversing-loop":
        return pair ? reversingLoopBlueprint(kit, pair[0], CLOSURE_BUDGET) : [];
      case "yard-ladder":
        return pair ? this.yardLadder(kit, pair[0], MIN_LADDER_SIDINGS + size) : [];
      default: {
        const unhandled: never = blueprint;
        throw new Error(`unhandled blueprint ${String(unhandled)}`);
      }
    }
  }

  straightStudsOf(system: string): number {
    return Number(this.systemKits.get(system)?.kit.straightStuds ?? 0n);
  }

  private outerSnap: PieceSnap | null = null;
  private outerSnapOf: TrackArrangement | null = null;
  private outerSnapFree: PieceSnap | null = null;

  outerLoopSnap(arrangement: TrackArrangement, connector: number): PieceSnap {
    const free = this.snapArrangement(arrangement, connector, null, 0, 0, 0, null);
    if (
      this.outerSnap !== null &&
      this.outerSnapOf === arrangement &&
      this.outerSnapFree === free
    ) {
      return this.outerSnap;
    }
    this.outerSnapOf = arrangement;
    this.outerSnapFree = free;
    this.outerSnap = { ...free, placement: POSE16_IDENTITY };
    return this.outerSnap;
  }

  private outerLoops: {
    readonly system: string;
    readonly hand: number;
    readonly changes: number;
    readonly plates: number;
    readonly combined: TrackLayout;
    readonly candidates: ReadonlyArray<OuterLoopHeld | null>;
    chosen: number;
  } | null = null;

  outerLoop(
    system: string,
    hand: number,
    latticeX: number,
    latticeZ: number,
  ): OuterLoopHeld | null {
    let loops = this.outerLoops;
    if (
      loops === null ||
      loops.changes !== this.changes ||
      loops.plates !== this.heightPlates ||
      loops.combined !== this.combined ||
      loops.hand !== hand ||
      loops.system !== system
    ) {
      loops = {
        system,
        hand,
        changes: this.changes,
        plates: this.heightPlates,
        combined: this.combined,
        candidates: this.outerLoopCandidates(system, hand),
        chosen: OUTER_LOOP_NONE,
      };
      this.outerLoops = loops;
      this.outerChosen = null;
    }
    if (loops.candidates.length === 0) return null;
    const chosen = this.engine().trackOuterLoopAt(latticeX, latticeZ);
    if (chosen === loops.chosen) return this.outerChosen;
    loops.chosen = chosen;
    this.outerChosen =
      chosen === OUTER_LOOP_NONE
        ? null
        : chosen < OUTER_LOOP_NONE
          ? refusedOuter(chosen)
          : (loops.candidates[chosen - 1] ?? null);
    return this.outerChosen;
  }

  private outerChosen: OuterLoopHeld | null = null;

  private outerLoopCandidates(system: string, hand: number): ReadonlyArray<OuterLoopHeld | null> {
    const systemKit = this.systemKits.get(system);
    const pair = this.turnouts(system, hand);
    if (!systemKit || !pair) return NO_OUTER_LOOPS;
    const { kit } = systemKit;
    const moves = [kit.straight, kit.left, kit.right];
    const defs = [...new Set([pair[0].piece, pair[1].piece, ...moves.map((move) => move.piece)])];
    const ends = defs.map((def) => def.connectors);
    const laid: Array<Parameters<TrackEngine["trackOuterLoop"]>[0]["laid"][number]> = [];
    const layout = this.combined;
    for (let p = 0; p < layout.count; p++) {
      const catalogIndex = layout.piece(p);
      const piece = this.pieces[catalogIndex];
      if (!piece || !systemKit.members.has(piece.system)) continue;
      const frame = layout.frame(p);
      const connectors =
        this.byCatalogIndex.get(catalogIndex)?.def.connectors ??
        this.pieceSpecs[catalogIndex]?.connectors ??
        NO_POSES;
      let index = ends.indexOf(connectors);
      if (index < 0) index = ends.push(connectors) - 1;
      laid.push({
        piece: index,
        placement: layout.pose(p),
        plates: layout.yPlates(p),
        frameX: frame.xLdu,
        frameZ: frame.zLdu,
      });
    }
    if (laid.length === 0) return NO_OUTER_LOOPS;
    const found = this.engine().trackOuterLoop({
      pieces: ends,
      turnout: { ...pair[0], piece: defs.indexOf(pair[0].piece) },
      mirror: { ...pair[1], piece: defs.indexOf(pair[1].piece) },
      moves: moves.map(({ piece, from, to }) => ({ piece: defs.indexOf(piece), from, to })),
      laid,
      plates: this.heightPlates,
    });
    return found.map((candidate) => {
      if (!candidate || candidate.pieces.some(({ piece }) => piece >= defs.length)) {
        return refusedOuter(OUTER_LOOP_WONT_CLOSE);
      }
      const placed = candidate.pieces.flatMap(({ piece, placement }) => {
        const def = defs[piece];
        return def
          ? [{ piece: def, placement: pose16(zeta16(placement.position), placement.heading) }]
          : [];
      });
      return {
        arrangement: arranged(placed, (def) => this.placeablePiece(def.id).catalogIndex),
        apart: candidate.apart,
        refusal: null,
      };
    });
  }

  private yardLadder(
    kit: DrawingKit,
    turnout: Turnout,
    sidings: number,
  ): ReadonlyArray<PlacedPiece> {
    const moves = [kit.straight, kit.left, kit.right];
    const defs = [...new Set([turnout.piece, ...moves.map((move) => move.piece)])];
    const laid = this.kernel.trackLadder({
      pieces: defs.map((def) => def.connectors),
      turnout: { ...turnout, piece: defs.indexOf(turnout.piece) },
      moves: moves.map(({ piece, from, to }) => ({ piece: defs.indexOf(piece), from, to })),
      sidings,
    });
    return laid.flatMap(({ piece, placement }) => {
      const def = defs[piece];
      return def
        ? [{ piece: def, placement: pose16(zeta16(placement.position), placement.heading) }]
        : [];
    });
  }

  private turnouts(system: string, hand: number): readonly [Turnout, Turnout] | null {
    const members = this.systemKits.get(system)?.members ?? new Set([system]);
    for (const index of this.pieceSet.palette()) {
      const own = this.pieceByIndex(index);
      const mirror = this.pieceSet.mirrored(index);
      if (!members.has(own.piece.system) || mirror === null) continue;
      const other = this.pieceByIndex(mirror);
      const turnout = turnoutOf(own.def, own.piece.routes);
      const mirrored = turnoutOf(other.def, other.piece.routes);
      if (!turnout || !mirrored) continue;
      return hand % 2 === 0 ? [turnout, mirrored] : [mirrored, turnout];
    }
    return null;
  }

  private crossesItself({ pieces }: TrackArrangement): boolean {
    const placed = pieces.map(({ piece, placement }) => {
      const { outline, def } = this.pieceByIndex(piece);
      return {
        outline: placedOutline(outline, placement),
        ends: def.connectors.map((end) => composePose16(placement, end)),
      };
    });
    return placed.some((a, i) =>
      placed.some(
        (b, j) =>
          j > i &&
          !a.ends.some((end) => b.ends.some((other) => posesJoin16(end, other))) &&
          outlinesOverlap(a.outline, 0, 0, b.outline, 0, 0),
      ),
    );
  }

  snapArrangement(
    arrangement: TrackArrangement,
    connector: number,
    joint: SnapJoint | null,
    latticeX: number,
    latticeZ: number,
    heading: number,
    preferredEnds: InsertionEnds | null = null,
  ): PieceSnap {
    const last = this.lastSnap;
    if (
      last !== null &&
      arrangement === this.snapArrangementOf &&
      connector === this.snapConnector &&
      this.changes === this.snapVersion &&
      this.bandsVersion === this.snapBands &&
      this.heightPlates === this.snapPlates &&
      joint === this.snapJoint &&
      (joint?.atCursor === true ||
        (latticeX === this.snapLatticeX &&
          latticeZ === this.snapLatticeZ &&
          heading === this.snapHeading &&
          sameEnds(preferredEnds, this.snapPreferred)))
    ) {
      return last;
    }
    const snap = this.buildSnap(
      arrangement,
      connector,
      joint,
      latticeX,
      latticeZ,
      heading,
      preferredEnds,
    );
    this.lastSnap = snap;
    this.snapArrangementOf = arrangement;
    this.snapConnector = connector;
    this.snapVersion = this.changes;
    this.snapBands = this.bandsVersion;
    this.snapPlates = this.heightPlates;
    this.snapJoint = joint;
    this.snapLatticeX = latticeX;
    this.snapLatticeZ = latticeZ;
    this.snapHeading = heading;
    this.snapPreferred = preferredEnds;
    return snap;
  }

  endMayJoin(end: number): boolean {
    return this.endJoinable[end] === true;
  }

  endStands(end: Pose16): boolean {
    for (let p = 0; p < this.layout.count; p++) {
      const piece = this.placedEnds[p];
      if (piece?.placement.frame.id !== WORLD_TRACK_FRAME.id) continue;
      if (piece.ends.some(({ pose }) => pose16Equals(pose, end))) return true;
    }
    return false;
  }

  forEachPlacedEnds(visit: (placement: number, ends: ReadonlyArray<SnapEnd>) => void): void {
    for (let p = 0; p < this.placedEnds.length; p++) {
      const piece = this.placedEnds[p];
      if (piece && piece.placement.frame.id === WORLD_TRACK_FRAME.id) visit(p, piece.ends);
    }
  }

  openEndAt(placement: number, connector: number): number | null {
    const start = this.endSlotStart[placement];
    const next = this.endSlotStart[placement + 1];
    if (start === undefined || next === undefined || connector < 0 || start + connector >= next) {
      return null;
    }
    const open = this.openEndOfSlot[start + connector] ?? NO_END;
    return open === NO_END ? null : open;
  }

  get endCount(): number {
    return this.ends.length;
  }

  bodyOf({ pieces }: TrackArrangement): HeldBody {
    const outlines = pieces.map(({ piece, placement }) =>
      placedOutline(this.pieceByIndex(piece).outline, placement),
    );
    return {
      points: Float64Array.from(outlines.flatMap((outline) => [...outline])),
      lengths: Uint32Array.from(outlines, (outline) => outline.length),
    };
  }

  private buildSnap(
    arrangement: TrackArrangement,
    connector: number,
    joint: SnapJoint | null,
    latticeX: number,
    latticeZ: number,
    heading: number,
    preferredEnds: InsertionEnds | null,
  ): PieceSnap {
    const connectors = arrangement.ends;
    const held = normalizeConnector(connector, Math.max(connectors.length, 1));
    const local = connectors[held];
    const insertion = joint?.atCursor
      ? null
      : this.insertionAt(
          arrangement,
          this.insertionsNear(arrangement, latticeX, latticeZ),
          connector,
          latticeX,
          latticeZ,
          preferredEnds,
        );
    if (insertion) return insertion;
    const shortfall = joint?.atCursor
      ? null
      : this.shortfallNear(arrangement, latticeX, latticeZ, null);
    const free = latticePose(latticeX, latticeZ, heading);
    const placement = joint
      ? joint.placement
      : local
        ? freePlacement({ id: "held", connectors }, held, free)
        : centredPlacement(arrangement, free);
    const yPlates = joint ? joint.yPlates : this.heightPlates;
    const studs = this.endStuds();
    let joins = 0;
    const misses: number[] = [];
    for (let c = 0; c < connectors.length; c++) {
      const own = connectors[c];
      if (!own) continue;
      const pose = composePose16(placement, own);
      const at = zeta16ToStuds(pose.position);
      for (let slot = 0; slot + 1 < studs.length; slot += 2) {
        const index = slot >> 1;
        const endX = studs[slot] ?? 0;
        const endZ = studs[slot + 1] ?? 0;
        const open = this.ends[index];
        if (
          open &&
          this.endPlates[index] === yPlates &&
          this.endJoinable[index] === true &&
          sameStuds(endX, endZ, at.x, at.z) &&
          posesJoin16(open, pose)
        ) {
          joins++;
          continue;
        }
        const gapLdu = planeHypot(endX - at.x, endZ - at.z) * STUD_LDU;
        if (gapLdu <= NEAR_MISS_RADIUS_LDU) misses.push(index);
      }
    }
    return {
      placement,
      yPlates,
      end: joint ? joint.end : null,
      joinedAt: joint ? (this.ends[joint.end] ?? null) : null,
      connector: joint ? joint.connector : held,
      joins,
      misses: this.stableMisses(misses),
      replaces: NO_PLACEMENTS,
      ends: null,
      offJointStuds: null,
      lineUnmet: false,
      newOpenEnds: Math.max(connectors.length - joins, 0),
      shortfall,
      hangs: this.hangingPieces(arrangement, placement, yPlates),
    };
  }

  private insertionAt(
    arrangement: TrackArrangement,
    near: ReadonlyArray<ScoredInsertion>,
    choice: number,
    xLdu: number,
    zLdu: number,
    preferredEnds: InsertionEnds | null,
  ): PieceSnap | null {
    const ranked = near
      .map(({ insertion, blocked, hangs, centreX, centreZ }) => ({
        insertion,
        blocked,
        hangs,
        unwanted: preferredEnds !== null && !sameEnds(insertion.ends, preferredEnds),
        distance: planeHypot(centreX - xLdu, centreZ - zLdu),
      }))
      .toSorted(
        (a, b) =>
          Number(a.blocked) - Number(b.blocked) ||
          Number(a.unwanted) - Number(b.unwanted) ||
          Number(b.insertion.otherRuns > 0) - Number(a.insertion.otherRuns > 0) ||
          b.insertion.joins - a.insertion.joins ||
          Number(a.hangs > 0) - Number(b.hangs > 0) ||
          a.distance - b.distance,
      );
    if (ranked.length === 0) return null;
    const pick = ranked[normalizeConnector(choice, ranked.length)];
    const chosen = pick?.insertion;
    if (!chosen) return null;
    const { placement, yPlates, joins, replaces, ends } = chosen;
    const connector = normalizeConnector(choice, arrangement.ends.length || 1);
    const newOpenEnds = this.newOpenEndsOf(arrangement, chosen);
    const offJointStuds = ranked.reduce<number | null>((nearest, { insertion }) => {
      const off = insertion.offJointStuds;
      return off !== null && (nearest === null || off < nearest) ? off : nearest;
    }, null);
    return {
      placement,
      yPlates,
      end: null,
      joinedAt: chosen.line,
      connector,
      joins,
      misses: NO_MISSES,
      replaces,
      ends,
      offJointStuds,
      lineUnmet:
        !pick.blocked &&
        chosen.otherRuns === 0 &&
        offJointStuds === null &&
        newOpenEnds === arrangement.ends.length - ENDS_PER_RUN &&
        this.crossesLines(arrangement),
      newOpenEnds,
      shortfall:
        pick.blocked && offJointStuds === null
          ? this.shortfallNear(arrangement, xLdu, zLdu, chosen)
          : null,
      hangs: pick.hangs,
    };
  }

  private shortfallNear(
    arrangement: TrackArrangement,
    xLdu: number,
    zLdu: number,
    chosen: TrackInsertion | null,
  ): HeldShortfall | null {
    if (arrangement.ends.length < ENDS_PER_RUN) return null;
    const span = this.spanOf(arrangement);
    if (span === null) return null;
    const under =
      this.laidPieceAt(xLdu, zLdu, this.heightPlates) ?? this.nearestLaid(arrangement, xLdu, zLdu);
    if (under === null) return null;
    const ends = (this.graph.endStart[under + 1] ?? 0) - (this.graph.endStart[under] ?? 0);
    if (ends !== ENDS_PER_RUN) return null;
    const straight = straightThrough(
      this.engine() as unknown as Parameters<typeof straightThrough>[0],
      this.graph,
      this.combined,
      this.layout.count,
      under,
      this.endFitOf,
    );
    if (straight === null) return CURVED_SHORTFALL;
    if (straight.kind === "ramp") return RAMP_SHORTFALL;
    const straightStuds = Math.round(straight.studs);
    if (straightStuds < Math.round(span.firstLine)) return { kind: "short", straightStuds };
    if (this.crossesLines(arrangement) && (chosen === null || chosen.otherRuns === 0)) {
      return BESIDE_SHORTFALL;
    }
    return null;
  }

  private hangingPieces(arrangement: TrackArrangement, placement: Pose16, yPlates: number): number {
    const { support } = this;
    if (!support) return 0;
    const band = this.bands.laying(yPlates, yPlates);
    if (band.pending) return 0;
    let floats = 0;
    for (const { piece, placement: local } of arrangement.pieces) {
      const { catalogIndex, piece: def } = this.pieceByIndex(piece);
      const pose = composePose16(placement, local);
      floats = support.writeAntiStuds(catalogIndex, def.partFrame, pose, floats);
    }
    support.askAntiStuds(floats, band.field.support.studlessTops);
    let resting = 0;
    let hanging = 0;
    let from = 0;
    for (const { piece } of arrangement.pieces) {
      const to = from + support.undersideOrigins(this.pieceByIndex(piece).catalogIndex).length;
      const bare = support.bareAntiStuds(from, to, band.seats);
      if (bare > 0) hanging++;
      if (bare < (to - from) / 2) resting++;
      from = to;
    }
    return resting > 0 ? hanging : 0;
  }

  private crossesLines(arrangement: TrackArrangement): boolean {
    const lines = this.spanOf(arrangement)?.lines ?? 0;
    return lines > 1 && arrangement.ends.length === ENDS_PER_RUN * lines;
  }

  private spanOf(arrangement: TrackArrangement): ArrangementSpan | null {
    if (this.spannedArrangement !== arrangement) {
      this.spannedArrangement = arrangement;
      this.arrangedSpan = arrangementSpan(arrangement);
    }
    return this.arrangedSpan;
  }

  private nearestLaid(arrangement: TrackArrangement, xLdu: number, zLdu: number): number | null {
    const count = this.laidPiecesNear(
      xLdu,
      zLdu,
      this.reachOf(arrangement),
      this.nearPieces,
      this.nearPieceDistances,
    );
    return count > 0 ? (this.nearPieces[0] ?? null) : null;
  }

  private newOpenEndsOf(arrangement: TrackArrangement, insertion: TrackInsertion): number {
    if (insertion === this.newOpenEndsFor) return this.newOpenEndsCount;
    const { placement, yPlates, replaces, otherRuns } = insertion;
    let mated = 0;
    for (const local of arrangement.ends) {
      const end = composePose16(placement, local);
      for (const index of this.openEndsAt(endKeyOf(end, yPlates))) {
        const open = this.ends[index];
        if (!open || !this.aloneAtPoint(index, replaces)) continue;
        if (!posesJoin16(open, end)) continue;
        mated++;
        break;
      }
    }
    const matched = ENDS_PER_RUN * (1 + otherRuns);
    this.newOpenEndsFor = insertion;
    this.newOpenEndsCount = Math.max(arrangement.ends.length - matched - mated, 0);
    return this.newOpenEndsCount;
  }

  replacedKinds(replaces: ReadonlySet<number>): ReadonlyArray<PieceCount> {
    const known = this.replacedKindsOf.get(replaces);
    if (known) return known;
    const kinds = kindCounts([...replaces].map((laid) => this.placedAt(laid).part.piece.kind));
    this.replacedKindsOf.set(replaces, kinds);
    return kinds;
  }

  cutInsOnto(
    through: number,
    arrangements: ReadonlyArray<TrackArrangement>,
    modelEnds?: Int32Array,
  ): ReadonlyArray<ReadonlyArray<TrackInsertion>> {
    return trackInsertions(
      this.engine() as unknown as Parameters<typeof trackInsertions>[0],
      this.graph,
      this.combined,
      this.layout.count,
      through,
      arrangements,
      this.endFitOf,
      modelEnds,
    );
  }

  private cutIns(
    through: number,
    arrangement: TrackArrangement,
    modelEnds?: Int32Array,
  ): ReadonlyArray<TrackInsertion> {
    return this.cutInsOnto(through, [arrangement], modelEnds)[0] ?? NO_CUT_INS;
  }

  private insertionsNear(
    arrangement: TrackArrangement,
    xLdu: number,
    zLdu: number,
  ): ReadonlyArray<ScoredInsertion> {
    const under = this.laidPieceAt(xLdu, zLdu, this.heightPlates);
    if (under !== null) return this.insertionsOnto(arrangement, under, xLdu, zLdu);
    const count = this.laidPiecesNear(
      xLdu,
      zLdu,
      this.reachOf(arrangement),
      this.nearPieces,
      this.nearPieceDistances,
    );
    for (let k = 0; k < count; k++) {
      const through = this.nearPieces[k] ?? 0;
      const between = this.insertionsThrough(arrangement, through).filter(
        (scored) => meetsAnotherTrack(scored.insertion) || bypassFaces(scored, xLdu, zLdu),
      );
      if (between.length > 0) return between;
    }
    return NO_INSERTIONS;
  }

  private insertionsOnto(
    arrangement: TrackArrangement,
    under: number,
    xLdu: number,
    zLdu: number,
  ): ReadonlyArray<ScoredInsertion> {
    const through = this.insertionsThrough(arrangement, under);
    if (arrangement.ends.length < 2 * ENDS_PER_RUN || through.some(joinsAnotherRun)) {
      return through;
    }
    const count = this.laidPiecesNear(
      xLdu,
      zLdu,
      this.reachOf(arrangement),
      this.reachPieces,
      this.reachPieceDistances,
    );
    for (let k = 0; k < count; k++) {
      const near = this.reachPieces[k] ?? under;
      if (near === under) continue;
      const both = this.bothRunsThrough(arrangement, near);
      if (both.length > 0) return both;
    }
    return through;
  }

  private bothRunsThrough(
    arrangement: TrackArrangement,
    through: number,
  ): ReadonlyArray<ScoredInsertion> {
    const scored = this.insertionsThrough(arrangement, through);
    const known = this.bothRunsScored.get(scored);
    if (known) return known;
    const both = scored.some(joinsAnotherRun) ? scored.filter(joinsAnotherRun) : NO_INSERTIONS;
    this.bothRunsScored.set(scored, both);
    return both;
  }

  private insertionsThrough(
    arrangement: TrackArrangement,
    through: number,
  ): ReadonlyArray<ScoredInsertion> {
    if (
      arrangement !== this.scoredArrangement ||
      this.changes !== this.scoredVersion ||
      this.bandsVersion !== this.scoredBands
    ) {
      this.scoredThrough.clear();
      this.scoredArrangement = arrangement;
      this.scoredVersion = this.changes;
      this.scoredBands = this.bandsVersion;
    }
    const known = this.scoredThrough.get(through);
    if (known) return known;
    const held = this.heldModel;
    const scored = this.cutIns(through, arrangement, held?.ends).map(
      (insertion): ScoredInsertion => {
        const { placement, yPlates, replaces } = insertion;
        const centre = this.arrangementCentre(arrangement, placement);
        const at = poseLdu(insertion.line);
        const along = zeta16Direction(insertion.line.heading);
        return {
          insertion,
          blocked:
            this.arrangementBlock(
              arrangement,
              placement,
              yPlates - matchedPlates(held, insertion),
              replaces,
              held?.piecePlates,
            ) !== null,
          hangs: this.hangingPieces(arrangement, placement, yPlates),
          centreX: centre.x,
          centreZ: centre.z,
          lineX: at.x,
          lineZ: at.z,
          acrossX: insertion.bypass * -along.z,
          acrossZ: insertion.bypass * along.x,
          bypass: insertion.bypass !== 0,
        };
      },
    );
    this.scoredThrough.set(through, scored);
    return scored;
  }

  private reachOf(arrangement: TrackArrangement): number {
    const known = this.arrangementReaches.get(arrangement);
    if (known !== undefined) return known;
    const ends = arrangement.ends.map((end) => zeta16ToStuds(end.position));
    let reach = 0;
    for (const a of ends) {
      for (const b of ends) reach = Math.max(reach, planeHypot(b.x - a.x, b.z - a.z));
    }
    const ldu = (reach * STUD_LDU) / 2;
    this.arrangementReaches.set(arrangement, ldu);
    return ldu;
  }

  private laidPiecesNear(
    xLdu: number,
    zLdu: number,
    reachLdu: number,
    into: Int32Array,
    distances: Float64Array,
  ): number {
    const yPlates = this.heightPlates;
    const boxes = this.pieceBoxes;
    const most = into.length;
    let count = 0;
    for (let p = 0; p < this.layout.count; p++) {
      if (this.layout.yPlates(p) !== yPlates) continue;
      const at = p * PIECE_BOX_FLOATS;
      const dx = Math.max((boxes[at] ?? 0) - xLdu, 0, xLdu - (boxes[at + 3] ?? 0));
      const dz = Math.max((boxes[at + 2] ?? 0) - zLdu, 0, zLdu - (boxes[at + 5] ?? 0));
      const distance = planeHypot(dx, dz);
      if (distance > reachLdu) continue;
      if (count === most && distance >= (distances[most - 1] ?? 0)) continue;
      let slot = count < most ? count++ : most - 1;
      while (slot > 0 && (distances[slot - 1] ?? 0) > distance) {
        distances[slot] = distances[slot - 1] ?? 0;
        into[slot] = into[slot - 1] ?? 0;
        slot--;
      }
      distances[slot] = distance;
      into[slot] = p;
    }
    return count;
  }

  private arrangementCentre(
    { pieces }: TrackArrangement,
    frame: Pose16,
  ): { readonly x: number; readonly z: number } {
    let x = 0;
    let z = 0;
    for (const { piece, placement } of pieces) {
      const part = this.pieceByIndex(piece);
      const centre = partCentre({
        part,
        placement: composePose16(frame, placement),
        yPlates: 0,
        rise: 0,
      });
      x += centre.x / pieces.length;
      z += centre.z / pieces.length;
    }
    return { x, z };
  }

  laidPieceUnder(xLdu: number, zLdu: number): number | null {
    return this.laidPieceAt(xLdu, zLdu, this.heightPlates);
  }

  private laidPieceAt(xLdu: number, zLdu: number, yPlates: number): number | null {
    const boxes = this.pieceBoxes;
    const centres = this.pieceCentres;
    let best: number | null = null;
    let bestSquared = Number.POSITIVE_INFINITY;
    for (let p = 0; p < this.layout.count; p++) {
      if (this.layout.yPlates(p) !== yPlates) continue;
      const at = p * PIECE_BOX_FLOATS;
      if (xLdu < (boxes[at] ?? 0) || xLdu > (boxes[at + 3] ?? 0)) continue;
      if (zLdu < (boxes[at + 2] ?? 0) || zLdu > (boxes[at + 5] ?? 0)) continue;
      if (!outlineContains(this.smartOutline(p), xLdu, zLdu)) continue;
      const dx = (centres[p * PLAN_POINT_FLOATS] ?? 0) - xLdu;
      const dz = (centres[p * PLAN_POINT_FLOATS + 1] ?? 0) - zLdu;
      const squared = dx * dx + dz * dz;
      if (squared < bestSquared) {
        best = p;
        bestSquared = squared;
      }
    }
    return best;
  }

  private stableMisses(misses: number[]): ReadonlyArray<number> {
    if (misses.length === 0) return NO_MISSES;
    const last = this.lastSnap?.misses;
    if (!last || last.length !== misses.length) return misses;
    for (let i = 0; i < misses.length; i++) if (last[i] !== misses[i]) return misses;
    return last;
  }

  private replacedOutline(lifted: ReadonlySet<number>, yPlates: number): EnvelopeShape | null {
    if (lifted.size === 0) return null;
    const segments: number[] = [];
    for (const laid of lifted) {
      const { part, placement } = this.placedAt(laid);
      const outline = placedOutline(part.outline, placement);
      const count = outline.length / 2;
      for (let k = 0; k < count; k++) {
        const next = (k + 1) % count;
        segments.push(
          outline[2 * k] ?? 0,
          outline[2 * k + 1] ?? 0,
          outline[2 * next] ?? 0,
          outline[2 * next + 1] ?? 0,
        );
      }
    }
    return {
      y: yPlates * PLATE_LDU + REPLACED_OUTLINE_LIFT_LDU,
      segments: Float64Array.from(segments),
    };
  }

  arrangementGhost(
    arrangement: TrackArrangement,
    placement: Pose16,
    yPlates: number,
    refused: boolean,
    lifted: ReadonlySet<number> = NO_PLACEMENTS,
  ): PreviewGhost {
    const last = this.lastPieceGhost;
    const tables = this.tablesChanged;
    const brush = this.activeBrush;
    if (
      last &&
      arrangement === this.pieceGhostArrangement &&
      placement === this.pieceGhostPlacement &&
      yPlates === this.pieceGhostPlates &&
      refused === this.pieceGhostRefused &&
      lifted === this.pieceGhostLifted &&
      tables === this.pieceGhostTables &&
      brush === this.pieceGhostBrush
    ) {
      return last;
    }
    const { pieces } = arrangement;
    const shownLifted = refused ? NO_PLACEMENTS : lifted;
    const count = pieces.length + shownLifted.size;
    const origin = zeta16ToStuds(placement.position);
    const originX = origin.x * STUD_LDU;
    const originZ = origin.z * STUD_LDU;
    const partIndex = new Uint16Array(count);
    const colorIndex = new Uint16Array(count);
    const marks = new Uint8Array(count);
    const matrices = new Float32Array(count * INSTANCE_MATRIX_FLOATS);
    const partColors = new Uint16Array(count);
    for (let slot = 0; slot < pieces.length; slot++) {
      const heldPiece = pieces[slot];
      if (heldPiece)
        this.batchPiece(slot, heldPiece.piece, composePose16(placement, heldPiece.placement));
    }
    const found =
      pieces.length === 0
        ? NO_PLAN_FOUND
        : this.roomRun(pieces.length, this.planBatch, this.tableRegions, true);
    this.lastRoom = trackRoomOf(this.engine(), found, pieces.length, this.planSizes, this.lastRoom);
    const room = this.lastRoom;
    let overhangs = 0;
    let seams = 0;
    pieces.forEach(({ piece }, slot) => {
      const part = this.pieceByIndex(piece);
      partIndex[slot] = part.partIndex;
      partColors[slot] = this.colorIndexOf(part, this.drawnColor(part));
      const yLdu = part.yLdu + yPlates * PLATE_LDU;
      const pose = this.planBatch.pose(slot);
      const verdict = !refused && this.tablesActive ? planVerdict(found[slot] ?? 0) : FITS_TABLES;
      const over = (verdict & OVERHANGS) !== 0;
      if (over) overhangs++;
      if ((verdict & CROSSES_SEAM) !== 0) seams++;
      colorIndex[slot] = refused
        ? this.refusedColor
        : over
          ? this.overhangColor
          : this.fittingColor;
      marks[slot] = refused ? GHOST_PART_REFUSED : over ? GHOST_PART_WARNED : GHOST_PART_PLAIN;
      writeMatrix(matrices, slot, pose, part.piece.partFrame, yLdu, originX, originZ);
    });
    let slot = pieces.length;
    for (const laid of shownLifted) {
      const { part, placement: pose, yPlates: laidPlates } = this.placedAt(laid);
      partIndex[slot] = part.partIndex;
      colorIndex[slot] = this.liftedColor;
      marks[slot] = GHOST_PART_LIFTED;
      const yLdu = part.yLdu + laidPlates * PLATE_LDU + LIFTED_MARK_LIFT_LDU;
      writeMatrix(matrices, slot, pose, part.piece.partFrame, yLdu, originX, originZ);
      slot++;
    }
    const replaced = this.replacedOutline(shownLifted, yPlates);
    const base: ChunkPartInstances = {
      originX,
      originZ,
      count,
      partIndex,
      colorIndex,
      matrices,
    };
    const instances = withStuds(base, this.parts, this.colors);
    this.pieceStudMarks = studMarks(instances, this.parts, marks, this.pieceStudMarks);
    const ghost: PreviewGhost = {
      instances,
      glyphs: replaced
        ? { ...partGlyphs(marks, this.pieceStudMarks), partColors, replaced }
        : { ...partGlyphs(marks, this.pieceStudMarks), partColors },
      x: originX,
      z: originZ,
      overhangs,
      seams,
      fitCopy: false,
      room,
    };
    this.lastPieceGhost = ghost;
    this.pieceGhostArrangement = arrangement;
    this.pieceGhostPlacement = placement;
    this.pieceGhostPlates = yPlates;
    this.pieceGhostRefused = refused;
    this.pieceGhostLifted = lifted;
    this.pieceGhostTables = tables;
    this.pieceGhostBrush = brush;
    return ghost;
  }

  arrangementBlock(
    { pieces }: TrackArrangement,
    placement: Pose16,
    yPlates: number,
    replaces: ReadonlySet<number>,
    piecePlates?: Int32Array,
  ): TrackBlock | null {
    let p = 0;
    for (const { piece, placement: local } of pieces) {
      const pose = composePose16(placement, local);
      const block = this.pieceBlock(piece, pose, yPlates + (piecePlates?.[p++] ?? 0), 0, replaces);
      if (block) return block;
    }
    return null;
  }

  clearOfAllBut(
    arrangement: TrackArrangement,
    placement: Pose16,
    yPlates: number,
    passable: ReadonlySet<number>,
  ): boolean {
    const shifted = this.shiftedArrangement(arrangement, placement);
    const field = this.levelFieldAt(yPlates);
    const skipped = this.passableIdsIn(field, passable);
    const ends = this.joinableEndsIn(field, passable);
    const stepX = Number(placement.position[LATTICE_X_POWER]);
    const stepZ = Number(placement.position[LATTICE_Z_POWER] ?? 0n);
    const joined = this.joinedOwners;
    for (let piece = 0; piece < shifted.outlines.length; piece++) {
      const outline = shifted.outlines[piece];
      const box = shifted.boxes[piece];
      if (!outline || !box) continue;
      this.shiftedJoins(shifted, piece, stepX, stepZ, yPlates, ends, joined);
      const blocker = field.clearance.blockerExcept(
        outline,
        box,
        stepX * STUD_LDU,
        stepZ * STUD_LDU,
        joined,
        skipped,
      );
      if (blocker !== NO_OBSTACLE) return false;
    }
    return true;
  }

  private shiftedJoins(
    shifted: ShiftedArrangement,
    piece: number,
    stepX: number,
    stepZ: number,
    yPlates: number,
    ends: JoinableEnds,
    joined: number[],
  ): void {
    joined.length = 0;
    const last = shifted.connectorStart[piece + 1] ?? 0;
    for (let connector = shifted.connectorStart[piece] ?? 0; connector < last; connector++) {
      const heading = shifted.connectorHeadings[connector] ?? 0;
      for (let end = 0; end < ends.owners.length; end++) {
        if (ends.plates[end] !== yPlates) continue;
        const turn = ((ends.headings[end] ?? 0) - heading + ZETA16_ORDER) % ZETA16_ORDER;
        if (turn !== HALF_TURN_16) continue;
        if (!sameShiftedEnd(shifted.connectors, connector, stepX, stepZ, ends.coefficients, end)) {
          continue;
        }
        const owner = ends.owners[end] ?? NO_OBSTACLE;
        if (!joined.includes(owner)) joined.push(owner);
      }
    }
  }

  private shiftedArrangement(arrangement: TrackArrangement, placement: Pose16): ShiftedArrangement {
    const heading = normalizeHeading16(placement.heading);
    let known = this.shiftedArrangements.get(arrangement);
    if (!known) {
      known = [];
      this.shiftedArrangements.set(arrangement, known);
    }
    for (let k = 0; k < known.length; k++) {
      const shifted = known[k];
      if (shifted?.heading === heading && sameOffLattice(shifted.offLattice, placement.position)) {
        return shifted;
      }
    }
    if (known.length >= SHIFTED_ARRANGEMENTS_KEPT) known.length = 0;
    const built = this.shiftArrangement(arrangement, heading, placement.position);
    known.push(built);
    return built;
  }

  private shiftArrangement(
    { pieces }: TrackArrangement,
    heading: number,
    position: Zeta16,
  ): ShiftedArrangement {
    const offLattice = position.map((coefficient, power) =>
      onLatticeAxis(power) ? 0n : coefficient,
    );
    const frame = pose16(zeta16(offLattice), heading);
    const outlines: Float64Array[] = [];
    const boxes: Float64Array[] = [];
    const connectorStart = [0];
    const connectors: number[] = [];
    const connectorHeadings: number[] = [];
    for (const { piece, placement: local } of pieces) {
      const part = this.pieceByIndex(piece);
      const pose = composePose16(frame, local);
      const at = zeta16ToStuds(pose.position);
      const outline = rotateOutline(
        part.outline,
        normalizeHeading16(pose.heading),
        at.x * STUD_LDU,
        at.z * STUD_LDU,
      );
      const box = new Float64Array(OUTLINE_BOX_FLOATS);
      outlineBox(outline, box, 0);
      outlines.push(outline);
      boxes.push(box);
      for (const connector of part.def.connectors) {
        const end = composePose16(pose, connector);
        for (const coefficient of end.position) connectors.push(Number(coefficient));
        connectorHeadings.push(end.heading);
      }
      connectorStart.push(connectorHeadings.length);
    }
    return {
      heading,
      offLattice: Float64Array.from(offLattice, Number),
      outlines,
      boxes,
      connectorStart: Int32Array.from(connectorStart),
      connectors: Float64Array.from(connectors),
      connectorHeadings: Int32Array.from(connectorHeadings),
    };
  }

  private levelFieldAt(yPlates: number): DragField {
    const kept = this.levelField;
    if (kept && yPlates === this.levelFieldPlates && this.bands.version === this.levelFieldBands) {
      return kept;
    }
    const { field } = this.bands.laying(yPlates, yPlates);
    this.levelField = field;
    this.levelFieldPlates = yPlates;
    this.levelFieldBands = this.bands.version;
    return field;
  }

  private passableIdsIn(field: DragField, passable: ReadonlySet<number>): ArrayLike<number> {
    if (passable.size === 0) return NO_JOINS;
    const kept = this.passableIdsKept;
    if (kept?.field === field && kept.passable === passable) return kept.ids;
    const ids = field.ownedIds(passable, NO_OWNERS);
    this.passableIdsKept = { field, passable, ids };
    return ids;
  }

  private joinableEndsIn(field: DragField, passable: ReadonlySet<number>): JoinableEnds {
    const kept = this.joinableEndsKept;
    if (
      kept?.ends === this.ends &&
      kept.graph === this.graph &&
      kept.field === field &&
      kept.passable === passable
    ) {
      return kept;
    }
    this.joinableEndsKept = this.joinableEndsOf(field, passable);
    return this.joinableEndsKept;
  }

  private joinableEndsOf(field: DragField, passable: ReadonlySet<number>): JoinableEnds {
    const poses: Pose16[] = [];
    const plates: number[] = [];
    const owners: number[] = [];
    for (let index = 0; index < this.ends.length; index++) {
      const open = this.ends[index];
      const placed = this.endOwners[index];
      if (!open || (placed !== undefined && passable.has(placed))) continue;
      poses.push(open);
      plates.push(this.endPlates[index] ?? 0);
      owners.push(field.pieceOwner(placed));
    }
    if (passable.size > 0) {
      const freed = this.freedEndsOf(passable);
      freed.poses.forEach((pose, index) => {
        poses.push(pose);
        plates.push(freed.plates[index] ?? 0);
        owners.push(field.pieceOwner(freed.owners[index]));
      });
    }
    return {
      ends: this.ends,
      graph: this.graph,
      field,
      passable,
      coefficients: Float64Array.from(
        poses.flatMap((pose) => pose.position),
        Number,
      ),
      headings: Int32Array.from(poses, (pose) => normalizeHeading16(pose.heading)),
      plates: Int32Array.from(plates),
      owners: Int32Array.from(owners),
    };
  }

  arrangementChange(
    { pieces }: TrackArrangement,
    placement: Pose16,
    yPlates: number,
    replaces: ReadonlySet<number> = NO_PLACEMENTS,
  ): TrackChange {
    const lift = [...replaces].map((p) => this.laidPiece(p));
    const first = this.layout.count - lift.length;
    return {
      lift,
      lay: pieces.map(({ piece, placement: local }, i) => ({
        index: first + i,
        piece,
        pose: composePose16(placement, local),
        yPlates,
        rise: 0,
        layer: BASE_LAYER_ID,
        group: sharedGroup(lift),
        color: this.drawnColor(this.pieceByIndex(piece)),
        ...sharedOwner(lift),
      })),
    };
  }

  switchAt(xLdu: number, zLdu: number, layers: Pick<LayerTable, "isHidden">): number | null {
    let best: number | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let p = 0; p < this.layout.count; p++) {
      if (layers.isHidden(this.layout.layer(p))) continue;
      const placed = this.placedAt(p);
      if (this.pieceSet.thrown(placed.part.catalogIndex) === null) continue;
      const box = partBox(placed);
      if (xLdu < box.minX || xLdu > box.maxX || zLdu < box.minZ || zLdu > box.maxZ) continue;
      const centre = partCentre(placed);
      const distance = planeHypot(centre.x - xLdu, centre.z - zLdu);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = p;
      }
    }
    return best;
  }

  swaps(
    laid: number,
    fresh: number,
    held: (placement: number) => TrackBlock | null,
  ): ReadonlyArray<PieceSwap> {
    const placements: number[] = [];
    for (let p = 0; p < this.layout.count; p++) {
      if (this.layout.piece(p) === laid) placements.push(p);
    }
    const from = this.pieceByIndex(laid);
    const to = this.pieceByIndex(fresh);
    const before = placements.map((placement) => this.laidPiece(placement));
    const composed = this.engine().trackSwap({
      freshEnds: to.def.connectors,
      laidEnds: from.def.connectors,
      laid: before,
    });
    const swaps = before.map((old, k): PieceSwap => {
      const block = held(old.index);
      if (block !== null) return { kind: "kept", before: old, block };
      const at = composed[k] ?? null;
      if (at === null) return { kind: "unmatched", before: old };
      const kept = old.color === null ? null : this.brushColor(fresh, old.color);
      return {
        kind: "swap",
        before: old,
        after: {
          ...old,
          piece: fresh,
          pose: pose16(zeta16(at.pose.position), at.pose.heading),
          yPlates: at.yPlates,
          rise: at.rise,
          color: kept?.offered ? kept.color : null,
        },
      };
    });
    this.judgeSwaps(swaps);
    return swaps;
  }

  private judgeSwaps(swaps: PieceSwap[]): void {
    for (;;) {
      const swapping = swaps.flatMap((swap) => (swap.kind === "swap" ? [swap] : []));
      if (swapping.length === 0) return;
      const blocks = new Map<number, TrackBlock>();
      this.applyTrack({
        lift: swapping.map((swap) => swap.before),
        lay: swapping.map((swap) => swap.after),
      });
      try {
        for (const { after } of swapping) {
          const block = this.pieceBlock(
            after.piece,
            after.pose,
            after.yPlates,
            after.rise,
            new Set([after.index]),
            NO_OWNERS,
            after.frame ?? WORLD_TRACK_FRAME,
          );
          if (block !== null) blocks.set(after.index, block);
        }
      } finally {
        this.applyTrack({
          lift: swapping.map((swap) => swap.after),
          lay: swapping.map((swap) => swap.before),
        });
      }
      if (blocks.size === 0) return;
      swaps.forEach((swap, k) => {
        const block = swap.kind === "swap" ? blocks.get(swap.after.index) : undefined;
        if (block !== undefined) swaps[k] = { kind: "kept", before: swap.before, block };
      });
    }
  }

  switchThrow(placement: number): SwitchThrow | null {
    const placed = this.placedAt(placement);
    const thrown = this.pieceSet.thrown(placed.part.catalogIndex);
    if (thrown === null) return null;
    const lever = this.pieceSet.lever(thrown);
    if (lever === null) throw new Error(`catalog piece ${thrown} has no lever position`);
    const lifted = this.laidPiece(placement);
    return { change: { lift: [lifted], lay: [{ ...lifted, piece: thrown }] }, lever };
  }

  switchSwap(placement: number): SwitchSwap | null {
    const mirror = this.pieceSet.mirrored(this.layout.piece(placement));
    if (mirror === null) return null;
    const lifted = this.laidPiece(placement);
    const [at] = this.engine().trackSwap({
      freshEnds: this.pieces[mirror]?.connectors.map((connector) => connector.pose) ?? [],
      laidEnds: this.pieces[lifted.piece]?.connectors.map((connector) => connector.pose) ?? [],
      laid: [lifted],
      mirrored: true,
    });
    if (!at) return null;
    const pose = pose16(zeta16(at.pose.position), at.pose.heading);
    return {
      change: { lift: [lifted], lay: [{ ...lifted, piece: mirror, pose }] },
      label: this.pieceSet.label(mirror),
      block: this.pieceBlock(
        mirror,
        pose,
        lifted.yPlates,
        lifted.rise,
        new Set([placement]),
        NO_OWNERS,
        lifted.frame ?? WORLD_TRACK_FRAME,
      ),
    };
  }

  removal(placement: number): TrackChange {
    return { lift: [this.laidPiece(placement)], lay: [] };
  }

  laidPiece(placement: number): TrackPieceAt {
    const placed = this.placedAt(placement);
    const frame = this.layout.frame(placement);
    return {
      ...(frame.id === WORLD_TRACK_FRAME.id ? {} : { frame }),
      index: placement,
      piece: placed.part.catalogIndex,
      pose: placed.placement,
      yPlates: placed.yPlates,
      rise: placed.rise,
      layer: this.layout.layer(placement),
      group: this.layout.group(placement),
      color: this.layout.color(placement),
      ...this.ownerTag(placement),
    };
  }

  pieceOwner(placement: number): number | null {
    return this.owners.owner(placement);
  }

  usePaint(paint: BuilderPaint): void {
    this.paint = paint;
  }

  private ownerTag(placement: number): { readonly owner?: number } {
    const owner = this.owners.owner(placement);
    return owner === null ? {} : { owner };
  }

  pieceLayer(placement: number): number {
    return this.layout.layer(placement);
  }

  placementLayer(placement: number): number {
    const laid = this.layout.count;
    if (placement < laid) return this.layout.layer(placement);
    const carrier = this.carriers[this.heldCarrier[placement - laid] ?? -1];
    return carrier?.layer ?? BASE_LAYER_ID;
  }

  private carrierLayer(model: TrackOwner): number {
    return this.carrierLayers.get(model) ?? BASE_LAYER_ID;
  }

  layersOfPlacements(): Uint16Array {
    const layers = new Uint16Array(this.combined.count);
    for (let p = 0; p < this.combined.count; p++) layers[p] = this.placementLayer(p);
    return layers;
  }

  openEndOwner(end: number): number {
    return this.openEndOwners[end] ?? -1;
  }

  pieceGroup(placement: number): number | null {
    return this.layout.group(placement);
  }

  regroupPieces(retags: ReadonlyArray<GroupRetag<number>>): void {
    for (const { member, from } of retags) {
      if (this.layout.group(member) !== from) {
        throw new Error(`laid track piece ${member} isn't in the group the edit says`);
      }
    }
    for (const { member, to } of retags) this.layout.regroup(member, to);
  }

  pieceOnRay(
    ray: Float64Array,
    layers: Pick<LayerTable, "isHidden">,
    out: TrackPieceHit,
    holds: LevelHold | null = null,
  ): boolean {
    const dy = ray[RAY_DIRECTION_Y] ?? 0;
    if (dy === 0) return false;
    const boxes = this.pieceBoxes;
    const outlineBoxes = this.pieceOutlineBoxes;
    let bestPlacement = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let p = 0; p < this.layout.count; p++) {
      if (layers.isHidden(this.layout.layer(p))) continue;
      if (holds !== null && !holds(this.pieceBottom(p))) continue;
      const top = boxes[p * PIECE_BOX_FLOATS + MAX_Y_IN_BOX] ?? 0;
      const distance = (top - (ray[RAY_ORIGIN_Y] ?? 0)) / dy;
      if (distance < 0 || distance >= bestDistance) continue;
      const x = (ray[RAY_ORIGIN_X] ?? 0) + distance * (ray[RAY_DIRECTION_X] ?? 0);
      const z = (ray[RAY_ORIGIN_Z] ?? 0) + distance * (ray[RAY_DIRECTION_Z] ?? 0);
      const at = p * OUTLINE_BOX_FLOATS;
      if (
        x < (outlineBoxes[at] ?? 0) ||
        z < (outlineBoxes[at + 1] ?? 0) ||
        x > (outlineBoxes[at + 2] ?? 0) ||
        z > (outlineBoxes[at + 3] ?? 0)
      ) {
        continue;
      }
      const outline = this.pieceOutlines[p];
      if (outline && outlineContains(outline, x, z)) {
        bestPlacement = p;
        bestDistance = distance;
      }
    }
    if (bestPlacement < 0) return false;
    out.placement = bestPlacement;
    out.distance = bestDistance;
    return true;
  }

  laidPieceView(placement: number): LaidPieceView {
    const placed = this.placedAt(placement);
    const centre = partCentre(placed);
    return {
      piece: placed.part.piece.id,
      label: this.pieceSet.label(placed.part.catalogIndex),
      xLdu: centre.x,
      zLdu: centre.z,
      yPlates: this.layout.yPlates(placement),
      heading: placed.placement.heading,
      chunkKey: this.chunkOfPlaced(placed),
      box: partBox(placed),
      lever: this.pieceSet.lever(this.layout.piece(placement)),
      otherHand: this.otherHand(placement),
      size: trackPieceSize(placed.part),
    };
  }

  private otherHand(placement: number): string | null {
    const mirror = this.pieceSet.mirrored(this.layout.piece(placement));
    return mirror === null ? null : this.pieceSet.element(mirror).title;
  }

  switchLevers(): ReadonlyArray<SwitchLeverView> {
    this.leverViews ??= this.findSwitchLevers();
    return this.leverViews;
  }

  private findSwitchLevers(): ReadonlyArray<SwitchLeverView> {
    const levers: SwitchLeverView[] = [];
    for (let p = 0; p < this.layout.count; p++) {
      const lever = this.pieceSet.lever(this.layout.piece(p));
      if (lever === null) continue;
      const placed = this.placedAt(p);
      const centre = partCentre(placed);
      levers.push({
        placement: p,
        element: this.pieceSet.element(placed.part.catalogIndex).element,
        lever,
        xLdu: centre.x,
        zLdu: centre.z,
      });
    }
    return levers;
  }

  joinsAt(end: Pose16): boolean {
    const graph = this.graph;
    for (let e = 0; e < graph.endCount; e++) {
      if ((graph.endPartner[e] ?? NO_END) === NO_END) continue;
      if (graph.endFrame[e] !== WORLD_TRACK_FRAME.id) continue;
      const pose = this.combined.connectorPose(
        graph.endPlacement[e] ?? 0,
        graph.endConnector[e] ?? 0,
      );
      if (pose16Equals(pose, end)) return true;
    }
    return false;
  }

  useWorldNetwork(world: WorldTrackNetwork): void {
    this.world = world;
    this.recomputeEnds();
  }

  private graphOf(ends: ReadonlyArray<PieceEnds>): TrackGraph {
    try {
      const graph = this.settledGraphOf(ends);
      this.graphPending = false;
      this.settledJoints = { graph, ends };
      return graph;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.graphPending = true;
      return TrackGraph.fromNetwork(this.combined, ends, {
        network: keptJoints(this.settledJoints, ends),
        member: (placement) => ({ owner: LAID_TRACK_OWNER, piece: placement }),
        placementOf: (_owner, piece) => piece,
      });
    }
  }

  get graphSettling(): boolean {
    return this.graphPending;
  }

  settleGraph(): boolean {
    if (!this.graphPending) return false;
    try {
      this.settledGraphOf(this.placedEnds);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      return false;
    }
    this.recomputeEnds();
    return !this.graphPending;
  }

  private settledGraphOf(ends: ReadonlyArray<PieceEnds>): TrackGraph {
    const world = this.world;
    const members = world ? this.worldMembers(world) : null;
    if (!world || !members) return TrackGraph.fromEnds(this.combined, ends, this.kernel);
    world.syncLaid(this.laidMembers());
    const network = world.refs(members.refs);
    return TrackGraph.fromNetwork(this.combined, ends, {
      ...members,
      network: this.laidInRuns() ? this.withRunsJoined(ends, members, network) : network,
    });
  }

  private laidInRuns(): boolean {
    for (let p = 0; p < this.layout.count; p++) {
      if (this.layout.frame(p).id !== WORLD_TRACK_FRAME.id) return true;
    }
    return false;
  }

  private withRunsJoined(
    ends: ReadonlyArray<PieceEnds>,
    { member, placementOf }: Pick<GraphMembers, "member" | "placementOf">,
    network: GraphMembers["network"],
  ): GraphMembers["network"] {
    const firstSlot = new Map<number, number>();
    const offsets = new Map<string, number>();
    const asked: NetworkAmongEnd[] = [];
    const refs: NetworkEndRef[] = [];
    ends.forEach((piece, p) => {
      const { frame } = piece.placement;
      if (frame.id === WORLD_TRACK_FRAME.id) return;
      const offset = runKey(frame);
      const run = offsets.get(offset) ?? offsets.size + 1;
      offsets.set(offset, run);
      firstSlot.set(p, asked.length);
      piece.ends.forEach(({ pose, yPlates }, end) => {
        asked.push({ pose, yPlates, frame: run });
        refs.push({ ...member(p), end });
      });
    });
    const { partner, point } = this.kernel.networkAmong(asked);
    const atPoint = new Map<number, NetworkEndRef[]>();
    refs.forEach((ref, slot) => {
      const leader = point[slot] ?? slot;
      const holders = atPoint.get(leader);
      if (holders) holders.push(ref);
      else atPoint.set(leader, [ref]);
    });
    const slotOf = (owner: number, piece: number, end: number): number => {
      const first = firstSlot.get(placementOf(owner, piece));
      return first === undefined ? NO_END : first + end;
    };
    return {
      partner: (owner, piece, end) => {
        const slot = slotOf(owner, piece, end);
        if (slot === NO_END) return network.partner(owner, piece, end);
        return refs[partner[slot] ?? refs.length] ?? null;
      },
      pointHolders: (owner, piece, end) => {
        const slot = slotOf(owner, piece, end);
        if (slot === NO_END) return network.pointHolders(owner, piece, end);
        return atPoint.get(point[slot] ?? slot) ?? [];
      },
    };
  }

  private worldMembers(
    world: WorldTrackNetwork,
  ): (Omit<GraphMembers, "network"> & { readonly refs: ReadonlyArray<NetworkEndRef> }) | null {
    const laid = this.layout.count;
    const carriers = this.carriers;
    const owners = new Float64Array(carriers.length);
    const firstHeld = new Int32Array(carriers.length);
    const carrierOf = new Map<number, number>();
    let next = 0;
    for (let c = 0; c < carriers.length; c++) {
      firstHeld[c] = next;
      const held = carriers[c]?.held ?? 0;
      next += held;
      if (held === 0) continue;
      const owner = world.carrierOwner(c);
      if (owner === undefined) return null;
      owners[c] = owner;
      carrierOf.set(owner, c);
    }
    const heldCarrier = this.heldCarrier;
    const member = (placement: number): { owner: number; piece: number } => {
      if (placement < laid) return { owner: LAID_TRACK_OWNER, piece: placement };
      const c = heldCarrier[placement - laid] ?? 0;
      return { owner: owners[c] ?? 0, piece: placement - laid - (firstHeld[c] ?? 0) };
    };
    const refs: NetworkEndRef[] = [];
    for (let placement = 0; placement < this.combined.count; placement++) {
      const { owner, piece } = member(placement);
      const ends = this.pieceSpecs[this.combined.piece(placement)]?.connectors.length ?? 0;
      for (let end = 0; end < ends; end++) refs.push({ owner, piece, end });
    }
    return {
      refs,
      member,
      placementOf: (owner, piece) => {
        if (owner === LAID_TRACK_OWNER) return piece < laid ? piece : NOT_IN_COMBINED;
        const c = carrierOf.get(owner);
        if (c === undefined || piece >= (carriers[c]?.held ?? 0)) return NOT_IN_COMBINED;
        return laid + (firstHeld[c] ?? 0) + piece;
      },
    };
  }

  private combine(): TrackLayout {
    if (this.held.length === 0) return this.layout;
    const combined = new TrackLayout(this.pieceSpecs);
    for (let p = 0; p < this.layout.count; p++) {
      combined.place(
        this.layout.piece(p),
        this.placements.at(p).pose,
        this.layout.yPlates(p),
        this.layout.rise(p),
        this.layout.frame(p),
      );
    }
    for (const piece of this.held)
      combined.place(piece.catalogIndex, piece.placement, piece.yPlates, 0, piece.frame);
    return combined;
  }

  private forgetCrossingPieces(): void {
    if (this.crossingPieceList === null && this.crossingOutlines.size === 0) return;
    this.previousCrossingOutlines = this.crossingOutlines;
    this.crossingOutlines = new Map();
    this.crossingPieceList = null;
  }

  private recomputeEnds(): void {
    this.combined = this.combine();
    if (this.heldStale) {
      this.placements.heldFrom(this.combined);
      this.heldStale = false;
    }
    this.indexBands();
    this.forgetCrossingPieces();
    const ends = Array.from({ length: this.combined.count }, (_, p) =>
      this.placementEnds.of(this.placements.at(p), this.combined.pieces),
    );
    this.graph = this.graphOf(ends);
    this.placedEnds = ends;
    this.endSlotStart = new Int32Array(ends.length + 1);
    for (let p = 0; p < ends.length; p++) {
      this.endSlotStart[p + 1] = (this.endSlotStart[p] ?? 0) + (ends[p]?.ends.length ?? 0);
    }
    this.openEndOfSlot = new Int32Array(this.endSlotStart[ends.length] ?? 0).fill(NO_END);
    const world: TrackEnd[] = [];
    const inRunFrames: TrackEnd[] = [];
    const owners: number[] = [];
    const inRunFrameOwners: number[] = [];
    const joinable: boolean[] = [];
    const crowded = new Set(this.graph.issues.flatMap((issue) => issue.ends));
    const worldWidths: Array<number | null> = [];
    const inRunFrameWidths: Array<number | null> = [];
    for (const end of this.graph.openEnds) {
      const placement = this.graph.endPlacement[end] ?? 0;
      const connector = this.graph.endConnector[end] ?? 0;
      const piece = ends[placement];
      const at = piece?.ends[connector];
      if (!piece || !at) throw new Error(`open end ${end} has no cached end on its piece`);
      const open: TrackEnd = { pose: at.pose, yPlates: at.yPlates, frame: piece.placement.frame };
      if (open.frame.id !== WORLD_TRACK_FRAME.id) {
        inRunFrames.push(open);
        inRunFrameOwners.push(placement);
        inRunFrameWidths.push(this.trackWidthAt(placement, connector));
        continue;
      }
      this.openEndOfSlot[
        (this.endSlotStart[placement] ?? 0) + (this.graph.endConnector[end] ?? 0)
      ] = world.length;
      owners.push(placement);
      joinable.push(!crowded.has(end));
      world.push(open);
      worldWidths.push(this.trackWidthAt(placement, connector));
    }
    this.ends = world.map((end) => end.pose);
    this.endPlates = world.map((end) => end.yPlates);
    this.endOwners = owners;
    this.openEndOwners = [...owners, ...inRunFrameOwners];
    this.endJoinable = joinable;
    this.endsAtPoint = endsAtPointOf(world);
    this.openEndCoefficients = null;
    this.placedRunEnds = null;
    this.openList = [...world, ...inRunFrames];
    this.openEndWidthList = [...worldWidths, ...inRunFrameWidths];
    this.gapList = endGaps(this.openList);
    this.changes++;
    this.openEndViews = null;
    this.laidSetList = null;
    this.laidSetsRevision++;
    this.gapViews = null;
    this.gappedSet = null;
    this.leverViews = null;
    this.shownLeverViews = null;
    this.bomList = null;
    this.endStudFloats = null;
    this.openEndKeys = null;
    this.endsChanged();
  }

  private indexBands(): void {
    const count = this.combined.count;
    const framed: Array<Float64Array | null> = [];
    const bands = new Map<string, readonly [number, number]>();
    const raised: number[] = [];
    this.spanBottom = new Float64Array(count);
    this.spanTop = new Float64Array(count);
    this.spanRailTop = new Float64Array(count);
    this.spanSurface = new Float64Array(count).fill(Number.NaN);
    const framedSurfaces: Array<FramedSurface | null> = [];
    for (let p = 0; p < count; p++) {
      const entry = this.placements.at(p);
      const { framed: outline, band, key, bottomLdu, topLdu } = this.placementBands.of(entry);
      framed.push(outline);
      bands.set(key, band);
      if (band[1] !== GROUND_PLATES) raised.push(p);
      this.spanBottom[p] = bottomLdu;
      this.spanTop[p] = topLdu;
      this.spanRailTop[p] = this.railTopOf(entry.piece) + band[1] * PLATE_LDU;
      const surface = entry.rise === 0 ? this.surfaces.get(entry.piece) : undefined;
      if (surface) this.spanSurface[p] = surface.surfaceLdu + entry.yPlates * PLATE_LDU;
      framedSurfaces.push(surface ? this.framedSurface(entry, surface) : null);
    }
    this.framedSurfaces = framedSurfaces;
    this.raisedAt = Int32Array.from(raised);
    this.framed = framed;
    this.pieceBands = [...bands.values()];
    this.labelCache = null;
    this.runLabelCache = null;
    this.crossingCache = null;
    this.bands.changed();
    this.skipped.clear();
    if (count > 0) this.keepTableField();
  }

  private keepTableField(): void {
    this.bands.lyingAt(RESTS_ON_TABLE_Y_PLATES);
  }

  levelRaisedPieces(change: TrackChange): ReadonlyArray<RaisedPiece> {
    return change.lay.flatMap((at) =>
      at.yPlates > GROUND_PLATES && at.rise === 0
        ? [{ index: at.index, catalogIndex: at.piece, placement: at.pose, yPlates: at.yPlates }]
        : [],
    );
  }

  rampEndsAbove(change: TrackChange): ReadonlyArray<RampEndRest> {
    const support = this.support;
    if (!support || change.lay.every((at) => at.rise === 0)) return [];
    const levelEnds = new Set<string>();
    const layout = this.combined;
    for (let p = 0; p < layout.count; p++) {
      if (layout.rise(p) !== 0) continue;
      const count = this.pieces[layout.piece(p)]?.connectors.length ?? 0;
      for (let c = 0; c < count; c++) {
        levelEnds.add(endKeyOf(layout.connectorPose(p, c), layout.yPlates(p)));
      }
    }
    for (const at of change.lay) {
      if (at.rise !== 0) continue;
      const count = this.pieceByIndex(at.piece).def.connectors.length;
      for (let c = 0; c < count; c++) {
        levelEnds.add(endKeyOf(this.connectorPose(at.piece, at.pose, c), at.yPlates));
      }
    }
    const drafts = new Map<string, RampEndDraft>();
    for (const at of change.lay) {
      if (at.rise === 0) continue;
      const part = this.pieceByIndex(at.piece);
      const ends = [at.yPlates, at.yPlates + at.rise];
      for (let c = 0; c < ends.length; c++) {
        const yPlates = ends[c] ?? GROUND_PLATES;
        if (yPlates <= GROUND_PLATES) continue;
        const pose = this.connectorPose(at.piece, at.pose, c);
        const key = endKeyOf(pose, yPlates);
        if (levelEnds.has(key)) continue;
        const studs = zeta16ToStuds(pose.position);
        const end = { xLdu: studs.x * STUD_LDU, zLdu: studs.z * STUD_LDU, heading: pose.heading };
        const draft = drafts.get(key) ?? {
          indices: [],
          catalogIndices: [],
          held: [],
          rows: [],
          points: [],
          poses: [],
          ends: [],
          yPlates,
          ...end,
        };
        draft.indices.push(at.index);
        draft.catalogIndices.push(at.piece);
        draft.held.push(support.antiStudCells(at.piece, part.piece.partFrame, at.pose));
        draft.rows.push(support.endRowCells(at.piece, part.piece.partFrame, at.pose, end));
        draft.points.push(support.endRowPoints(at.piece, part.piece.partFrame, at.pose, end));
        draft.poses.push(at.pose);
        draft.ends.push(c);
        drafts.set(key, draft);
      }
    }
    return [...drafts.values()].map(
      ({ indices, catalogIndices, held, rows, points, poses, ends, yPlates, xLdu, zLdu }) => ({
        indices,
        catalogIndices,
        yPlates,
        antiStuds: joinedCells(rows),
        heldAntiStuds: joinedCells(held),
        rows,
        points,
        poses,
        ends,
        restPoints: joinedPoints(points),
        xLdu,
        zLdu,
      }),
    );
  }

  rampEndSeated(rest: RampEndRest): boolean {
    this.rampKit();
    return rest.poses.every((pose, k) => {
      const catalogIndex = rest.catalogIndices[k];
      const end = rest.ends[k];
      return (
        catalogIndex !== undefined &&
        end !== undefined &&
        this.rampInputs.endSeated(this.bands, catalogIndex, pose, end, rest.yPlates)
      );
    });
  }

  raisedCount(): number {
    return this.raisedAt.length;
  }

  raisedPieces(): Int32Array {
    return this.raisedAt;
  }

  seated(piece: RaisedPiece): boolean {
    const support = this.support;
    if (!support) return false;
    const band = this.bands.laying(piece.yPlates, piece.yPlates);
    const { partFrame } = this.pieceByIndex(piece.catalogIndex).piece;
    const { studlessTops } = band.field.support;
    const { placement, catalogIndex } = piece;
    const world = WORLD_TRACK_FRAME;
    const outline = this.outlines.get(catalogIndex);
    if (outline) {
      const placed = framedOutlineInto(
        outline,
        placement,
        world,
        this.framedScratchFor(outline.length),
      );
      outlineBox(placed, this.collisionBox, 0);
      if (this.restsOnStuddedTop(placed, this.collisionBox, band)) return true;
    }
    return support.rests(
      catalogIndex,
      partFrame,
      placement,
      world,
      null,
      band.seats,
      studlessTops,
      false,
      band.field.flatTops,
    );
  }

  changeOverlaps(change: TrackChange, except: ReadonlyArray<number>, box: WorldBox): boolean {
    const rect = this.rectOutline;
    rect.set([box.minX, box.minZ, box.maxX, box.minZ, box.maxX, box.maxZ, box.minX, box.maxZ]);
    for (const at of change.lay) {
      if (except.includes(at.index)) continue;
      const part = this.pieceByIndex(at.piece);
      const placed = { part, placement: at.pose, yPlates: at.yPlates, rise: at.rise };
      const piece = partBox(placed);
      if (piece.minY >= box.maxY || piece.maxY <= box.minY) continue;
      if (piece.minX >= box.maxX || piece.maxX <= box.minX) continue;
      if (piece.minZ >= box.maxZ || piece.maxZ <= box.minZ) continue;
      if (outlinesOverlap(placedOutline(part.outline, at.pose), 0, 0, rect, 0, 0)) return true;
    }
    return false;
  }

  bandBottomLdu(yPlates: number): number {
    return this.bands.bandBottomLdu(yPlates);
  }

  shownSwitchLevers(): ReadonlyArray<SwitchLeverView> {
    this.shownLeverViews ??= this.switchLevers().filter(
      (lever) => !this.shownLayers.isHidden(this.placementLayer(lever.placement)),
    );
    return this.shownLeverViews;
  }

  showLabelLayers(layers: Pick<LayerTable, "isHidden">, hiddenHeld: Uint8Array): void {
    const shown = this.labelLayers;
    let changed = shown === null || hiddenHeld.length !== this.hiddenHeld.length;
    for (let p = 0; !changed && p < this.layout.count; p++) {
      const layer = this.layout.layer(p);
      changed = layers.isHidden(layer) !== (shown?.isHidden(layer) ?? false);
    }
    for (let k = 0; !changed && k < hiddenHeld.length; k++) {
      changed = hiddenHeld[k] !== this.hiddenHeld[k];
    }
    this.labelLayers = layers;
    this.hiddenHeld = hiddenHeld;
    if (changed) this.runLabelCache = null;
    if (layers === this.shownLayers && !changed) return;
    this.shownLayers = layers;
    this.labelCache = null;
    this.shownLeverViews = null;
  }

  private hiddenPieces(): Uint8Array {
    const laid = this.layout.count;
    const hidden = new Uint8Array(this.combined.count);
    const layers = this.labelLayers;
    for (let p = 0; p < hidden.length; p++) {
      hidden[p] =
        p < laid
          ? layers?.isHidden(this.layout.layer(p)) === true
            ? 1
            : 0
          : (this.hiddenHeld[p - laid] ?? 0);
    }
    return hidden;
  }

  raisedRunLabels(): ReadonlyArray<LabelView> {
    if (this.runLabelCache === null) {
      const [, top] = this.verticalRange();
      this.runLabelCache = raisedRunLabels(this.combined, this.graph, top, this.hiddenPieces());
    }
    return this.runLabelCache;
  }

  heightLabels(): ReadonlyArray<LabelView> {
    this.labelCache ??= this.measuredLabels();
    const holds = this.levelHold;
    if (holds === null) return this.labelCache;
    const top = this.verticalRange()[1];
    return this.labelCache.filter(
      (label) => !label.id.startsWith("height:") || holds(label.y - top),
    );
  }

  private measuredLabels(): ReadonlyArray<LabelView> {
    const graph = this.graph;
    const layout = this.combined;
    const [, top] = this.verticalRange();
    const labels = new Map<string, LabelView>();
    for (let end = 0; end < graph.endCount; end++) {
      const yPlates = graph.endYPlates[end] ?? GROUND_PLATES;
      if (yPlates === GROUND_PLATES) continue;
      const placement = graph.endPlacement[end] ?? 0;
      if (this.shownLayers.isHidden(this.placementLayer(placement))) continue;
      const at = endView(
        layout.connectorPose(placement, graph.endConnector[end] ?? 0),
        layout.frame(placement),
        yPlates,
      );
      const id = `height:${yPlates}:${at.xLdu}:${at.zLdu}`;
      labels.set(id, {
        id,
        kind: "height",
        text: heightText(yPlates * PLATE_LDU),
        x: at.xLdu,
        y: top + yPlates * PLATE_LDU,
        z: at.zLdu,
      });
    }
    return [...this.clearanceLabels(), ...labels.values()];
  }

  previewLabels(): ReadonlyArray<LabelView> {
    const preview = this.previewLaid();
    if (this.previewLabelsComputed && preview === this.previewLabelsSource) {
      return this.lastPreviewLabels;
    }
    this.lastPreviewLabels = preview ? this.measuredPreviewLabels(preview) : [];
    this.previewLabelsComputed = true;
    this.previewLabelsSource = preview;
    return this.lastPreviewLabels;
  }

  private measuredPreviewLabels({ run, laid }: LaidPreview): ReadonlyArray<LabelView> {
    const plates = run.heights.endPlates;
    const raised = run.heights.yPlates.some((y) => y !== GROUND_PLATES);
    if (plates === GROUND_PLATES && !raised) return [];
    const at = endView(laid.end, WORLD_TRACK_FRAME, plates);
    const [, top] = this.verticalRange();
    return [
      {
        id: "height:preview",
        kind: "height",
        text: heightText(plates * PLATE_LDU),
        x: at.xLdu,
        y: top + plates * PLATE_LDU,
        z: at.zLdu,
      },
    ];
  }

  raisedTrackOverlaps(
    outline: Float64Array,
    bottomLdu: number,
    topLdu: number,
    standsOn: ReadonlySet<number>,
  ): boolean {
    if (this.raisedAt.length === 0) return false;
    const box = this.collisionBox;
    outlineBox(outline, box, 0);
    const pieceBox = this.pieceBoxScratch;
    for (const p of this.raisedAt) {
      if (standsOn.has(p)) continue;
      const framed = this.framed[p];
      if (!framed) continue;
      if ((this.spanBottom[p] ?? 0) >= topLdu || bottomLdu >= (this.spanTop[p] ?? 0)) continue;
      outlineBox(framed, pieceBox, 0);
      if (!boxesOverlap(box, 0, 0, 0, pieceBox, 0)) continue;
      if (outlinesOverlap(outline, 0, 0, framed, 0, 0)) return true;
    }
    return false;
  }

  headroomSpans(): HeadroomSpans {
    if (this.headroomCache?.outlines !== this.framed) {
      const count = this.combined.count;
      const unverified: boolean[] = [];
      const missing: number[] = [];
      const ramps = new Uint8Array(count);
      for (let p = 0; p < count; p++) {
        const entry = this.placements.at(p);
        const piece = this.pieces[this.combined.piece(p)];
        if (!this.framed[p]) missing.push(p);
        if (entry.rise !== 0) ramps[p] = 1;
        unverified.push(
          entry.rise !== 0 ||
            piece?.status !== "certified" ||
            piece.thirdParty !== undefined ||
            (piece.railTopY === undefined && this.kitOfSystem(piece.system) === undefined),
        );
      }
      this.headroomCache = {
        missing,
        outlines: this.framed,
        raised: this.raisedAt,
        bottom: this.spanBottom,
        top: this.spanTop,
        railTop: this.spanRailTop,
        unverified,
        ramps,
      };
    }
    return this.headroomCache;
  }

  tracksJoined(a: number, b: number): boolean {
    const graph = this.graph;
    const last = graph.endStart[a + 1] ?? 0;
    for (let end = graph.endStart[a] ?? 0; end < last; end++) {
      const partner = graph.endPartner[end] ?? NO_END;
      if (partner !== NO_END && graph.endPlacement[partner] === b) return true;
    }
    return false;
  }

  lowClearances(): ReadonlyArray<LowClearance> | null {
    const train = this.tallest;
    if (!train) return null;
    const [bottom] = this.verticalRange();
    const worst = new Map<number, LowClearance>();
    for (const crossing of this.crossings()) {
      if (crossing.gapLdu >= train.heightLdu) continue;
      const hasPlates = ((this.spanBottom[crossing.upper] ?? 0) - bottom) / PLATE_LDU;
      const shortPlates = Math.ceil((train.heightLdu - crossing.gapLdu) / PLATE_LDU);
      const needPlates = hasPlates + shortPlates;
      const known = worst.get(crossing.upper);
      if (known && known.needPlates >= needPlates) continue;
      worst.set(crossing.upper, { piece: crossing.upper, needPlates, hasPlates, train });
    }
    return [...worst.values()];
  }

  private crossings(): ReadonlyArray<OverUnderCrossing> {
    this.crossingCache ??= this.overUnderCrossings();
    return this.crossingCache;
  }

  private overUnderCrossings(): ReadonlyArray<OverUnderCrossing> {
    if (this.raisedAt.length === 0) return [];
    const count = this.combined.count;
    const boxes = new Float64Array(count * OUTLINE_BOX_FLOATS);
    const cells = new Map<number, number[]>();
    for (let p = 0; p < count; p++) {
      const outline = this.framed[p];
      if (!outline) continue;
      outlineBox(outline, boxes, p * OUTLINE_BOX_FLOATS);
      this.forCellsOf(boxes, p, (cell) => {
        const listed = cells.get(cell);
        if (listed) listed.push(p);
        else cells.set(cell, [p]);
      });
    }
    const seen = new Int32Array(count).fill(NO_PIECE);
    const crossings: OverUnderCrossing[] = [];
    for (const upper of this.raisedAt) {
      const outline = this.framed[upper];
      if (!outline) continue;
      const underside = this.spanBottom[upper] ?? 0;
      this.forCellsOf(boxes, upper, (cell) => {
        for (const lower of cells.get(cell) ?? []) {
          if (lower === upper || seen[lower] === upper) continue;
          seen[lower] = upper;
          if (underside < (this.spanTop[lower] ?? 0)) continue;
          const under = this.framed[lower];
          if (
            !under ||
            !boxesOverlap(
              boxes,
              upper * OUTLINE_BOX_FLOATS,
              0,
              0,
              boxes,
              lower * OUTLINE_BOX_FLOATS,
            )
          )
            continue;
          if (!outlinesOverlap(outline, 0, 0, under, 0, 0)) continue;
          crossings.push(this.crossingOf(boxes, upper, lower));
        }
      });
    }
    return crossings;
  }

  private forCellsOf(boxes: Float64Array, placement: number, visit: (cell: number) => void): void {
    const at = placement * OUTLINE_BOX_FLOATS;
    const minX = Math.floor((boxes[at] ?? 0) / CHUNK_LDU);
    const minZ = Math.floor((boxes[at + 1] ?? 0) / CHUNK_LDU);
    const maxX = Math.floor((boxes[at + 2] ?? 0) / CHUNK_LDU);
    const maxZ = Math.floor((boxes[at + 3] ?? 0) / CHUNK_LDU);
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) visit(cellKey(x, z));
    }
  }

  private crossingOf(boxes: Float64Array, upper: number, lower: number): OverUnderCrossing {
    const u = upper * OUTLINE_BOX_FLOATS;
    const l = lower * OUTLINE_BOX_FLOATS;
    const middle = (axis: number): number =>
      (Math.max(boxes[u + axis] ?? 0, boxes[l + axis] ?? 0) +
        Math.min(boxes[u + axis + 2] ?? 0, boxes[l + axis + 2] ?? 0)) /
      2;
    return {
      upper,
      lower,
      gapLdu: (this.spanBottom[upper] ?? 0) - (this.spanRailTop[lower] ?? 0),
      x: middle(0),
      z: middle(1),
    };
  }

  private clearanceLabels(): ReadonlyArray<LabelView> {
    const train = this.tallest;
    const layers = this.shownLayers;
    return this.crossings()
      .filter(
        (crossing) =>
          !layers.isHidden(this.placementLayer(crossing.upper)) &&
          !layers.isHidden(this.placementLayer(crossing.lower)),
      )
      .map((crossing) => {
        const clear = `${heightText(crossing.gapLdu)} clear`;
        const low = train !== null && crossing.gapLdu < train.heightLdu;
        return {
          id: `clearance:${crossing.upper}:${crossing.lower}`,
          kind: "height",
          text: low ? `${clear}: too low for ${train.model}` : clear,
          x: crossing.x,
          y: this.spanBottom[crossing.upper] ?? 0,
          z: crossing.z,
        };
      });
  }

  private displayTitle(part: string, title: string): string {
    if (!isMovedPartTitle(part, title)) return partDisplayTitle(part, title);
    return this.movedPartTitle(part, title);
  }

  private movedPartTitle(part: string, title: string): string {
    return catalogPartTitle({ id: part, title }, () =>
      this.pieces.map((piece) => ({ id: piece.part, title: piece.title })),
    );
  }

  private pieceTitle(index: number): string | null {
    const layout = this.combined;
    if (index < 0 || index >= layout.count) return null;
    const piece = this.byCatalogIndex.get(layout.piece(index))?.piece;
    return piece ? this.displayTitle(piece.part, piece.title) : null;
  }

  blockerPiece(index: number): { readonly label: string; readonly box: WorldBox | null } | null {
    const layout = this.combined;
    if (index < 0 || index >= layout.count) return null;
    const part = this.byCatalogIndex.get(layout.piece(index));
    if (!part) return null;
    const label = this.displayTitle(part.piece.part, part.piece.title);
    if (layout.frame(index).id !== WORLD_TRACK_FRAME.id) return { label, box: null };
    const placed = {
      part,
      placement: layout.pose(index),
      yPlates: layout.yPlates(index),
      rise: layout.rise(index),
    };
    return { label, box: partBox(placed) };
  }

  footprintAt(piece: number): TrackFootprint {
    const placed = this.placedAt(piece);
    const centre = partCentre(placed);
    return {
      key: { chunkKey: trackChunkKey(chunkOf(centre.x), chunkOf(centre.z)), slot: piece },
      ref: placed.part.piece.id,
      label: `${this.displayTitle(placed.part.piece.part, placed.part.piece.title)} #${piece + 1}`,
      box: partBox(placed),
    };
  }

  writeFootprint(piece: number, delta: PlanDelta, kind: number): void {
    const footprint = this.footprintAt(piece);
    const entry = delta.write(
      kind,
      TRACK_SEGMENT,
      piece,
      footprint.key.slot,
      footprint.ref,
      LABEL_NUMBERED,
      this.placedAt(piece).part.piece.title,
    );
    delta.chunkKey[entry] = footprint.key.chunkKey;
    delta.labelA[entry] = piece + 1;
    delta.labelB[entry] = 0;
    delta.outline[entry] = this.planOutline(piece);
    const { box } = footprint;
    const at = entry * BOX_STRIDE;
    delta.box[at + BOX_MIN_X] = box.minX;
    delta.box[at + BOX_MIN_Y] = box.minY;
    delta.box[at + BOX_MIN_Z] = box.minZ;
    delta.box[at + BOX_MAX_X] = box.maxX;
    delta.box[at + BOX_MAX_Y] = box.maxY;
    delta.box[at + BOX_MAX_Z] = box.maxZ;
  }

  private planOutline(piece: number): TrackOutline {
    return this.outlineAt(
      this.layout.piece(piece),
      this.placements.at(piece).pose,
      this.layout.frame(piece),
    );
  }

  runPieceSource(catalogIndex: number): RunPieceSource | null {
    const edges = this.planEdges.get(catalogIndex);
    const connectors = this.pieces[catalogIndex]?.connectors;
    if (!edges || !connectors) return null;
    const known = this.runSources.get(catalogIndex);
    if (known) return known;
    const vertices = new Float64Array(edges.x.length * 2);
    for (let i = 0; i < edges.x.length; i++) {
      vertices[2 * i] = edges.x[i] ?? 0;
      vertices[2 * i + 1] = edges.z[i] ?? 0;
    }
    const links = new Int32Array(edges.from.length * 3);
    for (let e = 0; e < edges.from.length; e++) {
      links[3 * e] = edges.from[e] ?? 0;
      links[3 * e + 1] = edges.to[e] ?? 0;
      links[3 * e + 2] = edges.weight[e] ?? 0;
    }
    const source = { vertices, edges: links, ends: connectors.map((connector) => connector.pose) };
    this.runSources.set(catalogIndex, source);
    return source;
  }

  private seamOutline(move: TrackMove): KernelPlanOutline {
    return this.planOutlineOf(this.placeablePiece(move.piece.id).catalogIndex);
  }

  private planOutlineOf(catalogIndex: number): KernelPlanOutline {
    const known = this.planOutlines[catalogIndex];
    if (known !== undefined) return known;
    const edges = this.planEdges.get(catalogIndex);
    const connectors = this.pieces[catalogIndex]?.connectors;
    if (!edges || !connectors) {
      throw new Error(`track catalog piece ${catalogIndex} has no plan outline`);
    }
    const outline: KernelPlanOutline = {
      x: edges.x,
      z: edges.z,
      from: edges.from,
      to: edges.to,
      weight: edges.weight,
      ends: connectors.map((connector) => connector.pose),
    };
    this.planOutlines[catalogIndex] = outline;
    return outline;
  }

  movedPlanFindings(
    count: number,
    pieces: PlanPieceSource,
    regions: ReadonlyArray<PlanRegionContext>,
  ): number {
    if (count === 0 || regions.length === 0) return 0;
    const found = this.planRun(count, pieces, regions, PLAN_ASK_FINDINGS);
    let all = 0;
    for (let i = 0; i < count; i++) all |= found[i] ?? 0;
    return all & ~PLAN_MEETS_TABLE;
  }

  private planRun(
    count: number,
    pieces: PlanPieceSource,
    regions: ReadonlyArray<PlanRegionContext>,
    ask: number,
  ): Int32Array {
    this.stagePlan(count, pieces, regions, ask);
    return this.engine().trackPlanRun();
  }

  private stagePlan(
    count: number,
    pieces: PlanPieceSource,
    regions: ReadonlyArray<PlanRegionContext>,
    ask: number,
  ): void {
    const outlines = this.planOutlines;
    let outlineCount = 0;
    for (let i = 0; i < count; i++) {
      const catalogIndex = pieces.catalogIndex(i);
      outlines[catalogIndex] = this.planOutlineOf(catalogIndex);
      if (catalogIndex >= outlineCount) outlineCount = catalogIndex + 1;
    }
    for (let k = 0; k < outlineCount; k++) {
      if (outlines[k] === undefined && this.planEdges.has(k)) {
        outlines[k] = this.planOutlineOf(k);
      }
    }
    const kernel = this.engine();
    kernel.trackPlanOpen(outlines, outlineCount, count, regions, ask);
    const words = kernel.trackPlanWords;
    const floats = kernel.trackPlanFloats;
    let wordAt = kernel.trackPlanPieceWord;
    let floatAt = kernel.trackPlanPieceFloat;
    const studs = this.planStuds;
    for (let i = 0; i < count; i++) {
      const catalogIndex = pieces.catalogIndex(i);
      const pose = pieces.pose(i);
      words[wordAt] = catalogIndex;
      writeNetworkPose(words, wordAt + 1, pose);
      wordAt += PLAN_PIECE_WORDS;
      if (writeZeta16Numbers(pose.position, studs, 0)) {
        writeZeta16NumberStuds(studs, 0, 0, 0, studs);
      } else {
        const exact = zeta16ToStuds(pose.position);
        studs[0] = exact.x;
        studs[1] = exact.z;
      }
      const box = this.planBoxOffsets(catalogIndex);
      const o = normalizeHeading16(pose.heading) * PLAN_BOX_FLOATS;
      const { xLdu, zLdu } = pieces.offset(i);
      const x =
        (studs[0] ?? 0) * STUD_LDU +
        xLdu +
        (box[o + PLAN_BOX_X_ALONG] ?? 0) -
        (box[o + PLAN_BOX_X_ACROSS] ?? 0);
      const z =
        (studs[1] ?? 0) * STUD_LDU +
        zLdu +
        (box[o + PLAN_BOX_Z_ALONG] ?? 0) +
        (box[o + PLAN_BOX_Z_ACROSS] ?? 0);
      floats[floatAt] = x + (box[o + PLAN_BOX_MIN_X] ?? 0);
      floats[floatAt + 1] = z + (box[o + PLAN_BOX_MIN_Z] ?? 0);
      floats[floatAt + 2] = x + (box[o + PLAN_BOX_MAX_X] ?? 0);
      floats[floatAt + 3] = z + (box[o + PLAN_BOX_MAX_Z] ?? 0);
      floats[floatAt + 4] = xLdu;
      floats[floatAt + 5] = zLdu;
      floatAt += PLAN_PIECE_FLOATS;
    }
  }

  private roomRun(
    count: number,
    pieces: PlanPieceSource,
    regions: ReadonlyArray<PlanRegionContext>,
    turnable: boolean,
  ): Int32Array {
    this.stagePlan(count, pieces, regions, PLAN_ASK_FINDINGS);
    return this.engine().trackRoomRun(turnable);
  }

  carriedRoom(
    count: number,
    pieces: PlanPieceSource,
    regions: ReadonlyArray<PlanRegionContext>,
  ): TrackRoom {
    if (count === 0) return NO_ROOM;
    const found = this.roomRun(count, pieces, regions, true);
    this.lastRoom = trackRoomOf(this.engine(), found, count, this.planSizes, this.lastRoom);
    return this.lastRoom;
  }

  private planBoxOffsets(catalogIndex: number): Float64Array {
    const known = this.planBoxes.get(catalogIndex);
    if (known !== undefined) return known;
    const part = this.pieceByIndex(catalogIndex);
    const frame = part.piece.partFrame;
    const offsets = new Float64Array(16 * PLAN_BOX_FLOATS);
    for (let heading = 0; heading < 16; heading++) {
      const { x: cosTheta, z: sinTheta } = zeta16Direction(heading);
      const f = heading * FOOTPRINT_FLOATS;
      const o = heading * PLAN_BOX_FLOATS;
      offsets[o + PLAN_BOX_X_ALONG] = cosTheta * frame.xLdu;
      offsets[o + PLAN_BOX_X_ACROSS] = sinTheta * frame.zLdu;
      offsets[o + PLAN_BOX_Z_ALONG] = sinTheta * frame.xLdu;
      offsets[o + PLAN_BOX_Z_ACROSS] = cosTheta * frame.zLdu;
      offsets[o + PLAN_BOX_MIN_X] = part.footprints[f] ?? 0;
      offsets[o + PLAN_BOX_MIN_Z] = part.footprints[f + 1] ?? 0;
      offsets[o + PLAN_BOX_MAX_X] = part.footprints[f + 2] ?? 0;
      offsets[o + PLAN_BOX_MAX_Z] = part.footprints[f + 3] ?? 0;
    }
    this.planBoxes.set(catalogIndex, offsets);
    return offsets;
  }

  hasOutline(catalogIndex: number): boolean {
    return this.planEdges.has(catalogIndex);
  }

  outlineAt(catalogIndex: number, pose: Pose16, offset?: RunOffset): TrackOutline {
    const edges = this.planEdges.get(catalogIndex);
    const connectors = this.pieces[catalogIndex]?.connectors;
    if (!edges || !connectors) {
      throw new Error(`track catalog piece ${catalogIndex} has no plan outline`);
    }
    return new TrackOutline(
      edges,
      pose,
      connectors.map((connector) => connector.pose),
      offset,
    );
  }

  writeIssues(delta: PlanDelta): void {
    if (this.graphPending) {
      this.writeRuns(delta);
      return;
    }
    const rows = delta.writeTrackIssues();
    const graph = this.graph;
    const failed = this.markFailedEnds();
    const sidings = this.sidingEndsOfGraph();
    for (let k = 0; k < graph.openEnds.length; k++) {
      const end = graph.openEnds[k] ?? 0;
      if (failed[end] === 1) continue;
      const issue = rows.add(sidings[end] === 1 ? TRACK_SIDING_END : TRACK_OPEN_END, "", "");
      rows.x[issue] = graph.endXLdu[end] ?? 0;
      rows.z[issue] = graph.endZLdu[end] ?? 0;
      this.addEndOwner(rows, issue, graph.endPlacement[end] ?? 0);
    }
    const groups = graph.issues;
    for (let g = 0; g < groups.length; g++) {
      const ends = groups[g]?.ends ?? [];
      const first = ends[0] ?? 0;
      const issue = rows.add(TRACK_UNJOINED_ENDS, "", "");
      rows.x[issue] = graph.endXLdu[first] ?? 0;
      rows.z[issue] = graph.endZLdu[first] ?? 0;
      rows.quantity[issue] = ends.length;
      const second = ends[1];
      if (ends.length === 2 && second !== undefined) {
        const off = normalizeHeading16(
          (graph.endHeading[first] ?? 0) - (graph.endHeading[second] ?? 0) - HALF_TURN_16,
        );
        rows.headingOffset[issue] = Math.min(off, ZETA16_ORDER - off);
      }
      for (let e = 0; e < ends.length; e++) {
        this.addEndOwner(rows, issue, graph.endPlacement[ends[e] ?? 0] ?? 0);
      }
    }
    this.addReversingRows(rows);
    this.addMixedPowerRows(rows);
    const carriers = this.carriers;
    for (let c = 0; c < carriers.length; c++) {
      const carrier = carriers[c];
      if (!carrier) continue;
      this.addPartRows(rows, TRACK_UNVERIFIED, carrier.unverified, carrier.model);
      this.addPartRows(rows, TRACK_UNIDENTIFIED, carrier.unidentified, carrier.model);
    }
    this.addLaidUnverifiedRows(rows);
    this.writeRuns(delta);
  }

  selectBody(pieces: ReadonlyArray<number>, models: ReadonlyArray<number>): boolean {
    const laid = this.layout.count;
    const spans = this.spansRuns(this.rootRuns(laid), pieces, laid);
    const body = spans ? pieces.filter((piece) => piece < laid).toSorted((a, b) => a - b) : NO_BODY;
    const along = spans ? models.toSorted((a, b) => a - b) : NO_BODY;
    if (sameNumbers(body, this.selectedBody) && sameNumbers(along, this.selectedModels)) {
      return false;
    }
    this.selectedBody = body;
    this.selectedModels = along;
    return true;
  }

  writeRunBodies(delta: PlanDelta): void {
    this.writeRuns(delta);
  }

  private writeRuns(delta: PlanDelta): void {
    const laid = this.layout.count;
    const roots = this.rootRuns(laid);
    const runs = delta.writeTrackRuns(laid);
    const spans = this.spansRuns(roots, this.selectedBody, laid);
    if (spans) this.joinBody(roots, laid);
    for (let p = 0; p < laid; p++) runs[p] = roots[p] ?? p;
    this.carriers.forEach((carrier, c) => {
      const run = roots[laid + c] ?? laid;
      if (run < laid) delta.trackRunModels.set(carrier.model.id, run);
    });
    if (!spans) return;
    const scopes = delta.trackRunScopes;
    for (const piece of this.selectedBody) if (piece < laid) scopes[piece] = RUN_SELECTED;
    const body = runs[this.selectedBody[0] ?? 0] ?? 0;
    for (const model of this.selectedModels) delta.trackRunModels.set(model, body);
  }

  private rootRuns(laid: number): Int32Array {
    const { endStart, endPlacement, endPartner, placementCount } = this.graph;
    const nodes = laid + this.carriers.length;
    if (this.runScratch.length < nodes) this.runScratch = new Int32Array(nodes * 2);
    const runs = this.runScratch;
    const nodeOf = (p: number): number => (p < laid ? p : laid + (this.heldCarrier[p - laid] ?? 0));
    for (let node = 0; node < nodes; node++) runs[node] = node;
    for (let p = 0; p < placementCount; p++) {
      const last = endStart[p + 1] ?? 0;
      for (let end = endStart[p] ?? 0; end < last; end++) {
        const partner = endPartner[end] ?? NO_END;
        if (partner !== NO_END) joinRuns(runs, nodeOf(p), nodeOf(endPlacement[partner] ?? p));
      }
    }
    for (let node = 0; node < nodes; node++) runs[node] = runRoot(runs, node);
    return runs;
  }

  private spansRuns(runs: Int32Array, pieces: ReadonlyArray<number>, laid: number): boolean {
    let run = NO_RUN;
    for (const piece of pieces) {
      if (piece >= laid) continue;
      const own = runs[piece] ?? piece;
      if (run === NO_RUN) run = own;
      else if (own !== run) return true;
    }
    return false;
  }

  private joinBody(runs: Int32Array, laid: number): void {
    const nodes = laid + this.carriers.length;
    if (this.bodyMarks.length < nodes) this.bodyMarks = new Uint8Array(nodes * 2);
    const marks = this.bodyMarks;
    marks.fill(0, 0, nodes);
    let body = laid;
    for (const piece of this.selectedBody) {
      if (piece >= laid) continue;
      marks[piece] = 1;
      body = Math.min(body, piece);
    }
    let rest = NO_RUN;
    for (let p = 0; p < nodes; p++) {
      if (marks[p] === 1 || runs[p] !== body) continue;
      if (rest === NO_RUN) rest = p;
      runs[p] = rest;
    }
    for (let p = 0; p < laid; p++) if (marks[p] === 1) runs[p] = body;
  }

  private addReversingRows(rows: TrackIssueRows): void {
    const graph = this.graph;
    const sections = this.reversingSectionsOfGraph();
    for (let s = 0; s < sections.count; s++) {
      const turning = sections.turningEnd[s] ?? 0;
      const issue = rows.add(TRACK_REVERSING, "", "");
      rows.x[issue] = graph.endXLdu[turning] ?? 0;
      rows.z[issue] = graph.endZLdu[turning] ?? 0;
      const first = sections.placementStart[s] ?? 0;
      const last = sections.placementStart[s + 1] ?? 0;
      rows.quantity[issue] = last - first;
      for (let k = first; k < last; k++) {
        this.addEndOwner(rows, issue, sections.placements[k] ?? 0);
      }
    }
  }

  private addMixedPowerRows(rows: TrackIssueRows): void {
    const graph = this.graph;
    const loops = this.mixedPowerLoopsOfGraph();
    for (let s = 0; s < loops.count; s++) {
      const joint = loops.jointEnd[s] ?? 0;
      const issue = rows.add(TRACK_MIXED_POWER, "", "");
      rows.x[issue] = graph.endXLdu[joint] ?? 0;
      rows.z[issue] = graph.endZLdu[joint] ?? 0;
      const last = loops.placementStart[s + 1] ?? 0;
      for (let k = loops.placementStart[s] ?? 0; k < last; k++) {
        this.addEndOwner(rows, issue, loops.placements[k] ?? 0);
      }
    }
  }

  private mixedPowerLoopsOfGraph(): MixedPowerLoops {
    if (this.mixedPowerGraph !== this.graph) {
      this.mixedPowerGraph = this.graph;
      this.mixedPowerLoops = this.mixedPower.find(this.graph, this.railsOfPlacements());
    }
    return this.mixedPowerLoops;
  }

  private railsOfPlacements(): Uint8Array {
    const layout = this.combined;
    if (this.placementRails.length < layout.count) {
      this.placementRails = new Uint8Array(Math.max(layout.count, this.placementRails.length * 2));
    }
    for (let p = 0; p < layout.count; p++) {
      this.placementRails[p] = this.catalogRails[layout.piece(p)] ?? RAILS_UNKNOWN;
    }
    return this.placementRails;
  }

  private sidingEndsOfGraph(): Uint8Array {
    if (this.sidingsGraph !== this.graph) {
      this.sidingsGraph = this.graph;
      this.sidingEnds = this.sidings.find(this.graph);
    }
    return this.sidingEnds;
  }

  private reversingSectionsOfGraph(): ReversingSections {
    if (this.reversingGraph !== this.graph) {
      this.reversingGraph = this.graph;
      this.reversingSections = this.reversing.find(this.graph);
    }
    return this.reversingSections;
  }

  private addLaidUnverifiedRows(rows: TrackIssueRows): void {
    const laid = new Map<number, number[]>();
    for (let p = 0; p < this.layout.count; p++) {
      const catalogIndex = this.layout.piece(p);
      if (this.pieces[catalogIndex]?.status !== "unverified") continue;
      const placements = laid.get(catalogIndex) ?? [];
      placements.push(p);
      laid.set(catalogIndex, placements);
    }
    for (const [catalogIndex, placements] of laid) {
      const piece = this.pieces[catalogIndex];
      if (!piece) continue;
      const issue = rows.add(
        TRACK_LAID_UNVERIFIED,
        piece.part,
        this.displayTitle(piece.part, piece.title),
      );
      rows.quantity[issue] = placements.length;
      for (const placement of placements) this.addEndOwner(rows, issue, placement);
    }
  }

  private addPartRows(
    rows: TrackIssueRows,
    kind: number,
    parts: ReadonlyArray<TrackPartCount>,
    model: TrackOwner,
  ): void {
    for (let k = 0; k < parts.length; k++) {
      const counted = parts[k];
      const piece = counted ? this.pieces[counted.catalogIndex] : undefined;
      if (!counted || !piece) throw new RangeError(`track part ${k} is not in the catalog`);
      const issue = rows.add(kind, piece.part, this.displayTitle(piece.part, piece.title));
      rows.quantity[issue] = counted.count;
      this.addModelOwner(rows, issue, model);
    }
  }

  private markFailedEnds(): Uint8Array {
    const graph = this.graph;
    if (this.failedEnds.length < graph.endCount) this.failedEnds = new Uint8Array(graph.endCount);
    const failed = this.failedEnds;
    failed.fill(0, 0, graph.endCount);
    const groups = graph.issues;
    for (let g = 0; g < groups.length; g++) {
      const ends = groups[g]?.ends ?? [];
      for (let e = 0; e < ends.length; e++) failed[ends[e] ?? 0] = 1;
    }
    return failed;
  }

  private addEndOwner(rows: TrackIssueRows, issue: number, placement: number): void {
    const laid = this.layout.count;
    if (placement >= laid) {
      const carrier = this.carrierAt(placement);
      if (!carrier) throw new RangeError(`held track piece ${placement - laid} has no carrier`);
      this.addModelOwner(rows, issue, carrier);
      return;
    }
    if (this.ownsLaidPiece(rows, issue, placement)) return;
    const { piece } = this.pieceByIndex(this.layout.piece(placement));
    const owner = rows.addOwner(
      issue,
      LABEL_NUMBERED,
      this.displayTitle(piece.part, piece.title),
      placement,
      this.layout.layer(placement),
    );
    rows.ownerChunkKey[owner] = this.pieceKeys[placement] ?? 0;
    rows.ownerLabelA[owner] = placement + 1;
    rows.ownerLabelB[owner] = 0;
    rows.setOwnerBox(owner, this.pieceBoxes, placement * PIECE_BOX_FLOATS);
  }

  private addModelOwner(rows: TrackIssueRows, issue: number, model: TrackOwner): void {
    const { handle, placeable, box } = model;
    if (this.ownsModel(rows, issue, handle)) return;
    const named = handle.name;
    const owner = rows.addOwner(
      issue,
      named === null ? LABEL_AT : LABEL_NAMED,
      placeable.label,
      handle.slot,
      this.carrierLayer(model),
    );
    if (named !== null) rows.ownerLabelBase[owner] = named;
    rows.ownerChunkKey[owner] = handle.chunkKey;
    rows.ownerLabelA[owner] = handle.x;
    rows.ownerLabelB[owner] = handle.z;
    const scratch = this.ownerBox;
    scratch[0] = box.minX;
    scratch[1] = box.minY;
    scratch[2] = box.minZ;
    scratch[3] = box.maxX;
    scratch[4] = box.maxY;
    scratch[5] = box.maxZ;
    rows.setOwnerBox(owner, scratch, 0);
  }

  private ownsLaidPiece(rows: TrackIssueRows, issue: number, placement: number): boolean {
    const last = rows.ownerStart[issue + 1] ?? 0;
    for (let owner = rows.ownerStart[issue] ?? 0; owner < last; owner++) {
      if (
        rows.ownerSlot[owner] === placement &&
        rows.ownerChunkKey[owner] === this.pieceKeys[placement]
      ) {
        return true;
      }
    }
    return false;
  }

  private ownsModel(rows: TrackIssueRows, issue: number, handle: TrackOwner["handle"]): boolean {
    const last = rows.ownerStart[issue + 1] ?? 0;
    for (let owner = rows.ownerStart[issue] ?? 0; owner < last; owner++) {
      if (rows.ownerSlot[owner] === handle.slot && rows.ownerChunkKey[owner] === handle.chunkKey) {
        return true;
      }
    }
    return false;
  }

  laidPoses(): LaidTrackPose[] {
    const laid: LaidTrackPose[] = [];
    for (let index = 0; index < this.layout.count; index++) {
      const placed = this.placedAt(index);
      const { part } = placed;
      const [low, high] = part.def.connectors;
      laid.push({
        partId: part.piece.part,
        color: this.layout.color(index) ?? this.colors.codeAt(part.color),
        layer: this.layout.layer(index),
        pose: placed.placement,
        frame: [part.piece.partFrame.xLdu, part.piece.partFrame.zLdu],
        frameHalfSteps: part.piece.partFrame.headingHalfSteps,
        y: part.yLdu + placed.yPlates * PLATE_LDU,
        shear: placed.rise === 0 || !low || !high ? null : { low, high, risePlates: placed.rise },
      });
    }
    return laid;
  }

  records(): TrackRecordV2[] {
    const records: TrackRecordV2[] = [];
    for (let index = 0; index < this.layout.count; index++) {
      const placed = this.placedAt(index);
      const layer = this.layout.layer(index);
      const group = this.layout.group(index);
      const color = this.layout.color(index);
      const frame = this.layout.frame(index);
      records.push({
        ...(frame.id === WORLD_TRACK_FRAME.id
          ? {}
          : { runFrame: { xLdu: frame.xLdu, zLdu: frame.zLdu } }),
        index,
        ref: placed.part.piece.id,
        heading: placed.placement.heading,
        position: encodeTrackPosition(placed.placement.position),
        yPlates: placed.yPlates,
        ...(placed.rise === 0 ? {} : { rise: placed.rise }),
        ...(layer === BASE_LAYER_ID ? {} : { layer }),
        ...(group === null ? {} : { group }),
        ...(color === null ? {} : { color }),
        ...this.ownerTag(index),
      });
    }
    return records;
  }

  restore(records: ReadonlyArray<TrackRecordV2>): Decoded<ReadonlyArray<number>> {
    if (this.layout.count > 0) {
      return {
        ok: false,
        issues: [{ path: "track", message: "can only be restored into an empty drawing" }],
      };
    }
    const lay = this.laidPieces(records);
    return lay.ok ? { ok: true, value: this.applyTrack({ lift: [], lay: lay.value }) } : lay;
  }

  laidPieces(records: ReadonlyArray<TrackRecordV2>): Decoded<ReadonlyArray<TrackPieceAt>> {
    const issues: Issue[] = [];
    records.forEach((record, position) => {
      if (record.index !== position) {
        issues.push({ path: `track ${record.index}`, message: `is out of order at ${position}` });
      }
      if (this.pieceByRef(record.ref) === undefined) {
        issues.push({
          path: `track ${record.index}`,
          message: `"${record.ref}" isn't a placeable track piece`,
        });
      }
      const rise = record.rise ?? 0;
      if (!isLatticePose(0, 0, record.yPlates + rise)) {
        issues.push({
          path: `track ${record.index}`,
          message: `rises to ${record.yPlates + rise} plates, outside the int16 plate range`,
        });
      }
      const ends = this.pieceByRef(record.ref)?.def.connectors.length ?? 0;
      if (rise !== 0 && ends !== RAMP_CONNECTORS) {
        issues.push({
          path: `track ${record.index}`,
          message: `"${record.ref}" has ${ends} ends, so it can't ramp`,
        });
      }
      const part = this.pieceByRef(record.ref);
      if (record.color !== undefined && part && !this.madeIn(part, record.color)) {
        issues.push({
          path: `track ${record.index}`,
          message: `"${record.ref}" isn't made in LDraw colour ${record.color}`,
        });
      }
    });
    if (issues.length > 0) return { ok: false, issues };
    const lay = records.flatMap((record, index) => {
      const part = this.pieceByRef(record.ref);
      if (!part) return [];
      const pose = pose16(decodeTrackPosition(record.position), record.heading);
      const rise = record.rise ?? 0;
      const layer = record.layer ?? BASE_LAYER_ID;
      const group = record.group ?? null;
      const color =
        record.color === undefined || record.color === this.colors.codeAt(part.color)
          ? null
          : record.color;
      return [
        {
          index,
          piece: part.catalogIndex,
          pose,
          yPlates: record.yPlates,
          rise,
          layer,
          group,
          color,
          ...(record.runFrame === undefined ? {} : { frame: this.runFrame(record.runFrame) }),
          ...(record.owner === undefined ? {} : { owner: record.owner }),
        },
      ];
    });
    return { ok: true, value: lay };
  }

  private madeIn(part: KitPart, color: number): boolean {
    if (this.brushList.length === 0) return this.colors.nameOfCode(color) !== null;
    return this.brushList.some(
      (brush) => brush.color === color && brush.pieces.includes(part.catalogIndex),
    );
  }

  movedPieceId(ref: string): string | null {
    return this.byPieceId.has(ref) ? null : (this.movedPieceIds.get(ref) ?? null);
  }

  pieceOutline(ref: string): {
    readonly piece: string;
    readonly ownColor: number | null;
    readonly outline: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  } | null {
    const part = this.pieceByRef(ref);
    const shape = part && this.crossingShapes.get(part.catalogIndex);
    return part && shape
      ? {
          piece: part.piece.id,
          ownColor: this.colors.codeAt(part.color) ?? null,
          outline: shape.planOutline,
        }
      : null;
  }

  writeLaidFootprints(columns: FootprintColumns, items: FootprintItems, unitsPerLdu: number): void {
    const layout = this.layout;
    for (let index = 0; index < layout.count; index++) {
      const catalogIndex = layout.piece(index);
      const part = this.byCatalogIndex.get(catalogIndex);
      const shape = this.crossingShapes.get(catalogIndex);
      if (!part || !shape) continue;
      const pose = this.placements.at(index).pose;
      columns.field(
        items.laid(catalogIndex, part.piece.id, layout.color(index)),
        pose.position,
        pose.heading,
        layout.yPlates(index),
        layout.rise(index),
        unitsPerLdu,
        shape.planOutline,
      );
    }
  }

  laysPiece(ref: string): boolean {
    return this.pieceByRef(ref) !== undefined;
  }

  private pieceByRef(ref: string): KitPart | undefined {
    return this.byPieceId.get(ref) ?? this.byPieceId.get(this.movedPieceIds.get(ref) ?? ref);
  }

  thirdPartyIssues(records: ReadonlyArray<TrackRecordV2>): ReadonlyArray<Issue> {
    const laid = records.flatMap((record): ReadonlyArray<UnallowedPiece> => {
      const piece = this.pieceByRef(record.ref)?.piece;
      return piece?.thirdParty
        ? [{ label: this.displayTitle(piece.part, piece.title), vendor: piece.thirdParty.vendor }]
        : [];
    });
    return laid.length === 0 ? [] : [{ path: "track", message: thirdPartyPiecesReason(laid) }];
  }

  unallowedThirdParty(records: ReadonlyArray<TrackRecordV2>): Issue | null {
    const laid = records.flatMap((record): ReadonlyArray<UnallowedPiece> => {
      const piece = this.byPieceId.get(record.ref)?.piece;
      return piece?.thirdParty
        ? [
            {
              label: `${this.displayTitle(piece.part, piece.title)} #${record.index + 1}`,
              vendor: piece.thirdParty.vendor,
            },
          ]
        : [];
    });
    return laid.length === 0
      ? null
      : { path: MANIFEST_FILE, message: unallowedThirdPartyText(laid) };
  }

  laidThirdParty(): number {
    let laid = 0;
    for (let p = 0; p < this.layout.count; p++) {
      if (this.pieces[this.layout.piece(p)]?.thirdParty) laid++;
    }
    return laid;
  }

  chunkKeys(): ReadonlyArray<number> {
    return [...this.chunkMembers.keys()];
  }

  chunkInstances(key: number, visibility: Pick<LayerTable, "isHidden">): ChunkInstances | null {
    const members = this.chunkMembers
      .get(key)
      ?.filter((member) => !visibility.isHidden(this.layout.layer(member)));
    if (!members || members.length === 0) return null;
    const centre = partCentre(this.placedAt(members[0] ?? 0));
    const originX = chunkOf(centre.x) * CHUNK_LDU;
    const originZ = chunkOf(centre.z) * CHUNK_LDU;
    const count = members.length;
    const partIndex = new Uint16Array(count);
    const colorIndex = new Uint16Array(count);
    const matrices = new Float32Array(count * INSTANCE_MATRIX_FLOATS);
    members.forEach((member, i) => {
      const piece = this.placedAt(member);
      partIndex[i] = piece.part.partIndex;
      const painted = this.paint.indexOf(this.owners.owner(member), this.layout.group(member));
      colorIndex[i] =
        painted === UNPAINTED_INDEX
          ? this.colorIndexOf(piece.part, this.layout.color(member))
          : painted;
      writeMatrix(
        matrices,
        i,
        piece.placement,
        piece.part.piece.partFrame,
        piece.part.yLdu + piece.yPlates * PLATE_LDU,
        originX - (piece.frame?.xLdu ?? 0),
        originZ - (piece.frame?.zLdu ?? 0),
        rampShear(piece),
      );
    });
    const base: ChunkPartInstances = { originX, originZ, count, partIndex, colorIndex, matrices };
    const chunk = withStuds(base, this.parts, this.colors);
    const studOwners = new Uint32Array(chunk.studs.count);
    let stud = 0;
    for (let i = 0; i < count; i++) {
      const part = partIndex[i] ?? 0;
      const studs = this.parts[part]?.studPrimitiveIndex.length ?? 0;
      studOwners.fill(
        (STUD_OF_UNOWNED_PART | part) >>> 0,
        stud,
        Math.min(stud + studs, studOwners.length),
      );
      stud += studs;
    }
    return { ...chunk, studOwners };
  }
}
