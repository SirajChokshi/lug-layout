import type { TilingCover } from "../layout-kernel.ts";
import {
  CANDIDATE_WORDS,
  NETWORK_SEAT_WORDS,
  SCREEN_FLOATS,
  ENVELOPE_SEGMENT_FLOATS,
  FootprintColumns,
  VersionChanges,
  TILE_ALIGN_OUT_WORDS,
  FOOTPRINT_SEGMENT_FLOATS,
  type BoundsGrowth,
  CONNECTOR_WORDS,
  LAYOUT_PROTOCOL,
  MODEL_BOXES,
  ModelJobs,
  stageModelTable,
  stageModelVolumes,
  stageStudSolids,
  type KernelShapes,
  SUPPORT_QUERY_WORDS,
  SUPPORT_QUERY_WORK_LEFT,
  CLEAR_QUERY_BLOCKER,
  type ClosureAhead,
  type ClosureAheadAnswer,
  COVER_LOAD_SEAMS,
  COVER_SEAMS,
  UNKNOWN_COVER_SET,
  CLEAR_QUERY_WORDS,
  type KernelClearance,
  type KernelClosureStatus,
  KernelSeam,
  type KernelProposals,
  type KernelZetaPose,
  type LayoutKernel,
  type TableCover,
  type KernelKit,
  type KernelSeamFrame,
  type KernelTableSeam,
  type KernelOuterLoop,
  type KernelLaidEnds,
  type KernelModelAt,
  type KernelBranchAim,
  type KernelBranchSide,
  type KernelStrokeLines,
  type KernelLaidRuns,
  type KernelBeside,
  type KernelSwap,
  type KernelPlanOutline,
  type KernelPlanRegion,
  PLAN_PIECE_WORDS,
  PLAN_PIECE_FLOATS,
  type KernelEndRail,
  type KernelHeldBlueprint,
  type KernelDescent,
  type ModelJob,
  type NetworkAmongEnd,
  type SnapAim,
} from "../layout-kernel.ts";
import { PLATE_LDU, STUD_LDU, type Zeta16 } from "@brr/math";
import {
  TRACK_DRAG_CLEAR,
  TRACK_DRAG_COVERS,
  TRACK_DRAG_DONE,
  TRACK_DRAG_PROJECT,
  TRACK_DRAG_SHORT_CROSSING_APPROACH,
  TRACK_DRAG_STUDLESS,
  TRACK_DRAG_SUPPORT,
} from "../kernel-track-drag.ts";
import type { PartSolid, StudSolid } from "../solid-contact.ts";
import type { NetworkEndRef, NetworkMember } from "../track/track-network.ts";
import {
  KernelRoadWorld,
  type RoadFitCounts,
  type RoadMeetingRows,
  RoadSnaps,
} from "../kernel-roads.ts";
import type { RoadCellVolumes } from "../layout-kernel.ts";
import { RefillTiles } from "../kernel-roads.ts";
import type { RoadPlacement, RoadSurface } from "../road-joins.ts";
import type { CarriedModel, KernelHoleWorld } from "./kernel-hole-world.ts";
import { KernelLifts } from "./kernel-lifts.ts";
import {
  KernelSearchWorld,
  KernelShapesTable,
  SETTLED_AT_ONCE,
  type BodyFacts,
  modelFaces,
  modelMatrices,
  placementChoice,
  type WorldBody,
  type WorldModel,
} from "./kernel-search-world.ts";
import type { PlacementChoice, TableColumns } from "./kernel-search-world.ts";
import {
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  EDIT_CHECK_OPS,
  TRACK_ENGINE,
  HELD_MODELS,
  readValue,
  readFloatsInto,
  readIntsInto,
  valueLength,
  writeValue,
  CONNECTOR_KIND_NAMES,
  SNAP_LATTICE_NAMES,
  SOLID_MATRIX_WORDS,
  type ClosureCall,
  type EngineCall,
  type EditorAnswer,
  type SlantedOpening,
  type ConnectorCall,
  type EnvelopeCall,
  type EnvelopeReply,
  type RoadCall,
  type LayoutAskOp,
  type LayoutEditOp,
  type LayoutFacts,
  type LayoutReply,
  type LayoutRequest,
  type ShapeDefinitions,
  HOVER_FOLLOW,
  HOVER_REPLY,
  type StagedBody,
  type StagedModel,
} from "./layout-protocol.ts";
import { OutlineLists, KNOWN_OUTLINE, type SharedOutline } from "./shared-outlines.ts";
import { ABSENT, IdList, IdSets, LayoutCursor, LayoutWords } from "./layout-words.ts";
import { TrackQuestionReader } from "./track-questions.ts";
import type { LatticePose } from "../connect/candidate-poses.ts";

export type LayoutReplier = (reply: LayoutReply, transfer?: ArrayBuffer[]) => void;

const COVER_LOAD = 0;
const COVER_PIECES = 1;
const COVER_HEADER = 5;
const COVER_ROOM_FLOATS = 8;
const NO_IDS: ReadonlySet<number> = new Set();
const NO_MOVING = -1;
const NO_CARRIED = -1;
const HOVER_LIFT = 1;
const HOVER_TURN = 2;
const HOVER_HOLES = 4;
const EVERY_TURN = 4;
const NEXT_TURN = 1;
const HOVER_RESTING = 8;
const BATCH_ARGS_WORDS = 64;
const BATCH_EDIT_HEAD = 3;
const BATCH_ASK_HEAD = 4;
const STALE_WALK = -1;
const HOVER_CACHE_LIMIT = 256;
const HOVER_CACHED: ReadonlySet<number> = new Set([
  LAYOUT_ASK.check,
  LAYOUT_ASK.accepts,
  LAYOUT_ASK.standsLifting,
  LAYOUT_ASK.evaluate,
  LAYOUT_ASK.restingOn,
  LAYOUT_ASK.stranded,
  LAYOUT_ASK.roadLift,
]);
const HOVER_CACHE_KEPT: ReadonlySet<number> = new Set([
  ...HOVER_CACHED,
  LAYOUT_ASK.aim,
  LAYOUT_ASK.groupCheck,
  LAYOUT_ASK.groupAccepts,
  LAYOUT_ASK.groupEvaluate,
  LAYOUT_ASK.editCheck,
  LAYOUT_ASK.networkAmong,
  LAYOUT_ASK.networkRefs,
]);
const READ_ONLY_ENGINE: ReadonlySet<string> = new Set([
  "studdedRest",
  "ladder",
  "heldBy",
  "recheckNeighbours",
  "slantedJoints",
  "boxSeat",
  "unseatableWarm",
  "unseatableOwner",
  "tileAlign",
  "bodyBuild",
  "shapeMate",
  "planCoverage",
  "runFrameJudge",
  "upperParts",
  "verticalGaps",
  "crossingCheck",
  "playObstacles",
  "modelBuild",
  "boundsGrow",
]);

function hoverCacheKey(op: number, args: Float64Array, count: number): string {
  return `${op}:${args.subarray(0, count).join(",")}`;
}
const HEARTBEAT_MS = 250;
const BODY_CONNECTOR_WORDS = 6;
const BODY_SHAPE_AT = 5;
const HOVER_HEADER = new Float64Array(3);
const NO_TRANSFER: ArrayBuffer[] = [];
const NO_BUDGET = -1;
const ZETA_WORDS = 8;
const PART_BOX_INTS = 6;
const ROAD_FIT = 0;
const EVERY_ROAD_CELL = 2 ** 31 - 1;
const ROAD_CLEAN_FIT = 1;
const ROAD_ROWS = 64;
const LIVE_VIEW = 0;
const FOOTPRINT_WORDS = 5;
const STEP_WORDS = 2;
export const ROAD_SIDES = ["minX", "maxX", "minZ", "maxZ"] as const;
export const ROAD_STATUSES = ["joined", "open", "flush", "mismatch"] as const;
const NO_RUN: ReadonlyArray<number> = [];
const FORGOTTEN_CHECK = 0;
const FOLLOW_UNITS_PER_CALL = 1;
const FOLLOW_MS = 4;
const NO_SEGMENTS = new Float64Array(0);
const NO_ROUTES = new Uint32Array(0);
const BOX_SEAT_ANSWER_WORDS = 7;
const CLEAR_VERDICT: KernelClearance = { kind: "clear" };
const CANCELLED_VERDICT: KernelClearance = { kind: "cancelled" };

interface MutableWindow {
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  cells: number;
  plates: number;
  turns: number;
  radiusLdu: number;
  firstTurn: number;
}

interface CarriedGroup {
  readonly anchor: CarriedModel;
  readonly members: ReadonlyArray<CarriedModel>;
}

interface Walk {
  id: number;
  ticket: number;
  readonly withdrawn: Set<number>;
  readonly laid: Set<number>;
  carried: CarriedGroup | null;
  readonly out: PlacementChoice;
}

interface MutableShapes {
  readonly caps: number[];
  readonly slides: boolean[];
  readonly sectionCounts: number[];
  readonly codes: number[];
  readonly sizes: number[];
  readonly lengths: number[];
  readonly groups: string[];
  readonly twinRoles: number[];
  readonly twinLeads: number[];
  readonly twinReaches: number[];
  readonly twinFamilies: string[];
}

function emptyShapes(): MutableShapes {
  return {
    caps: [],
    slides: [],
    sectionCounts: [],
    codes: [],
    sizes: [],
    lengths: [],
    groups: [],
    twinRoles: [],
    twinLeads: [],
    twinReaches: [],
    twinFamilies: [],
  };
}

function freshPose(): { x: number; z: number; yPlates: number; rot: number } {
  return { x: 0, z: 0, yPlates: 0, rot: 0 };
}

const CARRIED_MODEL_WORDS = 5;

function carriedWordCount(args: Float64Array, at: number): number {
  const members = args[at] ?? NO_CARRIED;
  return members < 0 ? 1 : 1 + CARRIED_MODEL_WORDS * (members + 1);
}

interface DragJob {
  readonly handle: number;
  readonly op: number;
  step: number;
  status: number;
  out: Int32Array;
  outLength: number;
  answers: number;
  readonly history: Int32Array[];
}

const DRAG_OUT_FLOOR = 64;
const TRACK_DRAG_PROJECT_WORDS = 6;
const TRACK_DRAG_SHORT_CROSSING_APPROACH_WORDS = 6;

class TrackEngineHost {
  private readonly kits = new Map<number, number>();
  private readonly clearances = new Map<number, number>();
  private readonly outlines = new Map<number, SharedOutline>();
  private readonly outlineLists = new OutlineLists(({ number }) => {
    this.outlines.delete(number);
  });
  private readonly jobs = new Map<number, DragJob>();
  private readonly seamStart = { position: new Float64Array(8), heading: 0 };
  private readonly seamGoal = { position: new Float64Array(8), heading: 0 };
  private readonly seamOffset = { xLdu: 0, zLdu: 0 };

  private readSeamPose(
    cursor: LayoutCursor,
    into: { position: Float64Array; heading: number },
  ): void {
    for (let k = 0; k < 8; k++) into.position[k] = cursor.next();
    into.heading = cursor.next();
  }

  private readonly inputWords: Float64Array[] = [];
  private readonly inputCounts = new Int32Array(27);
  private readonly inputValues: unknown[] = [];

  private readCached(slot: number, cursor: LayoutCursor): unknown {
    const length = valueLength(cursor);
    let kept = this.inputWords[slot];
    if (kept !== undefined && this.inputCounts[slot] === length) {
      let same = true;
      for (let k = 0; k < length; k++) {
        if (!Object.is(kept[k], cursor.peek(k))) {
          same = false;
          break;
        }
      }
      if (same) {
        cursor.at += length;
        return this.inputValues[slot];
      }
    }
    if (kept === undefined || kept.length < length) {
      kept = new Float64Array(Math.max(length, 8) * 2);
      this.inputWords[slot] = kept;
    }
    for (let k = 0; k < length; k++) kept[k] = cursor.peek(k);
    this.inputCounts[slot] = length;
    const value = readValue(cursor);
    this.inputValues[slot] = value;
    return value;
  }

  private scratchWords = new Uint32Array(64);
  private scratchFloats = new Float64Array(64);
  private scratchSkips = new Int32Array(16);
  private readonly skipList = { ids: new Int32Array(0), length: 0 };
  private scratchOut = new Int32Array(DRAG_OUT_FLOOR);
  private readonly fit = {
    along: 0,
    aside: 0,
    rise: 0,
    turn: 0,
    quarter: 0,
    skewed: false,
    fitted: false,
    fit: { x: 0, z: 0, plates: 0, rot: 0 },
  };

  constructor(private readonly kernel: LayoutKernel) {}

  kit(id: number): number {
    return id === 0 ? 0 : (this.kits.get(id) ?? id);
  }

  clearance(id: number): number {
    return id === 0 ? 0 : (this.clearances.get(id) ?? id);
  }

  private readOutline(cursor: LayoutCursor): SharedOutline {
    const number = cursor.next();
    if (cursor.peek(0) === KNOWN_OUTLINE) {
      cursor.next();
      const known = this.outlines.get(number);
      if (!known) throw new RangeError(`the page never sent track outline ${number}`);
      return known;
    }
    const points = new Float64Array(cursor.peek(1));
    readFloatsInto(cursor, points);
    const outline = { number, points, uses: 0 };
    this.outlines.set(number, outline);
    return outline;
  }

  private dragOut(length: number): Int32Array {
    const ints = this.kernel.trackDragInts();
    const start = this.kernel.trackDragStart();
    if (this.scratchOut.length < length) this.scratchOut = new Int32Array(length * 2);
    const out = this.scratchOut;
    for (let k = 0; k < length; k++) out[k] = ints[start + k] ?? 0;
    this.scratchOutLength = length;
    return out;
  }

  private scratchOutLength = 0;

  private dragStepLength(op: number, status: number): number {
    switch (status) {
      case TRACK_DRAG_CLEAR:
        return 7;
      case TRACK_DRAG_SUPPORT:
        return 18;
      case TRACK_DRAG_DONE: {
        if (op === TRACK_DRAG_STUDLESS) return 2;
        const frames = this.kernel.trackDragInts()[this.kernel.trackDragStart()] ?? 0;
        return 4 + frames + 2 * (frames + 1);
      }
      default:
        return 0;
    }
  }

  private readScratchWords(cursor: LayoutCursor): number {
    const length = cursor.peek(1);
    if (this.scratchWords.length < length) this.scratchWords = new Uint32Array(length * 2);
    return readIntsInto(cursor, this.scratchWords);
  }

  private readScratchFloats(cursor: LayoutCursor): number {
    const length = cursor.peek(1);
    if (this.scratchFloats.length < length) this.scratchFloats = new Float64Array(length * 2);
    return readFloatsInto(cursor, this.scratchFloats);
  }

  edit(cursor: LayoutCursor): void {
    const op = cursor.next();
    const kernel = this.kernel;
    switch (op) {
      case TRACK_ENGINE.reset:
        for (const handle of this.kits.values()) kernel.trackKitDrop(handle);
        for (const handle of this.clearances.values()) kernel.clearanceDrop(handle);
        for (const job of this.jobs.values()) kernel.closureDrop(job.handle);
        this.kits.clear();
        this.clearances.clear();
        this.outlineLists.clear();
        this.jobs.clear();
        if (this.heldModelsUsed) kernel.trackHeldModels(HELD_MODELS.clear, this.scratchFloats, 0);
        this.heldModelsUsed = false;
        return;
      case TRACK_ENGINE.heldModels: {
        const held = cursor.next();
        this.heldModelsUsed = true;
        const length = this.heldModelsInput(cursor);
        kernel.trackHeldModels(held, this.scratchFloats, length);
        return;
      }
      case TRACK_ENGINE.kitNew: {
        const id = cursor.next();
        const known = this.kits.get(id);
        if (known !== undefined) kernel.trackKitDrop(known);
        this.kits.set(id, kernel.trackKitNew(this.readCached(1, cursor) as KernelKit));
        return;
      }
      case TRACK_ENGINE.kitDrop: {
        const id = cursor.next();
        const known = this.kits.get(id);
        if (known !== undefined) kernel.trackKitDrop(known);
        this.kits.delete(id);
        return;
      }
      case TRACK_ENGINE.clearanceNew: {
        const id = cursor.next();
        if (!this.clearances.has(id)) this.clearances.set(id, kernel.clearanceNew());
        this.outlineLists.open(id);
        return;
      }
      case TRACK_ENGINE.clearanceDrop: {
        const id = cursor.next();
        const known = this.clearances.get(id);
        if (known !== undefined) kernel.clearanceDrop(known);
        this.clearances.delete(id);
        this.outlineLists.drop(id);
        return;
      }
      case TRACK_ENGINE.clearanceTruncate: {
        const id = cursor.next();
        const count = cursor.next();
        kernel.clearanceTruncate(this.clearance(id), count);
        this.outlineLists.truncate(id, count);
        return;
      }
      case TRACK_ENGINE.clearanceAdd: {
        const id = cursor.next();
        const handle = this.clearance(id);
        for (let left = cursor.next(); left > 0; left--) {
          const outline = this.readOutline(cursor);
          kernel.trackClearanceAppend(handle, outline.points);
          this.outlineLists.add(id, outline);
        }
        return;
      }
      case TRACK_ENGINE.seamKitNew: {
        const id = cursor.next();
        kernel.trackSeamKitNew(this.kit(id), this.readCached(2, cursor) as KernelSeamFrame[]);
        return;
      }
      case TRACK_ENGINE.seamsSet:
        kernel.trackSeamsSet(this.readCached(3, cursor) as KernelTableSeam[]);
        return;
      case TRACK_ENGINE.outerLoop:
        kernel.trackOuterLoop(this.readCached(4, cursor) as KernelOuterLoop);
        return;
      case TRACK_ENGINE.insertionsPrepare: {
        const [laid, fits] = this.readCached(5, cursor) as readonly [
          KernelLaidEnds[],
          Uint32Array | undefined,
        ];
        if (!fits) {
          kernel.trackInsertionsPrepare(laid);
          return;
        }
        const starts = new Uint32Array(laid.length);
        let at = 0;
        laid.forEach((placement, p) => {
          starts[p] = at;
          at += placement.ends.length * 2;
        });
        kernel.trackInsertionsPrepare(laid, (p, connector, out) => {
          const placement = laid[p];
          if (!placement) return;
          for (let k = 0; k < placement.ends.length; k++) {
            if ((placement.connectors?.[k] ?? k) === connector) {
              const from = (starts[p] ?? 0) + k * 2;
              out[0] = fits[from] ?? 0;
              out[1] = fits[from + 1] ?? 0;
              return;
            }
          }
        });
        return;
      }
      case TRACK_ENGINE.dragBegin: {
        const id = cursor.next();
        const known = this.jobs.get(id);
        if (known) kernel.closureDrop(known.handle);
        const dragOp = cursor.peek(0);
        const handle = this.drag(cursor);
        this.jobs.set(id, {
          handle,
          op: dragOp,
          step: 0,
          status: 0,
          out: new Int32Array(0),
          outLength: 0,
          answers: 0,
          history: [],
        });
        return;
      }
      case TRACK_ENGINE.dragDrop: {
        const id = cursor.next();
        const job = this.jobs.get(id);
        if (job) kernel.closureDrop(job.handle);
        this.jobs.delete(id);
        return;
      }
      case TRACK_ENGINE.dragAnswer: {
        const job = this.jobs.get(cursor.next());
        const index = cursor.next();
        const supported = cursor.next() === 1;
        const length = cursor.peek(1);
        if (this.scratchSkips.length < length) this.scratchSkips = new Int32Array(length * 2);
        readIntsInto(cursor, this.scratchSkips);
        if (!job || index <= job.answers) return;
        job.answers = index;
        const skips = this.skipList;
        skips.ids = this.scratchSkips;
        skips.length = length;
        kernel.closureAnswer(job.handle, supported, skips);
        return;
      }
      case TRACK_ENGINE.dragCall:
        this.drag(cursor);
        return;
      default:
        throw new RangeError(`unknown track engine edit ${op}`);
    }
  }

  private heldModelsUsed = false;

  private heldModelsInput(cursor: LayoutCursor): number {
    const length = this.readScratchFloats(cursor);
    const handles = cursor.next();
    for (let k = 0; k < handles; k++) {
      const at = cursor.next();
      this.scratchFloats[at] = this.clearance(this.scratchFloats[at] ?? 0);
    }
    return length;
  }

  heldModels(cursor: LayoutCursor, words: LayoutWords): void {
    const length = this.heldModelsInput(cursor);
    const answer = this.kernel.trackHeldModels(HELD_MODELS.check, this.scratchFloats, length);
    words.list(answer);
  }

  private drag(cursor: LayoutCursor): number {
    const op = cursor.next();
    const kit = this.kit(cursor.next());
    const clearance = this.clearance(cursor.next());
    const tops = this.clearance(cursor.next());
    const startHeading = cursor.next();
    const finalHeading = cursor.next();
    const startOwner = cursor.next();
    const goalOwner = cursor.next();
    const wordCount = this.readScratchWords(cursor);
    const floatCount = this.readScratchFloats(cursor);
    return this.kernel.trackDrag(
      op,
      kit,
      clearance,
      tops,
      startHeading,
      finalHeading,
      startOwner,
      goalOwner,
      this.scratchWords,
      wordCount,
      this.scratchFloats,
      floatCount,
    );
  }

  private writeOut(words: LayoutWords, status: number, out: Int32Array): void {
    words.push(status);
    const length = this.scratchOutLength;
    words.push(length);
    for (let k = 0; k < length; k++) words.push(out[k] ?? 0);
  }

  private plan(cursor: LayoutCursor): void {
    const outlines = this.readCached(6, cursor) as (KernelPlanOutline | undefined)[];
    const outlineCount = cursor.next();
    const pieceCount = cursor.next();
    const regions = this.readCached(7, cursor) as KernelPlanRegion[];
    const ask = cursor.next();
    const pieceWords = this.readCached(8, cursor) as Uint32Array;
    const pieceFloats = this.readCached(9, cursor) as Float64Array;
    const kernel = this.kernel;
    const wordCount = pieceCount * PLAN_PIECE_WORDS;
    const floatCount = pieceCount * PLAN_PIECE_FLOATS;
    const extraWords = pieceWords.length - wordCount;
    const extraFloats = pieceFloats.length - floatCount;
    kernel.trackPlanOpen(outlines, outlineCount, pieceCount, regions, ask, extraWords, extraFloats);
    kernel.trackPlanWords.set(pieceWords.subarray(0, wordCount), kernel.trackPlanPieceWord);
    kernel.trackPlanFloats.set(pieceFloats.subarray(0, floatCount), kernel.trackPlanPieceFloat);
    if (extraWords > 0)
      kernel.trackPlanWords.set(pieceWords.subarray(wordCount), kernel.trackPlanTailWord);
    if (extraFloats > 0)
      kernel.trackPlanFloats.set(pieceFloats.subarray(floatCount), kernel.trackPlanTailFloat);
  }

  private writeInts(words: LayoutWords, values: Int32Array): void {
    words.push(values.length);
    for (let k = 0; k < values.length; k++) words.push(values[k] ?? 0);
  }

  ask(cursor: LayoutCursor, words: LayoutWords): void {
    const op = cursor.next();
    cursor.next();
    const kernel = this.kernel;
    switch (op) {
      case TRACK_ENGINE.endFit: {
        const model = this.readCached(10, cursor) as KernelModelAt;
        const local = this.readCached(11, cursor) as KernelZetaPose;
        const localPlates = cursor.next();
        const open = this.readCached(12, cursor) as KernelZetaPose;
        const openPlates = cursor.next();
        const found = kernel.trackEndFit(model, local, localPlates, open, openPlates, this.fit);
        words.push(found ? 1 : 0);
        if (found) writeValue(words, this.fit);
        return;
      }
      case TRACK_ENGINE.branchEnd: {
        const branched = cursor.next() === 1;
        const aim = this.readCached(13, cursor) as KernelBranchAim;
        words.push(kernel.trackBranchEnd(branched, aim, cursor.next() === 1) ? 1 : 0);
        return;
      }
      case TRACK_ENGINE.everyTurn: {
        const x = cursor.next();
        writeValue(words, kernel.everyTurn(x, cursor.next()));
        return;
      }
      case TRACK_ENGINE.strokeLines:
        writeValue(words, kernel.trackStrokeLines(readValue(cursor) as KernelStrokeLines));
        return;
      case TRACK_ENGINE.branchSide:
        writeValue(words, kernel.trackBranchSide(this.readCached(14, cursor) as KernelBranchSide));
        return;
      case TRACK_ENGINE.straightRun: {
        const runs = this.readCached(15, cursor) as KernelLaidRuns;
        writeValue(words, kernel.trackStraightRun(runs, cursor.next()));
        return;
      }
      case TRACK_ENGINE.beside:
        writeValue(words, kernel.trackBeside(this.readCached(16, cursor) as KernelBeside));
        return;
      case TRACK_ENGINE.outerLoop:
        writeValue(words, kernel.trackOuterLoop(this.readCached(17, cursor) as KernelOuterLoop));
        return;
      case TRACK_ENGINE.outerLoopAt: {
        const x = cursor.next();
        words.push(kernel.trackOuterLoopAt(x, cursor.next()));
        return;
      }
      case TRACK_ENGINE.joinTargets: {
        const [ends, curve, from] = this.readCached(26, cursor) as Parameters<
          LayoutKernel["trackJoinTargets"]
        >;
        writeValue(words, kernel.trackJoinTargets(ends, curve, from));
        return;
      }
      case TRACK_ENGINE.swap:
        writeValue(words, kernel.trackSwap(this.readCached(19, cursor) as KernelSwap));
        return;
      case TRACK_ENGINE.planRun:
        this.plan(cursor);
        this.writeInts(words, kernel.trackPlanRun());
        return;
      case TRACK_ENGINE.roomRun: {
        this.plan(cursor);
        const turnable = cursor.next() === 1;
        this.writeInts(words, kernel.trackRoomRun(turnable));
        return;
      }
      case TRACK_ENGINE.railMeetings:
        writeValue(words, kernel.trackRailMeetings(this.readCached(20, cursor) as KernelEndRail[]));
        return;
      case TRACK_ENGINE.seamRuns: {
        const kit = this.kit(cursor.next());
        const start = this.seamStart;
        this.readSeamPose(cursor, start);
        const offset = this.seamOffset;
        offset.xLdu = cursor.next();
        offset.zLdu = cursor.next();
        const goal = cursor.next() === 1 ? this.seamGoal : null;
        if (goal !== null) this.readSeamPose(cursor, goal);
        const length = cursor.peek(1);
        if (this.scratchSkips.length < length) this.scratchSkips = new Int32Array(length * 2);
        readIntsInto(cursor, this.scratchSkips);
        words.push(kernel.trackSeamRuns(kit, start, offset, goal, this.scratchSkips, length));
        return;
      }
      case TRACK_ENGINE.insertions: {
        const held = this.readCached(24, cursor) as KernelHeldBlueprint;
        const liftable = cursor.next();
        writeValue(words, kernel.trackInsertions(held, liftable, cursor.next()));
        return;
      }
      case TRACK_ENGINE.straightThrough: {
        const liftable = cursor.next();
        writeValue(words, kernel.trackStraightThrough(liftable, cursor.next()));
        return;
      }
      case TRACK_ENGINE.dragStep: {
        const job = this.jobs.get(cursor.next());
        const index = cursor.next();
        if (!job) throw new RangeError("this track drag job isn't running");
        if (index > job.step) {
          job.status = kernel.trackDragStep(job.handle);
          const out = this.dragOut(this.dragStepLength(job.op, job.status));
          const length = this.scratchOutLength;
          if (job.out.length < length) job.out = new Int32Array(length * 2);
          for (let k = 0; k < length; k++) job.out[k] = out[k] ?? 0;
          job.outLength = length;
          job.step = index;
          const kept = job.history[index - 1];
          if (kept === undefined || kept.length < length + 2) {
            job.history[index - 1] = new Int32Array((length + 2) * 2);
          }
          const entry = job.history[index - 1] ?? kept;
          if (entry) {
            entry[0] = job.status;
            entry[1] = length;
            for (let k = 0; k < length; k++) entry[k + 2] = out[k] ?? 0;
          }
        }
        const entry = job.history[index - 1];
        if (entry) {
          const length = entry[1] ?? 0;
          if (this.scratchOut.length < length) this.scratchOut = new Int32Array(length * 2);
          for (let k = 0; k < length; k++) this.scratchOut[k] = entry[k + 2] ?? 0;
          this.scratchOutLength = length;
          this.writeOut(words, entry[0] ?? 0, this.scratchOut);
          return;
        }
        this.scratchOutLength = job.outLength;
        this.writeOut(words, job.status, job.out);
        return;
      }
      case TRACK_ENGINE.dragBlocker: {
        const clearance = this.clearance(cursor.next());
        const joined = this.clearance(cursor.next());
        const heading = cursor.next();
        const wordCount = this.readScratchWords(cursor);
        const floatCount = this.readScratchFloats(cursor);
        const status = kernel.trackDragBlocker(
          clearance,
          joined,
          heading,
          this.scratchWords,
          wordCount,
          this.scratchFloats,
          floatCount,
        );
        this.writeOut(words, status, this.dragOut(status < 0 ? 0 : 1));
        return;
      }
      case TRACK_ENGINE.dragBlockers: {
        const count = cursor.next();
        words.push(count);
        for (let k = 0; k < count; k++) {
          const clearance = this.clearance(cursor.next());
          const joined = this.clearance(cursor.next());
          const heading = cursor.next();
          const wordCount = this.readScratchWords(cursor);
          const floatCount = this.readScratchFloats(cursor);
          words.push(
            kernel.trackDragBlocker(
              clearance,
              joined,
              heading,
              this.scratchWords,
              wordCount,
              this.scratchFloats,
              floatCount,
            ),
          );
        }
        return;
      }
      case TRACK_ENGINE.dragQuery: {
        const queryOp = cursor.next();
        const clearance = this.clearance(cursor.next());
        const tops = this.clearance(cursor.next());
        const floatA = cursor.next();
        const floatB = cursor.next();
        const floatCount = this.readScratchFloats(cursor);
        const status = kernel.trackDragQuery(
          queryOp,
          clearance,
          tops,
          floatA,
          floatB,
          this.scratchFloats,
          floatCount,
        );
        const length =
          status < 0
            ? 0
            : queryOp === TRACK_DRAG_PROJECT
              ? TRACK_DRAG_PROJECT_WORDS
              : queryOp === TRACK_DRAG_SHORT_CROSSING_APPROACH
                ? TRACK_DRAG_SHORT_CROSSING_APPROACH_WORDS
                : queryOp === TRACK_DRAG_COVERS
                  ? status
                  : 1;
        this.writeOut(words, status, this.dragOut(length));
        return;
      }
      case TRACK_ENGINE.dragCall: {
        const status = this.drag(cursor);
        this.writeOut(words, status, this.dragOut(0));
        return;
      }
      case TRACK_ENGINE.descent: {
        const descent = this.readCached(25, cursor) as KernelDescent;
        writeValue(words, kernel.trackDescent({ ...descent, kit: this.kit(descent.kit) }));
        return;
      }
      default:
        throw new RangeError(`unknown track engine ask ${op}`);
    }
  }
}

export class LayoutSession {
  readonly search: KernelSearchWorld;
  private readonly lifts: KernelLifts;
  readonly holes: KernelHoleWorld;
  private readonly bodies = new Map<number, WorldBody>();
  private readonly items = new Map<number, string>();
  private readonly models = new Map<number, WorldModel>();
  private readonly onTable = new Map<number, boolean>();
  private readonly ownerTops = new Map<number, number>();
  private collected: LayoutWords | null = null;
  private readonly hoverReply = new LayoutWords();
  private hoverBase: Float64Array = new Float64Array(0);
  private hoverAnswers = 0;
  private lastAnswerAt = 0;
  private hoverErrors: unknown[] | null = null;
  private readonly hoverArgs = new LayoutWords();
  private readonly hoverChoice = placementChoice();
  private readonly hoverTurn = placementChoice();
  private readonly liftedOwners: number[] = [];
  private readonly overrides = new Map<number, boolean>();
  private readonly workerShapeOf: number[] = [];
  private announced = 0;
  private laid: ReadonlyArray<NetworkMember> = [];
  private readonly cursor = new LayoutCursor();
  private readonly words = new LayoutWords();
  private readonly walkWords = new LayoutWords();
  private readonly withdrawnSets = new IdSets();
  private readonly laidSets = new IdSets();
  private withdrawn: ReadonlySet<number> = NO_IDS;
  private laidOut: ReadonlySet<number> = NO_IDS;
  private readonly ids = new Set<number>();
  private readonly owners: number[] = [];
  private readonly partners = new Set<number>();
  private readonly region = new Float64Array(6);
  private readonly seam = new KernelSeam();
  private readonly at = freshPose();
  private readonly window: MutableWindow = {
    ...freshPose(),
    cells: 0,
    plates: 0,
    turns: 0,
    radiusLdu: 0,
    firstTurn: 0,
  };
  private readonly choice = placementChoice();
  private readonly overlap = placementChoice().overlap;
  private readonly asked: number[] = [];
  private readonly tableCover: TableCover = { clearance: -1, tracks: 0, skipped: [] };
  private walk: Walk = {
    id: STALE_WALK,
    ticket: SETTLED_AT_ONCE,
    withdrawn: new Set(),
    laid: new Set(),
    carried: null,
    out: placementChoice(),
  };
  private askOp: LayoutAskOp = LAYOUT_ASK.check;
  private trackEngineHost: TrackEngineHost | null = null;

  private trackEngine(): TrackEngineHost {
    this.trackEngineHost ??= new TrackEngineHost(this.kernel);
    return this.trackEngineHost;
  }

  private primitives: ReadonlyArray<StudSolid> = [];
  private readonly solids = new Map<number, PartSolid>();
  private readonly matrixA = new Float64Array(SOLID_MATRIX_WORDS);
  private readonly matrixB = new Float64Array(SOLID_MATRIX_WORDS);
  private readonly snapAim: SnapAim = {
    xSixteenths: 0,
    zSixteenths: 0,
    heightSixteenths: 0,
    heading: 0,
    anchor: 0,
    reachSixteenths: 0,
    behindSixteenths: 0,
    riseSixteenths: 0,
    targetPlacement: 0,
    target: 0,
    screen: null,
  };
  private readonly snapScreen = new Float64Array(SCREEN_FLOATS);
  private editPayload = new Int32Array(16);
  private seatModel = new Uint32Array(16);
  private readonly seatPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly seatAnswer = new Int32Array(NETWORK_SEAT_WORDS);
  private readonly boxSeatRay = new Float64Array(6);
  private readonly boxSeatAnswer = new Int32Array(BOX_SEAT_ANSWER_WORDS);
  private readonly raySeatHeader = new Float64Array(12);
  private readonly mainShapeView = new KernelShapesTable();
  private readonly clearances = new Map<number, number>();
  private readonly kits = new Map<number, number>();
  private readonly jobs = new Map<number, number>();
  private readonly closurePrefetch = new Map<number, ClosurePrefetch>();
  private readonly query = new Int32Array(Math.max(SUPPORT_QUERY_WORDS, CLEAR_QUERY_WORDS));
  private readonly stepped: {
    readonly kind: "closureStep";
    job: number;
    status: KernelClosureStatus;
    readonly query: Int32Array;
    run: ReadonlyArray<number>;
    blocker: number;
    ahead?: ReadonlyArray<ClosureAhead>;
  } = {
    kind: "closureStep",
    job: 0,
    status: "pending",
    query: this.query,
    run: NO_RUN,
    blocker: 0,
  };

  private readonly answered: {
    readonly kind: "answer";
    op: LayoutAskOp;
    generation: number;
    args: Float64Array;
    argCount: number;
    answer: Float64Array;
    answerCount: number;
    firstShape: number;
    shapes: ShapeDefinitions | null;
    error: unknown;
  } = {
    kind: "answer",
    op: LAYOUT_ASK.check,
    generation: 0,
    args: new Float64Array(0),
    argCount: 0,
    answer: new Float64Array(0),
    answerCount: 0,
    firstShape: 0,
    shapes: null,
    error: null,
  };
  private readonly walked: {
    readonly kind: "walked";
    walk: number;
    answer: Float64Array;
    answerCount: number;
  } = { kind: "walked", walk: 0, answer: new Float64Array(0), answerCount: 0 };

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly reply: LayoutReplier,
    private readonly now: () => number,
  ) {
    this.search = new KernelSearchWorld(kernel, now);
    this.lifts = new KernelLifts(this.search, this.ownerTops);
    kernel.follow(this.search.shapes);
    this.holes = this.search.holes;
    this.plugins = kernel.plugins;
  }

  readonly plugins: LayoutKernel["plugins"];

  get ready(): LayoutReply {
    const kinds: Record<string, number | null> = {};
    for (const name of CONNECTOR_KIND_NAMES) kinds[name] = this.kernel.kind(name);
    const lattices: Record<string, number | null> = {};
    for (const name of SNAP_LATTICE_NAMES) lattices[name] = this.kernel.lattice(name);
    return { kind: "ready", protocol: LAYOUT_PROTOCOL, plugins: this.plugins, kinds, lattices };
  }

  get busy(): boolean {
    return (
      this.walk.id !== STALE_WALK ||
      this.followsOwed.length > 0 ||
      this.clearancesOwed.length > 0 ||
      this.outlinesOwed.length > 0 ||
      this.passingOwed.length > 0
    );
  }

  deferBackground(): void {
    this.background = true;
  }

  heartbeat(alive: () => void): void {
    this.alive = alive;
  }

  private alive: (() => void) | null = null;
  private aliveAt = 0;

  private pulse(): void {
    const alive = this.alive;
    if (alive === null) return;
    const now = this.now();
    if (now - this.aliveAt < HEARTBEAT_MS) return;
    this.aliveAt = now;
    alive();
  }

  private background = false;
  private readonly followsOwed: Array<{ readonly handle: number; readonly envelope: number }> = [];
  private readonly clearancesOwed: Array<{
    readonly handle: number;
    readonly envelope: number;
    readonly job: number;
    readonly units: number;
    readonly batch: ClearanceBatch | null;
  }> = [];
  private readonly outlinesOwed: Array<{
    readonly handle: number;
    readonly envelope: number;
    readonly call: Extract<EnvelopeCall, { op: "outline" }>;
  }> = [];

  private readonly passingOwed: Array<{
    readonly handle: number;
    readonly envelope: number;
    readonly guideway: number;
    readonly call: Extract<EnvelopeCall, { op: "passing" }>;
  }> = [];

  private passingStep(
    envelope: number,
    guideway: number,
    call: Extract<EnvelopeCall, { op: "passing" }>,
  ): EnvelopeReply | null {
    try {
      const result = this.kernel.envelopePassing(envelope, guideway, call.budget, call.units);
      return result === null ? null : { kind: "passing", job: call.job, result, failed: null };
    } catch (error) {
      if (!this.kernel.answers()) throw error;
      return {
        kind: "passing",
        job: call.job,
        result: new Float64Array(0),
        failed: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private cancelOwedClearance(handle: number): void {
    const owed = this.clearancesOwed;
    for (let k = owed.length - 1; k >= 0; k--) {
      const check = owed[k];
      if (!check || check.handle !== handle) continue;
      owed.splice(k, 1);
      this.reply({ kind: "clearance", job: check.job, verdict: CANCELLED_VERDICT });
    }
  }

  private settleFollows(deadlineMs: number): void {
    const owed = this.followsOwed;
    while (owed.length > 0 && this.now() < deadlineMs) {
      const follow = owed[0];
      if (!follow) break;
      if (this.envelopes.get(follow.handle) !== follow.envelope) {
        owed.shift();
        continue;
      }
      const jobs = this.kernel.envelopeSettle(follow.envelope, FOLLOW_UNITS_PER_CALL);
      if (jobs === null) continue;
      owed.shift();
      this.reply({ kind: "standing", handle: follow.handle, jobs });
    }
  }

  private settleBackground(deadlineMs: number): void {
    const kernel = this.kernel;
    this.settleFollows(deadlineMs);
    while (this.clearancesOwed.length > 0 && this.now() < deadlineMs) {
      const owed = this.clearancesOwed[0];
      if (!owed) break;
      if (this.envelopes.get(owed.handle) !== owed.envelope) {
        this.clearancesOwed.shift();
        this.reply({ kind: "clearance", job: owed.job, verdict: CANCELLED_VERDICT });
        continue;
      }
      const { batch } = owed;
      if (batch !== null && !batch.running) {
        if (!this.nextClearance(owed.envelope, batch, deadlineMs)) continue;
        this.clearancesOwed.shift();
        this.reply(clearanceReply(owed.job, CLEAR_VERDICT, batch));
        continue;
      }
      const verdict = kernel.envelopeCheckResume(owed.envelope, owed.units);
      if (verdict === null) continue;
      if (batch !== null) {
        batch.running = false;
        batch.verdicts.push(verdict);
        continue;
      }
      this.clearancesOwed.shift();
      this.reply({ kind: "clearance", job: owed.job, verdict });
    }
    const waiting = this.clearancesOwed[0];
    if (waiting?.batch && waiting.batch.verdicts.length > waiting.batch.sent) {
      this.reply(clearanceReply(waiting.job, CLEAR_VERDICT, waiting.batch, true));
    }
    while (this.outlinesOwed.length > 0 && this.now() < deadlineMs) {
      const owed = this.outlinesOwed[0];
      if (!owed) break;
      if (this.envelopes.get(owed.handle) !== owed.envelope) {
        this.outlinesOwed.shift();
        this.reply({
          kind: "outline",
          job: owed.call.job,
          segments: NO_SEGMENTS,
          routes: NO_ROUTES,
        });
        continue;
      }
      const segments = kernel.envelopeOutline(owed.envelope, owed.call.stepLdu, owed.call.pairs);
      if (segments === null) continue;
      this.outlinesOwed.shift();
      this.reply(outlineReply(kernel, owed.call.job, segments));
    }
    while (this.passingOwed.length > 0 && this.now() < deadlineMs) {
      const owed = this.passingOwed[0];
      if (!owed) break;
      if (this.envelopes.get(owed.handle) !== owed.envelope) {
        this.passingOwed.shift();
        this.reply({
          kind: "passing",
          job: owed.call.job,
          result: new Float64Array(0),
          failed: null,
        });
        continue;
      }
      const reply = this.passingStep(owed.envelope, owed.guideway, owed.call);
      this.pulse();
      if (reply === null) continue;
      this.passingOwed.shift();
      this.reply(reply);
    }
  }

  private crashed = false;

  engineAnswers(): boolean {
    if (this.crashed) return false;
    if (this.kernel.answers()) return true;
    this.crashed = true;
    this.reply({ kind: "failed", reason: "the layout engine stopped" });
    return false;
  }

  handle(request: LayoutRequest): void {
    if (this.crashed) return;
    try {
      this.handleRequest(request);
    } catch (error) {
      if (this.engineAnswers()) throw error;
      return;
    }
    if (this.engineAnswers()) this.requestShapes();
  }

  private requestShapes(): void {
    const wanted = this.search.wantedShapes(this.bodies);
    if (wanted.length > 0) this.reply({ kind: "shapesWanted", wanted });
  }

  private handleRequest(request: LayoutRequest): void {
    if (this.followOwed && request.kind !== "batch" && request.kind !== "recycle") {
      this.runFollowUp();
    }
    if (
      request.kind !== "batch" &&
      request.kind !== "recycle" &&
      !(request.kind === "engine" && READ_ONLY_ENGINE.has(request.call.op))
    ) {
      if (this.hoverCache.size > 0) this.hoverCache.clear();
    }
    switch (request.kind) {
      case "facts":
        this.define(request.facts);
        return;
      case "laid":
        this.laid = request.members;
        this.search.network.syncLaid(request.members);
        return;
      case "pins":
        this.reply({ kind: "pinned", keys: this.holes.open(request.tables.map(this.mainShaped)) });
        return;
      case "batch":
        this.batch(request.words, request.count);
        if (this.transferring) this.returnBatch(request.words);
        return;
      case "recycle":
        if (request.words.buffer instanceof ArrayBuffer) {
          this.spareReplies.push(request.words as Float64Array<ArrayBuffer>);
        }
        return;
      case "closure":
        this.closure(request.call);
        return;
      case "roads":
        this.road(request.call);
        return;
      case "envelopes":
        this.envelope(request.call);
        return;
      case "connectors":
        this.connector(request.call);
        return;
      case "engine":
        this.engine(request.call);
        return;
      default: {
        const unhandled: never = request;
        throw new Error(`unhandled layout request ${String(unhandled)}`);
      }
    }
  }

  drive(deadlineMs: number, budget: number = NO_BUDGET): boolean {
    if (this.crashed) return false;
    let busy: boolean;
    try {
      busy = this.driveStep(deadlineMs, budget);
    } catch (error) {
      if (this.engineAnswers()) throw error;
      return false;
    }
    if (!this.engineAnswers()) return false;
    this.requestShapes();
    return busy;
  }

  private driveStep(deadlineMs: number, budget: number): boolean {
    const walk = this.walk;
    if (walk.id === STALE_WALK) {
      this.settleBackground(deadlineMs);
      return this.busy;
    }
    const step = this.withinWalk(walk, deadlineMs, budget);
    if (step === "running") return true;
    const finished = walk.id;
    walk.id = STALE_WALK;
    const words = this.walkWords.reset();
    words.push(step === "settled" ? 1 : 0);
    if (step === "settled") words.choice(walk.out);
    const walked = this.walked;
    walked.walk = finished;
    walked.answer = words.words;
    walked.answerCount = words.count;
    if (this.collected === null) this.reply(walked);
    return false;
  }

  private withinWalk(walk: Walk, deadlineMs: number, budget: number): string {
    const removed = this.withdrawLaid(walk.laid);
    try {
      if (walk.withdrawn.size === 0) return this.advanceWalk(walk, deadlineMs, budget);
      return this.search.withdrawn(walk.withdrawn, () =>
        this.advanceWalk(walk, deadlineMs, budget),
      );
    } finally {
      this.restoreLaid(removed);
    }
  }

  private advanceWalk(walk: Walk, deadlineMs: number, budget: number): string {
    const carried = walk.carried;
    if (carried !== null) this.holes.carry(carried.anchor, carried.members);
    try {
      return budget === NO_BUDGET
        ? this.search.advance(walk.ticket, deadlineMs)
        : this.search.step(walk.ticket, budget);
    } finally {
      if (carried !== null) this.holes.uncarry();
    }
  }

  private define(facts: LayoutFacts): void {
    if (facts.primitives !== null) this.primitives = facts.primitives;
    for (const { part, solid } of facts.solids) {
      this.solids.set(part, { ...solid, primitives: this.primitives });
    }
    this.defineShapes(facts.firstShape, facts.shapes);
    for (const { model, staged } of facts.models) {
      this.pulse();
      this.models.set(model, this.search.model(this.shapedModel(staged)));
    }
    for (const { body, model, item, staged, stagedModel } of facts.bodies) {
      this.pulse();
      const built = this.search.body(this.shapedBody(staged), this.shapedModel(stagedModel));
      this.bodies.set(body, built);
      this.items.set(body, item);
      this.models.set(model, built.model);
    }
    for (const id of facts.forgotten) {
      const body = this.bodies.get(id);
      if (body) this.kernel.releaseSlanted(body.studs.model);
      this.bodies.delete(id);
      this.items.delete(id);
      this.models.delete(id);
    }
  }

  private defineShapes(first: number, shapes: ShapeDefinitions): void {
    const shapeTable = this.search.shapes;
    let section = 0;
    for (let k = 0; k < shapes.caps.length; k++) {
      const count = shapes.sectionCounts[k] ?? 0;
      this.workerShapeOf[first + k] = shapeTable.add(
        shapes.caps[k] ?? 0,
        shapes.slides[k] ?? false,
        shapes.codes.slice(section, section + count),
        shapes.sizes.slice(section, section + count),
        shapes.lengths.slice(section, section + count),
        shapes.groups[k],
        shapes.widestMale?.[k],
        shapes.widestFemale?.[k],
      );
      section += count;
    }
    if (shapes.caps.length === 0) return;
    this.kernel.mirror(shapeTable);
    const roles: number[] = [];
    const leads: number[] = [];
    const reaches: number[] = [];
    const families: string[] = [];
    for (let k = 0; k < shapes.caps.length; k++) {
      const shape = this.workerShapeOf[first + k] ?? 0;
      roles.push(shapeTable.twinRole(shape));
      leads.push(shapeTable.spanLead(shape));
      reaches.push(shapeTable.spanReach(shape));
      families.push(shapeTable.twinFamily(shape));
    }
    this.reply({ kind: "twins", firstShape: first, roles, leads, reaches, families });
  }

  private shapedBody(staged: StagedBody): StagedBody {
    const words = staged.body.slice();
    const connectors = words[7] ?? 0;
    const start = words.length - connectors * BODY_CONNECTOR_WORDS;
    for (let c = 0; c < connectors; c++) {
      const at = start + c * BODY_CONNECTOR_WORDS + BODY_SHAPE_AT;
      words[at] = this.workerShapeOf[words[at] ?? 0] ?? 0;
    }
    return { ...staged, body: words };
  }

  private shapedModel(staged: StagedModel): StagedModel {
    const shape = new Uint16Array(staged.shape.length);
    for (let k = 0; k < shape.length; k++) {
      const known = this.workerShapeOf[staged.shape[k] ?? 0];
      if (known === undefined) throw new RangeError(`snap shape ${staged.shape[k]} wasn't defined`);
      shape[k] = known;
    }
    return { ...staged, shape };
  }

  private readonly mainShapedOrNull = (table: TableColumns | null): TableColumns | null =>
    table === null ? null : this.mainShaped(table);

  private readonly mainShaped = (table: TableColumns): TableColumns => {
    const shape = new Uint16Array(table.shape.length);
    for (let k = 0; k < shape.length; k++) {
      const known = this.workerShapeOf[table.shape[k] ?? 0];
      if (known === undefined) throw new RangeError(`snap shape ${table.shape[k]} wasn't defined`);
      shape[k] = known;
    }
    return { ...table, shape };
  };

  private announce(): ShapeDefinitions | null {
    const shapes = this.search.shapes;
    if (shapes.count === this.announced) return null;
    this.kernel.mirror(shapes);
    const out = emptyShapes();
    for (let shape = this.announced; shape < shapes.count; shape++) {
      out.caps.push(shapes.caps(shape));
      out.slides.push(shapes.slides(shape));
      out.groups.push(shapes.groupName(shape));
      out.twinRoles.push(shapes.twinRole(shape));
      out.twinLeads.push(shapes.spanLead(shape));
      out.twinReaches.push(shapes.spanReach(shape));
      out.twinFamilies.push(shapes.twinFamily(shape));
      const first = shapes.firstSection(shape);
      const count = shapes.sectionCount(shape);
      out.sectionCounts.push(count);
      for (let s = first; s < first + count; s++) {
        out.codes.push(shapes.internedCode(s));
        out.sizes.push(shapes.internedSize(s));
        out.lengths.push(shapes.span(s));
      }
    }
    return out;
  }

  private solid(part: number): PartSolid {
    const solid = this.solids.get(part);
    if (!solid) throw new RangeError(`part ${part}'s solid wasn't sent`);
    return solid;
  }

  private body(id: number): WorldBody {
    const body = this.bodies.get(id);
    if (!body) throw new RangeError(`body ${id} wasn't defined`);
    return body;
  }

  private model(id: number): WorldModel {
    const model = this.models.get(id);
    if (!model) throw new RangeError(`model ${id} wasn't defined`);
    return model;
  }

  private edit(op: LayoutEditOp, args: Float64Array): void {
    if (this.hoverCache.size > 0) this.hoverCache.clear();
    const cursor = this.cursor.over(args);
    const search = this.search;
    switch (op) {
      case LAYOUT_EDIT.add: {
        const placement = cursor.next();
        const body = cursor.next();
        const at = cursor.pose(freshPose());
        this.onTable.set(placement, cursor.next() === 1);
        search.add(placement, this.body(body), at, this.items.get(body) ?? "");
        return;
      }
      case LAYOUT_EDIT.ownerTop: {
        const owner = cursor.next();
        this.ownerTops.set(owner, cursor.next());
        return;
      }
      case LAYOUT_EDIT.remove: {
        const placement = cursor.next();
        this.onTable.delete(placement);
        this.ownerTops.delete(placement);
        search.remove(placement);
        return;
      }
      case LAYOUT_EDIT.insertFixed: {
        const owner = cursor.next();
        search.insertFixed(owner, this.model(cursor.next()));
        return;
      }
      case LAYOUT_EDIT.removeFixed:
        search.removeFixed(cursor.next());
        return;
      case LAYOUT_EDIT.clear:
        this.onTable.clear();
        this.ownerTops.clear();
        search.clear();
        return;
      case LAYOUT_EDIT.bridgesChanged:
        search.bridgesChanged();
        return;
      case LAYOUT_EDIT.pinModels: {
        const pinned = new Set<WorldModel>();
        const count = cursor.next();
        for (let k = 0; k < count; k++) pinned.add(this.model(cursor.next()));
        search.pinModels(pinned);
        return;
      }
      case LAYOUT_EDIT.settleWithdrawn:
        search.settleWithdrawn();
        return;
      case LAYOUT_EDIT.cancelWalk:
        this.walk.id = STALE_WALK;
        search.cancel();
        return;
      case LAYOUT_EDIT.trackEngine:
        this.trackEngine().edit(cursor);
        return;
      default: {
        const unhandled: never = op;
        throw new Error(`unhandled layout edit ${String(unhandled)}`);
      }
    }
  }

  private batchArgs = new Float64Array(BATCH_ARGS_WORDS);

  private batch(words: Float64Array, count: number): void {
    let at = 0;
    while (at < count) {
      this.pulse();
      const asks = words[at] === LAYOUT_BATCH.ask;
      const op = words[at + 1] ?? 0;
      if (this.followOwed && !(asks && op === LAYOUT_ASK.hover)) this.runFollowUp();
      const generation = asks ? (words[at + 2] ?? 0) : 0;
      const head = asks ? BATCH_ASK_HEAD : BATCH_EDIT_HEAD;
      const argCount = words[at + head - 1] ?? 0;
      const args = this.batchArgsOf(words, at + head, argCount);
      if (asks && op === LAYOUT_ASK.hover) this.hover(generation, args);
      else if (asks) this.ask(op as LayoutAskOp, generation, args, argCount);
      else this.edit(op as LayoutEditOp, args);
      at += head + argCount;
    }
  }

  private batchArgsOf(words: Float64Array, from: number, count: number): Float64Array {
    if (this.batchArgs.length < count) {
      this.batchArgs = new Float64Array(Math.max(count, this.batchArgs.length * 2));
    }
    const args = this.batchArgs;
    for (let k = 0; k < count; k++) args[k] = words[from + k] ?? 0;
    return args;
  }

  private readonly hoverCache = new Map<string, Float64Array>();

  private rememberHover(key: string, answer: ArrayLike<number>, count: number): void {
    if (this.crashed) return;
    if (this.hoverCache.size >= HOVER_CACHE_LIMIT) {
      const oldest = this.hoverCache.keys().next();
      if (!oldest.done) this.hoverCache.delete(oldest.value);
    }
    const kept = new Float64Array(count);
    for (let k = 0; k < count; k++) kept[k] = answer[k] ?? 0;
    this.hoverCache.set(key, kept);
  }

  private ask(op: LayoutAskOp, generation: number, args: Float64Array, count: number): void {
    if (this.collected && HOVER_CACHED.has(op)) {
      const key = hoverCacheKey(op, args, count);
      const known = this.hoverCache.get(key);
      this.words.reset();
      if (known) {
        this.words.copy(known, 0, known.length);
        this.collect(this.collected, op, args, count, null);
        return;
      }
    }
    if (this.hoverCache.size > 0 && !HOVER_CACHE_KEPT.has(op)) this.hoverCache.clear();
    const cursor = this.cursor.over(args);
    const withdrawn = cursor.pooledIds(this.withdrawnSets);
    const laid = cursor.pooledIds(this.laidSets);
    this.withdrawn = withdrawn;
    this.laidOut = laid;
    this.askOp = op;
    this.words.reset();
    let error: unknown = null;
    const removed = this.withdrawLaid(laid);
    try {
      if (op === LAYOUT_ASK.standsLifting) this.standsLifting();
      else if (withdrawn.size === 0 || op === LAYOUT_ASK.aim) this.answerAsk();
      else this.search.withdrawn(withdrawn, this.answerAsk);
    } catch (thrown) {
      error = thrown;
    } finally {
      this.restoreLaid(removed);
    }
    if (error !== null && !this.engineAnswers()) return;
    if (this.collected && error === null && HOVER_CACHED.has(op)) {
      this.rememberHover(hoverCacheKey(op, args, count), this.words.words, this.words.count);
    }
    const answered = this.answered;
    answered.firstShape = this.announced;
    answered.shapes = this.announce();
    this.announced = this.search.shapes.count;
    answered.op = op;
    answered.generation = generation;
    answered.args = args;
    answered.argCount = count;
    answered.answer = this.words.words;
    answered.answerCount = this.words.count;
    answered.error = error;
    const collected = this.collected;
    if (collected) {
      this.collect(collected, op, args, count, error);
      return;
    }
    if (this.transferring) {
      answered.args = args.slice(0, count);
      answered.answer = this.words.words.slice(0, this.words.count);
    }
    this.reply(answered);
  }

  private collect(
    collected: LayoutWords,
    op: LayoutAskOp,
    args: Float64Array,
    count: number,
    error: unknown,
  ): void {
    const base = this.hoverBase;
    let shared = 0;
    const limit = Math.min(count, base.length);
    while (shared < limit && args[shared] === base[shared]) shared++;
    collected.push(op);
    collected.push(shared);
    collected.push(count - shared);
    collected.copy(args, shared, count - shared);
    collected.push(this.words.count);
    this.lastAnswerAt = collected.count;
    collected.copy(this.words.words, 0, this.words.count);
    this.lastAnswerCount = this.words.count;
    this.lastAnswerError = error;
    if (error !== null) {
      const errors = this.hoverErrors ?? [];
      while (errors.length < this.hoverAnswers) errors.push(null);
      errors[this.hoverAnswers] = error;
      this.hoverErrors = errors;
    }
    this.hoverAnswers++;
  }

  private lastAnswerCount = 0;
  private lastAnswerError: unknown = null;

  private withdrawLaid(pieces: ReadonlySet<number>): number {
    if (pieces.size === 0) return 0;
    let removed = 0;
    for (const piece of pieces) {
      const member = this.laid[piece];
      if (!member) continue;
      this.search.network.remove(member.owner, member.piece);
      removed++;
    }
    this.restoring = pieces;
    return removed;
  }

  private restoring: ReadonlySet<number> = new Set();

  private restoreLaid(removed: number): void {
    if (removed === 0) return;
    for (const piece of this.restoring) {
      const member = this.laid[piece];
      if (member) this.search.network.insert(member);
    }
  }

  private readonly shapeOf = (shape: number): number => shape;

  private readonly answerAsk = (): void => {
    const cursor = this.cursor;
    const words = this.words;
    const search = this.search;
    const op = this.askOp;
    switch (op) {
      case LAYOUT_ASK.aim:
        this.aim();
        return;
      case LAYOUT_ASK.hover:
        throw new Error("a hover is answered by the hover transaction");
      case LAYOUT_ASK.standsLifting:
        throw new Error("a lift takes away its own placements");
      case LAYOUT_ASK.check: {
        const body = this.body(cursor.next());
        const at = cursor.pose(this.at);
        search.check(body, at, cursor.next(), this.choice);
        words.choice(this.choice);
        return;
      }
      case LAYOUT_ASK.groupCheck: {
        words.push(0);
        const tableYPlates = cursor.next();
        const roadView = cursor.next();
        const members = cursor.next();
        for (let k = 0; k < members; k++) {
          const body = this.body(cursor.next());
          search.check(body, cursor.pose(this.at), tableYPlates, this.choice);
          words.choice(this.choice);
          if (cursor.next() !== 1) {
            words.push(0);
            words.push(0);
            continue;
          }
          const view = this.roadView(roadView);
          const placement = this.roadPlacement(cursor);
          const roads = this.roads();
          const overlapping = roads.overlap(view, placement, EVERY_ROAD_CELL);
          words.push(overlapping);
          words.push(
            overlapping === 0 ? 0 : roads.fit(view, placement, this.roadCounts).mismatchedCells,
          );
        }
        if (cursor.next() === 1) {
          const versions = cursor.next();
          cursor.at += versions;
          this.trackEngine().heldModels(cursor, words);
        }
        words.words[0] = words.count - 1;
        return;
      }
      case LAYOUT_ASK.groupAccepts: {
        const tableYPlates = cursor.next();
        const members = cursor.next();
        for (let k = 0; k < members; k++) {
          const body = this.body(cursor.next());
          const accepted = search.accepts(body, cursor.pose(this.at), tableYPlates, this.overlap);
          words.push(accepted ? 1 : 0);
          words.overlap(this.overlap);
        }
        return;
      }
      case LAYOUT_ASK.groupEvaluate: {
        words.push(0);
        const members = cursor.next();
        for (let k = 0; k < members; k++) {
          const model = this.model(cursor.next());
          search.evaluate(model, cursor.pose(this.at), search.mates);
          words.mates(search.mates, this.shapeOf);
        }
        words.words[0] = words.count - 1;
        return;
      }
      case LAYOUT_ASK.accepts: {
        const body = this.body(cursor.next());
        const at = cursor.pose(this.at);
        const accepted = search.accepts(body, at, cursor.next(), this.overlap);
        words.push(accepted ? 1 : 0);
        words.overlap(this.overlap);
        return;
      }
      case LAYOUT_ASK.evaluate: {
        const model = this.model(cursor.next());
        const report = search.mates;
        search.evaluate(model, cursor.pose(this.at), report);
        words.mates(report, this.shapeOf);
        return;
      }
      case LAYOUT_ASK.restingOn: {
        const body = this.body(cursor.next());
        const at = cursor.pose(this.at);
        const moving = cursor.next();
        const count = search.restingOnInto(
          body,
          at,
          moving === NO_MOVING ? null : moving,
          this.owners,
        );
        words.list(this.owners, count);
        return;
      }
      case LAYOUT_ASK.stranded:
        this.stranded();
        return;
      case LAYOUT_ASK.joinedComponents: {
        const count = cursor.next();
        const items = new Float64Array(count * 8);
        const models: Array<WorldModel | null> = [];
        const poses: LatticePose[] = [];
        for (let k = 0; k < count; k++) {
          const placed = cursor.next();
          const placement = cursor.next();
          const model = cursor.next();
          poses.push(cursor.pose({ x: 0, z: 0, yPlates: 0, rot: 0 }));
          models.push(model < 0 ? null : this.model(model));
          items[k * 8] = placed;
          items[k * 8 + 1] = placement;
          for (let f = 0; f < 6; f++) items[k * 8 + 2 + f] = cursor.next();
        }
        words.list(search.joinedComponents(items, models, poses));
        return;
      }
      case LAYOUT_ASK.holdingMates:
        this.partners.clear();
        words.push(search.holdingMates(cursor.next(), this.partners));
        words.ids(this.partners);
        return;
      case LAYOUT_ASK.matedPartners:
        this.partners.clear();
        search.matedPartners(cursor.next(), this.partners);
        words.ids(this.partners);
        return;
      case LAYOUT_ASK.partnersReaching: {
        const placement = cursor.next();
        for (let k = 0; k < this.region.length; k++) this.region[k] = cursor.next();
        search.partnersReaching(placement, this.region, this.partners);
        words.ids(this.partners);
        return;
      }
      case LAYOUT_ASK.partnersOfConnectors: {
        const model = this.model(cursor.next());
        search.partnersOfConnectors(model, cursor.pose(this.at), this.partners);
        words.ids(this.partners);
        return;
      }
      case LAYOUT_ASK.connections:
        words.push(search.connections(cursor.next()));
        return;
      case LAYOUT_ASK.keepsConnectionsMoved: {
        const placement = cursor.next();
        const dx = cursor.next();
        words.push(search.keepsConnectionsMoved(placement, dx, cursor.next()) ? 1 : 0);
        return;
      }
      case LAYOUT_ASK.overlapOf:
        words.push(search.overlapOf(cursor.next()));
        return;
      case LAYOUT_ASK.standsOnTable:
        this.standsOnTable();
        return;
      case LAYOUT_ASK.holeCount: {
        const model = this.model(cursor.next());
        const at = cursor.pose(this.at);
        const moving = cursor.next();
        words.push(this.holes.count(model, at, moving === NO_MOVING ? null : moving));
        return;
      }
      case LAYOUT_ASK.holeProposals: {
        const model = this.model(cursor.next());
        const pose = cursor.pose(freshPose());
        const carried = this.carriedOf(cursor);
        if (carried === null) this.holes.uncarry();
        else this.holes.carry(carried.anchor, carried.members);
        this.proposals(this.holes.proposals(model, pose));
        this.holes.uncarry();
        return;
      }
      case LAYOUT_ASK.seam: {
        const model = this.model(cursor.next());
        const pose = cursor.pose(this.at);
        const except = cursor.next();
        const heldTrack = cursor.next() === 1;
        const seam = this.seam;
        this.search.seam(model, pose, except === NO_MOVING ? null : except, heldTrack, seam);
        words.push(seam.count);
        for (let k = 0; k < seam.count; k++) {
          words.push(seam.owner[k] ?? 0);
          words.push(seam.met[k] ?? 0);
          words.push(seam.places[k] ?? 0);
          words.push(seam.endsJoined[k] ?? 0);
          words.push(seam.endsMissed[k] ?? 0);
          words.push(seam.missPinned[k] ?? 0);
          words.push(seam.missAlongLdu[k] ?? 0);
          words.push(seam.missAsideLdu[k] ?? 0);
          words.push(seam.missPlates[k] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.builtStudsUp: {
        const model = this.model(cursor.next());
        const studsUp = this.holes.builtStudsUp(model);
        words.push(studsUp === null ? -1 : studsUp ? 1 : 0);
        return;
      }
      case LAYOUT_ASK.holeTip: {
        const model = this.model(cursor.next());
        const onto = cursor.next();
        const at = Float64Array.of(cursor.next(), cursor.next(), cursor.next());
        const tip = this.holes.tip(model, onto, at);
        words.push(tip ?? -1);
        return;
      }
      case LAYOUT_ASK.trackEndCount: {
        const model = this.model(cursor.next());
        words.push(search.trackCountAt(model, cursor.pose(this.at)));
        return;
      }
      case LAYOUT_ASK.trackEndPropose: {
        const model = this.model(cursor.next());
        const window = this.window;
        cursor.pose(window);
        window.cells = cursor.next();
        window.plates = cursor.next();
        window.turns = cursor.next();
        const out = search.candidates;
        out.clear();
        search.trackProposeAt(model, window, out);
        words.push(out.count);
        for (let k = 0; k < out.count; k++) {
          words.push(out.x[k] ?? 0);
          words.push(out.z[k] ?? 0);
          words.push(out.yPlates[k] ?? 0);
          words.push(out.rot[k] ?? 0);
          words.push(out.votes[k] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.networkAmong:
        this.among();
        return;
      case LAYOUT_ASK.networkRefs:
        this.refs();
        return;
      case LAYOUT_ASK.solidsCross: {
        const a = cursor.next();
        const b = cursor.next();
        for (let k = 0; k < SOLID_MATRIX_WORDS; k++) this.matrixA[k] = cursor.next();
        for (let k = 0; k < SOLID_MATRIX_WORDS; k++) this.matrixB[k] = cursor.next();
        const crosses = this.kernel.solidsCross(
          a,
          this.solid(a),
          this.matrixA,
          0,
          b,
          this.solid(b),
          this.matrixB,
          0,
        );
        words.push(crosses ? 1 : 0);
        return;
      }
      case LAYOUT_ASK.roadFit: {
        const view = this.roadView(cursor.next());
        const placement = this.roadPlacement(cursor);
        const mode = cursor.next();
        const counts = this.roadCounts;
        const world = this.roads();
        const fitted =
          mode === ROAD_FIT
            ? world.fit(view, placement, counts)
            : mode === ROAD_CLEAN_FIT
              ? world.cleanFit(view, placement, counts)
              : world.cleanContact(view, placement, counts);
        words.push(fitted === null ? 0 : 1);
        words.push(counts.metCells);
        words.push(counts.equalCells);
        words.push(counts.joinedCells);
        words.push(counts.joinedRoadCells);
        words.push(counts.mismatchedCells);
        words.push(counts.overlappingCells);
        return;
      }
      case LAYOUT_ASK.roadOverlap: {
        const view = this.roadView(cursor.next());
        const placement = this.roadPlacement(cursor);
        words.push(this.roads().overlap(view, placement, cursor.next()));
        return;
      }
      case LAYOUT_ASK.roadDescribe: {
        const view = this.roadView(cursor.next());
        const placement = this.roadPlacement(cursor);
        const rows = this.roads().describe(view, placement, cursor.next() === 1, this.roadRows);
        words.push(rows.rows);
        for (let row = 0; row < rows.rows; row++) {
          words.push(rows.partner[row] ?? 0);
          words.push(rows.continues[row] ?? 0);
          words.push(rows.level[row] ?? 0);
          words.push(rows.mismatched[row] ?? 0);
          words.push(rows.ends[row] ?? 0);
          words.push(rows.stepped[row] ?? 0);
          words.push(rows.stepSixteenths[row] ?? 0);
          words.push(rows.unevenSteps[row] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.roadSnaps: {
        const view = this.roadView(cursor.next());
        const surface = this.roadSurface(cursor.next());
        const turns = this.roadTurns;
        turns.preferredRot = cursor.next();
        turns.direction = cursor.next();
        turns.turns = cursor.next();
        const cursorX = cursor.next();
        const cursorZ = cursor.next();
        const fixed = cursor.next();
        const height = this.roadHeight;
        height.fixedYLdu = cursor.next() === 1 ? fixed : null;
        height.tablePlates = cursor.next();
        const snaps = this.roads().snaps(
          view,
          surface,
          turns,
          cursorX,
          cursorZ,
          height,
          this.snaps,
        );
        words.push(snaps.count);
        for (let k = 0; k < snaps.count; k++) {
          words.push(snaps.x[k] ?? 0);
          words.push(snaps.z[k] ?? 0);
          words.push(snaps.rot[k] ?? 0);
          words.push(snaps.metCells[k] ?? 0);
          words.push(snaps.joinedCells[k] ?? 0);
          words.push(snaps.joinedRoadCells[k] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.roadsParts: {
        const minX = cursor.next();
        const minZ = cursor.next();
        const columns = cursor.next();
        const rows = cursor.next();
        const floats = new Float64Array(cursor.next());
        for (let k = 0; k < floats.length; k++) floats[k] = cursor.next();
        const partWords = new Uint32Array(cursor.next());
        for (let k = 0; k < partWords.length; k++) partWords[k] = cursor.next();
        const built = this.kernel.roadsParts({
          minX,
          minZ,
          columns,
          rows,
          floats,
          words: partWords,
        });
        words.push(built.skippedRoadParts);
        const surface = built.road;
        words.push(surface === null ? 0 : 1);
        if (surface !== null) {
          const cells = surface.columns * surface.rows;
          for (let c = 0; c < cells; c++) {
            words.push(surface.topSixteenths[c] ?? 0);
            words.push(surface.studSixteenths[c] ?? 0);
            words.push(surface.road[c] ?? 0);
            words.push(surface.occupied[c] ?? 0);
          }
          const patches = surface.patches;
          words.push(patches?.length ?? 0);
          if (patches !== undefined) {
            for (let k = 0; k < patches.length; k++) words.push(patches[k] ?? 0);
          }
        }
        return;
      }
      case LAYOUT_ASK.roadCrossing: {
        const view = this.roadView(cursor.next());
        const surface = this.roadSurface(cursor.next());
        const at = {
          x: cursor.next(),
          z: cursor.next(),
          yLdu: cursor.next(),
          rot: cursor.next(),
        };
        cursor.next();
        const snaps = this.roads().crossing(view, surface, null, at);
        words.push(snaps.length);
        for (const snap of snaps) {
          words.push(snap.x);
          words.push(snap.z);
          words.push(snap.yPlates);
          words.push(snap.rot);
          words.push(snap.trackJoins);
          words.push(snap.roadCells);
        }
        return;
      }
      case LAYOUT_ASK.roadStreetSides: {
        const sides = this.roads().streetSides(this.roadSurface(cursor.next()));
        words.push(sides.length);
        for (const side of sides) {
          words.push(side.outwardX);
          words.push(side.outwardZ);
          words.push(side.line);
          words.push(side.from);
          words.push(side.to);
          words.push(side.topLdu);
        }
        return;
      }
      case LAYOUT_ASK.roadResting: {
        const x = cursor.next();
        const z = cursor.next();
        words.push(this.roads().resting(x, z, cursor.next()));
        return;
      }
      case LAYOUT_ASK.roadLift:
        this.roadLift();
        return;
      case LAYOUT_ASK.roadRefill:
        this.roadRefill();
        return;
      case LAYOUT_ASK.roadReport:
        this.roadReport();
        return;
      case LAYOUT_ASK.snap: {
        const aim = this.snapAim;
        aim.xSixteenths = cursor.next();
        aim.zSixteenths = cursor.next();
        aim.heightSixteenths = cursor.next();
        aim.heading = cursor.next();
        aim.anchor = cursor.next();
        aim.reachSixteenths = cursor.next();
        aim.behindSixteenths = cursor.next();
        aim.riseSixteenths = cursor.next();
        aim.targetPlacement = cursor.next();
        aim.target = cursor.next();
        if (cursor.next() === 1) {
          const screen = this.snapScreen;
          for (let k = 0; k < SCREEN_FLOATS; k++) screen[k] = cursor.next();
          aim.screen = screen;
        } else aim.screen = null;
        const count = this.kernel.snap(aim);
        words.push(count);
        const candidates = this.kernel.candidates();
        words.list(candidates, count * CANDIDATE_WORDS);
        return;
      }
      case LAYOUT_ASK.trackSnapOver: {
        const aim = this.snapAim;
        aim.xSixteenths = cursor.next();
        aim.zSixteenths = cursor.next();
        aim.heightSixteenths = cursor.next();
        aim.heading = cursor.next();
        aim.anchor = cursor.next();
        const points = new Float64Array(cursor.next());
        for (let k = 0; k < points.length; k++) points[k] = cursor.next();
        const lengths = new Uint32Array(cursor.next());
        for (let k = 0; k < lengths.length; k++) lengths[k] = cursor.next();
        const count = this.kernel.trackSnapOver(aim, { points, lengths });
        words.push(count);
        words.list(this.kernel.candidates(), count * CANDIDATE_WORDS);
        return;
      }
      case LAYOUT_ASK.snapJoins: {
        const x = cursor.next();
        const z = cursor.next();
        const height = cursor.next();
        words.push(this.kernel.snapJoins(x, z, height, cursor.next()));
        return;
      }
      case LAYOUT_ASK.trackEngine:
        this.trackEngine().ask(cursor, words);
        return;
      case LAYOUT_ASK.modelTrack: {
        const jobs = readValue(cursor) as ModelJob[];
        const results = this.kernel.runModelJobs(jobs);
        const out = results.at(-1)?.out ?? new Uint32Array(0);
        this.kernel.modelResult();
        words.push(out.length);
        for (let k = 0; k < out.length; k++) words.push(out[k] ?? 0);
        return;
      }
      case LAYOUT_ASK.boxSeat: {
        const model = cursor.next();
        const rot = cursor.next();
        const ray = this.boxSeatRay;
        for (let k = 0; k < 6; k++) ray[k] = cursor.next();
        const reach = cursor.next();
        const answer = this.boxSeatAnswer;
        const seated = this.search.boxSeat(this.model(model), rot, ray, reach, answer);
        words.push(seated ? 1 : 0);
        words.push(answer.length);
        for (let k = 0; k < answer.length; k++) words.push(answer[k] ?? 0);
        return;
      }
      case LAYOUT_ASK.raySeats: {
        const start = cursor.at;
        cursor.copyInto(this.raySeatHeader, 12);
        const skipCount = Math.max(0, this.raySeatHeader[11] ?? 0);
        for (let k = 0; k < skipCount; k++) cursor.next();
        const targetCount = cursor.next();
        const length = 13 + skipCount + targetCount * 5;
        const staged = new Float64Array(length);
        cursor.at = start;
        cursor.copyInto(staged, length);
        const identity = this.workerShapeOf.every((worker, main) => worker === main);
        const answer = this.kernel.raySeats(
          staged,
          (id) => {
            const model = modelFaces(this.model(id));
            const data = new Float64Array(2 + model.count * 6);
            data[0] = id;
            data[1] = model.count;
            for (let k = 0; k < model.count; k++) {
              const at = 2 + k * 6;
              const shape = model.shape[k] ?? 0;
              data[at] = model.origin[k * 3] ?? 0;
              data[at + 1] = model.origin[k * 3 + 1] ?? 0;
              data[at + 2] = model.origin[k * 3 + 2] ?? 0;
              data[at + 3] = identity ? shape : this.workerShapeOf.indexOf(shape);
              data[at + 4] = model.gender[k] ?? 0;
              data[at + 5] = model.axis[k] ?? -1;
            }
            return data;
          },
          this.mainShapes(),
        );
        words.push(answer.length);
        for (let k = 0; k < answer.length; k++) words.push(answer[k] ?? 0);
        return;
      }
      case LAYOUT_ASK.editCheck: {
        const check = EDIT_CHECK_OPS[cursor.next()] ?? "strand";
        const length = cursor.next();
        if (this.editPayload.length < length) this.editPayload = new Int32Array(length * 2);
        const payload = this.editPayload;
        for (let k = 0; k < length; k++) payload[k] = cursor.next();
        const answer = this.search.editCheck(check, payload, length);
        const count = check === "riders" ? answer.length : this.search.editChecks.answered;
        words.push(count);
        for (let k = 0; k < count; k++) words.push(answer[k] ?? 0);
        return;
      }
      case LAYOUT_ASK.trackSeat: {
        const length = cursor.peek(1);
        if (this.seatModel.length < length) this.seatModel = new Uint32Array(length * 2);
        readIntsInto(cursor, this.seatModel);
        const model = this.seatModel.subarray(0, length);
        const pose = this.seatPose;
        pose.x = cursor.next();
        pose.z = cursor.next();
        pose.yPlates = cursor.next();
        pose.rot = cursor.next();
        const cells = cursor.next();
        const seated = this.kernel.networkSeatModel(model).length;
        const seat = this.seatAnswer;
        const found = seated > 0 && this.kernel.networkSeat(pose, cells, seat);
        words.push(found ? 1 : 0);
        for (let k = 0; k < seat.length; k++) words.push(seat[k] ?? 0);
        return;
      }
      case LAYOUT_ASK.trackFitMiss: {
        const anchor = this.zetaPose(cursor);
        const entry = this.zetaPose(cursor);
        const fit = this.kernel.trackFitMiss(anchor, entry, cursor.next());
        words.push(fit === null ? 0 : 1);
        words.push(fit?.aside ?? 0);
        words.push(fit?.along ?? 0);
        words.push(fit?.nearer === true ? 1 : 0);
        return;
      }
      default: {
        const unhandled: never = op;
        throw new Error(`unhandled layout ask ${String(unhandled)}`);
      }
    }
  };

  private hover(generation: number, args: Float64Array): void {
    this.followOwed = false;
    const collected = this.hoverReply.reset();
    collected.copy(HOVER_HEADER, 0, HOVER_REPLY.header);
    this.hoverAnswers = 0;
    this.hoverErrors = null;
    if (this.hoverBase.length < args.length) this.hoverBase = new Float64Array(args.length);
    this.hoverBase.set(args);
    const announced = this.announced;
    this.collected = collected;
    this.liftedOwners.length = 0;
    let turnOwed = false;
    let turnWalkOwed = 0;
    try {
      let at = 0;
      const withdrawnCount = args[at] ?? 0;
      at += 1 + withdrawnCount;
      const laidCount = args[at] ?? 0;
      at += 1 + laidCount;
      const prefix = at;
      const body = args[prefix] ?? 0;
      const cursorX = args[prefix + 1] ?? 0;
      const cursorZ = args[prefix + 2] ?? 0;
      const cursorY = args[prefix + 3] ?? 0;
      const cursorRot = args[prefix + 4] ?? 0;
      const table = args[prefix + 10] ?? 0;
      const aimCount = prefix + 13 + carriedWordCount(args, prefix + 13);
      const model = args[aimCount] ?? ABSENT;
      const volumes = args[aimCount + 1] ?? ABSENT;
      const baseTop = args[aimCount + 2] ?? 0;
      const flags = args[aimCount + 3] ?? 0;
      const turnWalk = args[aimCount + 4] ?? 0;
      const aim = this.aimCopy(args, aimCount);
      this.aimPrefix = prefix;
      this.aimBody = body;
      this.aimModel = model;
      this.aimVolumes = volumes;
      this.aimTable = table;
      this.aimBaseTop = baseTop;
      if ((flags & HOVER_RESTING) !== 0) {
        const y = this.roads().resting(
          args[aimCount + 5] ?? 0,
          args[aimCount + 6] ?? 0,
          args[aimCount + 7] ?? 0,
        );
        aim[prefix + 3] = y;
      }
      this.settledAim(generation, aim, aimCount, this.hoverChoice, args);
      const templateCount = args[aimCount + 8] ?? 0;
      if (templateCount > 0) {
        const template = this.templateCopy(args, aimCount + 9, templateCount);
        this.roadLiftAt(generation, template, this.hoverChoice);
        this.roadLiftTemplate = template;
        const ownersAt = aimCount + 9 + templateCount;
        const ownerCount = args[ownersAt] ?? 0;
        this.flatOwnerIds.length = 0;
        for (let k = 0; k < ownerCount; k++) this.flatOwnerIds.push(args[ownersAt + 1 + k] ?? 0);
      } else {
        this.roadLiftTemplate = null;
        this.flatOwnerIds.length = 0;
      }
      const chosen = this.hoverChoice;
      if (
        this.roadLiftTemplate &&
        (chosen.x !== cursorX || chosen.z !== cursorZ || chosen.rot !== cursorRot)
      ) {
        const cursorChoice = this.cursorChoice;
        cursorChoice.x = cursorX;
        cursorChoice.z = cursorZ;
        cursorChoice.yPlates = aim[prefix + 3] ?? cursorY;
        cursorChoice.rot = cursorRot;
        this.roadLiftAt(generation, this.roadLiftTemplate, cursorChoice);
      }
      this.followPose(
        generation,
        args,
        prefix,
        body,
        model,
        volumes,
        chosen,
        table,
        flags,
        baseTop,
      );
      const moved =
        chosen.x !== cursorX ||
        chosen.z !== cursorZ ||
        chosen.yPlates !== cursorY ||
        chosen.rot !== cursorRot;
      if (moved && !chosen.accepted) {
        const check = this.prefixed(args, prefix);
        check.push(body);
        check.push(cursorX);
        check.push(cursorZ);
        check.push(cursorY);
        check.push(cursorRot);
        check.push(table);
        this.ask(LAYOUT_ASK.check, generation, check.words, check.count);
        const atCursor = this.atCursorChoice;
        this.cursor.over(this.lastCollected()).choice(atCursor);
        this.followPose(
          generation,
          args,
          prefix,
          body,
          model,
          volumes,
          atCursor,
          table,
          flags,
          baseTop,
        );
      }
      turnOwed = (flags & HOVER_TURN) !== 0 && !(chosen.accepted && chosen.votes > 0);
      turnWalkOwed = turnWalk;
    } finally {
      this.collected = null;
    }
    this.announced = announced;
    const shapes = this.announce();
    this.announced = this.search.shapes.count;
    this.sendHover(
      generation,
      announced,
      shapes,
      turnOwed ? HOVER_FOLLOW.later : HOVER_FOLLOW.none,
    );
    if (!turnOwed) return;
    const later = this.later;
    if (later === null) {
      this.turnFollowUp(generation, args, turnWalkOwed);
      return;
    }
    if (this.followArgs.length < args.length) this.followArgs = new Float64Array(args.length);
    this.followArgs.set(args);
    this.followGeneration = generation;
    this.followWalk = turnWalkOwed;
    this.followOwed = true;
    later(this.runFollowUp);
  }

  scheduleLater(later: (run: () => void) => void): void {
    this.later = later;
  }

  private later: ((run: () => void) => void) | null = null;
  private followArgs = new Float64Array(BATCH_ARGS_WORDS);
  private followGeneration = 0;
  private followWalk = 0;
  private followOwed = false;
  private readonly runFollowUp = (): void => {
    if (!this.followOwed) return;
    this.followOwed = false;
    if (this.crashed) return;
    try {
      this.turnFollowUp(this.followGeneration, this.followArgs, this.followWalk);
    } catch (error) {
      if (this.engineAnswers()) throw error;
      return;
    }
    if (this.engineAnswers()) this.requestShapes();
  };

  private turnFollowUp(generation: number, args: Float64Array, turnWalkOwed: number): void {
    const turn = this.turnAim;
    const turnKey = this.turnKey;
    for (let k = 0; k < this.aimCount; k++) {
      turn[k] = this.aimWords[k] ?? 0;
      turnKey[k] = args[k] ?? 0;
    }
    const prefix = this.aimPrefix;
    turn[prefix + 7] = EVERY_TURN;
    turn[prefix + 9] = NEXT_TURN;
    turn[prefix + 12] = turnWalkOwed;
    turnKey[prefix + 7] = EVERY_TURN;
    turnKey[prefix + 9] = NEXT_TURN;
    turnKey[prefix + 12] = turnWalkOwed;
    const followAnnounced = this.announced;
    this.hoverReply.reset();
    this.hoverReply.copy(HOVER_HEADER, 0, HOVER_REPLY.header);
    this.hoverAnswers = 0;
    this.hoverErrors = null;
    this.liftedOwners.length = 0;
    this.collected = this.hoverReply;
    try {
      this.settledAim(generation, turn, this.aimCount, this.hoverTurn, turnKey);
      this.followPose(
        generation,
        args,
        prefix,
        this.aimBody,
        this.aimModel,
        this.aimVolumes,
        this.hoverTurn,
        this.aimTable,
        0,
        this.aimBaseTop,
      );
    } finally {
      this.collected = null;
    }
    const followShapes = this.announce();
    this.announced = this.search.shapes.count;
    this.sendHover(generation, followAnnounced, followShapes, HOVER_FOLLOW.now);
  }

  private aimWords = new Float64Array(BATCH_ARGS_WORDS);
  private turnAim = new Float64Array(BATCH_ARGS_WORDS);
  private turnKey = new Float64Array(BATCH_ARGS_WORDS);
  private templateWords = new Float64Array(BATCH_ARGS_WORDS);
  private templateCount = 0;
  private aimCount = 0;
  private aimPrefix = 0;
  private aimBody = 0;
  private aimModel = ABSENT;
  private aimVolumes = ABSENT;
  private aimTable = 0;
  private aimBaseTop = 0;
  private readonly cursorChoice = placementChoice();
  private readonly atCursorChoice = placementChoice();
  private readonly liftChoice = placementChoice();
  private readonly chainLifted = new IdList();

  private aimCopy(args: Float64Array, count: number): Float64Array {
    if (this.aimWords.length < count) {
      this.aimWords = new Float64Array(count * 2);
      this.turnAim = new Float64Array(count * 2);
      this.turnKey = new Float64Array(count * 2);
    }
    for (let k = 0; k < count; k++) this.aimWords[k] = args[k] ?? 0;
    this.aimCount = count;
    return this.aimWords;
  }

  private templateCopy(args: Float64Array, from: number, count: number): Float64Array {
    if (this.templateWords.length < count) this.templateWords = new Float64Array(count * 2);
    for (let k = 0; k < count; k++) this.templateWords[k] = args[from + k] ?? 0;
    this.templateCount = count;
    return this.templateWords;
  }

  private sendHover(
    generation: number,
    firstShape: number,
    shapes: ShapeDefinitions | null,
    followUp: number,
  ): void {
    const reply = this.hoverReply;
    const lifted = this.liftedOwners;
    for (let k = 0; k < lifted.length; k++) reply.push(lifted[k] ?? 0);
    reply.words[HOVER_REPLY.answers] = this.hoverAnswers;
    reply.words[HOVER_REPLY.lifted] = lifted.length;
    reply.words[HOVER_REPLY.followUp] = followUp;
    const words = this.spareReply(reply.count);
    const from = reply.words;
    for (let k = 0; k < reply.count; k++) words[k] = from[k] ?? 0;
    const hovered = this.hovered;
    hovered.generation = generation;
    hovered.words = words;
    hovered.count = reply.count;
    hovered.firstShape = firstShape;
    hovered.shapes = shapes;
    hovered.errors = this.hoverErrors;
    this.hoverErrors = null;
    const transfer = this.replyTransfer;
    transfer[0] = words.buffer;
    this.reply(hovered, this.transferring ? transfer : NO_TRANSFER);
  }

  private readonly hovered: {
    readonly kind: "hovered";
    generation: number;
    words: Float64Array;
    count: number;
    firstShape: number;
    shapes: ShapeDefinitions | null;
    errors: unknown[] | null;
  } = {
    kind: "hovered",
    generation: 0,
    words: new Float64Array(0),
    count: 0,
    firstShape: 0,
    shapes: null,
    errors: null,
  };

  private readonly recycled: { readonly kind: "recycle"; words: Float64Array } = {
    kind: "recycle",
    words: new Float64Array(0),
  };

  private returnBatch(words: Float64Array): void {
    if (!(words.buffer instanceof ArrayBuffer)) return;
    this.recycled.words = words;
    this.replyTransfer[0] = words.buffer;
    this.reply(this.recycled, this.replyTransfer);
  }

  private transferring = false;
  private readonly replyTransfer: ArrayBuffer[] = [];
  private readonly spareReplies: Array<Float64Array<ArrayBuffer>> = [];

  transferBuffers(): void {
    this.transferring = true;
  }

  private spareReply(count: number): Float64Array<ArrayBuffer> {
    const spare = this.spareReplies.pop();
    if (spare && spare.length >= count) return spare;
    return new Float64Array(Math.max(count, BATCH_ARGS_WORDS * 4));
  }

  private roadLiftTemplate: Float64Array | null = null;
  private flatOwnerIds: number[] = [];

  private flatCoverOfLifted(generation: number, lifted: IdList, choice: PlacementChoice): void {
    const template = this.roadLiftTemplate;
    const owners = this.flatOwnerIds;
    if (!template || owners.length === 0 || lifted.count === 0) return;
    const withdrawn = template[0] ?? 0;
    const laidAt = 1 + withdrawn;
    const prefix = laidAt + 1 + (template[laidAt] ?? 0);
    const countAt = prefix + 5;
    const footprintCount = template[countAt] ?? 0;
    if (footprintCount !== owners.length) return;
    const kept = this.keptOwners;
    kept.length = 0;
    for (let k = 0; k < lifted.count; k++) {
      const at = owners.indexOf(lifted.at(k));
      if (at < 0) return;
      kept.push(at);
    }
    const footprintsAt = countAt + 1;
    const restAt = footprintsAt + footprintCount * 4;
    const templateCount = this.templateCount;
    const length = restAt - footprintCount * 4 + kept.length * 4 + (templateCount - restAt);
    if (this.coverWords.length < length) this.coverWords = new Float64Array(length * 2);
    const next = this.coverWords;
    for (let k = 0; k < countAt; k++) next[k] = template[k] ?? 0;
    next[countAt] = kept.length;
    for (let k = 0; k < kept.length; k++) {
      const at = kept[k] ?? 0;
      for (let f = 0; f < 4; f++)
        next[footprintsAt + k * 4 + f] = template[footprintsAt + at * 4 + f] ?? 0;
    }
    const tailAt = footprintsAt + kept.length * 4;
    for (let k = restAt; k < templateCount; k++) next[tailAt + k - restAt] = template[k] ?? 0;
    this.templateCount = length;
    this.roadLiftAt(generation, next, choice);
    this.templateCount = templateCount;
  }

  private readonly keptOwners: number[] = [];
  private coverWords = new Float64Array(0);

  private roadLiftAt(generation: number, template: Float64Array, choice: PlacementChoice): void {
    const withdrawn = template[0] ?? 0;
    const laidAt = 1 + withdrawn;
    const prefix = laidAt + 1 + (template[laidAt] ?? 0);
    const poseAt = prefix + 1;
    template[poseAt] = choice.x;
    template[poseAt + 1] = choice.z;
    template[poseAt + 2] = choice.yPlates;
    template[poseAt + 3] = choice.rot;
    this.ask(LAYOUT_ASK.roadLift, generation, template, this.templateCount);
  }

  private lastCollected(): Float64Array {
    const collected = this.collected;
    if (!collected || this.hoverAnswers === 0) throw new Error("the hover collected no answer");
    const answer = this.lastAnswer;
    if (answer.length < this.lastAnswerCount) {
      this.lastAnswer = new Float64Array(this.lastAnswerCount * 2);
    }
    const out = this.lastAnswer;
    for (let k = 0; k < this.lastAnswerCount; k++)
      out[k] = collected.words[this.lastAnswerAt + k] ?? 0;
    return out;
  }

  private lastAnswer = new Float64Array(BATCH_ARGS_WORDS);

  private prefixed(args: Float64Array, prefix: number): LayoutWords {
    const words = this.hoverArgs.reset();
    words.copy(args, 0, prefix);
    return words;
  }

  private settledAim(
    generation: number,
    args: Float64Array,
    count: number,
    out: PlacementChoice,
    key: Float64Array = args,
  ): void {
    const collected = this.collected;
    const start = collected?.count ?? 0;
    const cacheArgs = args.slice(0, count);
    const walkAt = 2 + (args[0] ?? 0) + (args[1 + (args[0] ?? 0)] ?? 0) + 12;
    cacheArgs[walkAt] = 0;
    const cacheKey = hoverCacheKey(LAYOUT_ASK.aim, cacheArgs, count);
    const known = this.walk.id === STALE_WALK ? this.hoverCache.get(cacheKey) : undefined;
    if (collected && known) {
      this.words.reset();
      this.words.copy(known, 0, known.length);
      this.collect(collected, LAYOUT_ASK.aim, key, count, null);
      this.cursor.over(this.lastCollected());
      this.cursor.next();
      this.cursor.choice(out);
      return;
    }
    this.ask(LAYOUT_ASK.aim, generation, args, count);
    while (this.walk.id !== STALE_WALK) {
      this.pulse();
      this.drive(this.now() + HEARTBEAT_MS);
    }
    if (!collected) return;
    const aimError = this.lastAnswerError;
    const settledNow = collected.words[this.lastAnswerAt] === 1;
    if (!(key === args && settledNow)) {
      const walked = settledNow ? this.lastCollected() : this.walkWords.words;
      const walkedCount = settledNow ? this.lastAnswerCount : this.walkWords.count;
      const words = this.words.reset();
      words.push(1);
      for (let k = 1; k < walkedCount; k++) words.push(walked[k] ?? 0);
      collected.count = start;
      this.hoverAnswers--;
      this.collect(collected, LAYOUT_ASK.aim, key, count, aimError);
    }
    const answer = this.lastCollected();
    if (!this.crashed && aimError === null && answer[0] === 1) {
      this.rememberHover(cacheKey, answer, this.lastAnswerCount);
    }
    this.cursor.over(answer);
    this.cursor.next();
    this.cursor.choice(out);
  }

  private followPose(
    generation: number,
    args: Float64Array,
    prefix: number,
    body: number,
    model: number,
    volumes: number,
    choice: PlacementChoice,
    table: number,
    flags: number,
    baseTop: number,
  ): void {
    if (!choice.accepted && (flags & HOVER_LIFT) !== 0) {
      const liftedHere = this.liftChain(
        generation,
        args,
        prefix,
        body,
        choice.x,
        choice.z,
        choice.yPlates,
        choice.rot,
        table,
        baseTop,
      );
      const cells = args[prefix + 5] ?? 0;
      const radius = args[prefix + 8] ?? 0;
      const across = 2 * cells + 1;
      const tries = liftedHere ? 0 : across;
      for (let i = 0; i < tries; i++) {
        for (let j = 0; j < across; j++) {
          const dx = (i - cells) * STUD_LDU;
          const dz = (j - cells) * STUD_LDU;
          const reach = dx * dx + dz * dz;
          if (reach === 0 || reach > radius * radius) continue;
          this.liftChain(
            generation,
            args,
            prefix,
            body,
            choice.x + dx,
            choice.z + dz,
            choice.yPlates,
            choice.rot,
            table,
            baseTop,
          );
        }
      }
    }
    this.posedFollow(
      generation,
      args,
      prefix,
      model,
      volumes,
      choice.x,
      choice.z,
      choice.yPlates,
      choice.rot,
      flags,
    );
  }

  private posedFollow(
    generation: number,
    args: Float64Array,
    prefix: number,
    model: number,
    volumes: number,
    x: number,
    z: number,
    y: number,
    rot: number,
    flags: number,
  ): void {
    if (model !== ABSENT) {
      const evaluate = this.prefixed(args, prefix);
      evaluate.push(model);
      evaluate.push(x);
      evaluate.push(z);
      evaluate.push(y);
      evaluate.push(rot);
      const count = evaluate.count;
      this.ask(LAYOUT_ASK.evaluate, generation, evaluate.words, count);
      if ((flags & HOVER_HOLES) !== 0) {
        evaluate.push(NO_CARRIED);
        this.ask(LAYOUT_ASK.holeProposals, generation, evaluate.words, evaluate.count);
      }
    }
    if (volumes !== ABSENT) {
      const rest = this.prefixed(args, prefix);
      rest.push(volumes);
      rest.push(x);
      rest.push(z);
      rest.push(y);
      rest.push(rot);
      rest.push(NO_MOVING);
      this.ask(LAYOUT_ASK.restingOn, generation, rest.words, rest.count);
    }
  }

  private standsLifting(): void {
    const { cursor, words, lifts } = this;
    const body = this.body(cursor.next());
    const pose = cursor.pose(this.at);
    const table = cursor.next();
    words.push(lifts.stands(body, pose, table, cursor.next(), this.withdrawn) ? 1 : 0);
    words.list(lifts.lifted.ids, lifts.lifted.count);
    words.overlap(lifts.overlap);
  }

  private liftChain(
    generation: number,
    args: Float64Array,
    prefix: number,
    body: number,
    x: number,
    z: number,
    y: number,
    rot: number,
    table: number,
    baseTop: number,
  ): boolean {
    const words = this.prefixed(args, prefix);
    words.push(body);
    words.push(x);
    words.push(z);
    words.push(y);
    words.push(rot);
    words.push(table);
    words.push(y * PLATE_LDU + baseTop);
    this.ask(LAYOUT_ASK.standsLifting, generation, words.words, words.count);
    if (this.crashed || this.lastAnswerError !== null) return false;
    const answer = this.cursor.over(this.lastCollected());
    const stands = answer.next() === 1;
    const lifted = answer.idList(this.chainLifted);
    if (!stands || lifted.count === 0) return false;
    if (this.liftedOwners.length === 0) {
      for (let k = 0; k < lifted.count; k++) this.liftedOwners.push(lifted.at(k));
    }
    const stranded = this.prefixed(args, prefix);
    stranded.list(lifted.ids, lifted.count);
    stranded.push(0);
    this.ask(LAYOUT_ASK.stranded, generation, stranded.words, stranded.count);
    const strandedAnswer = this.lastCollected();
    const choice = this.liftChoice;
    choice.x = x;
    choice.z = z;
    choice.yPlates = y;
    choice.rot = rot;
    this.flatCoverOfLifted(generation, lifted, choice);
    return strandedAnswer[0] === ABSENT;
  }

  private aim(): void {
    const cursor = this.cursor;
    const walk = this.walk;
    const body = this.body(cursor.next());
    const window = this.window;
    cursor.pose(window);
    window.cells = cursor.next();
    window.plates = cursor.next();
    window.turns = cursor.next();
    window.radiusLdu = cursor.next();
    window.firstTurn = cursor.next();
    const table = cursor.next();
    const moving = cursor.next();
    walk.id = cursor.next();
    walk.carried = this.carriedOf(cursor);
    copySet(this.withdrawn, walk.withdrawn);
    copySet(this.laidOut, walk.laid);
    this.aimed.body = body;
    this.aimed.table = table;
    this.aimed.moving = moving === NO_MOVING ? null : moving;
    walk.ticket =
      walk.withdrawn.size === 0
        ? this.beginWalk()
        : this.search.withdrawn(walk.withdrawn, this.beginWalk);
    const settled = walk.ticket === SETTLED_AT_ONCE;
    if (settled) walk.id = STALE_WALK;
    this.words.push(settled ? 1 : 0);
    this.words.choice(walk.out);
  }

  private readonly aimed: { body: WorldBody | null; table: number; moving: number | null } = {
    body: null,
    table: 0,
    moving: null,
  };

  private readonly beginWalk = (): number => {
    const { body, table, moving } = this.aimed;
    if (body === null) throw new Error("a walk began with no body aimed");
    const carried = this.walk.carried;
    if (carried !== null) this.holes.carry(carried.anchor, carried.members);
    try {
      return this.search.begin(body, this.window, table, moving, this.walk.out);
    } finally {
      if (carried !== null) this.holes.uncarry();
    }
  };

  private carriedOf(cursor: LayoutCursor): CarriedGroup | null {
    const members = cursor.next();
    if (members < 0) return null;
    const anchor = { model: this.model(cursor.next()), pose: cursor.pose(freshPose()) };
    const carried: CarriedModel[] = [];
    for (let k = 0; k < members; k++) {
      carried.push({ model: this.model(cursor.next()), pose: cursor.pose(freshPose()) });
    }
    return { anchor, members: carried };
  }

  private stranded(): void {
    const cursor = this.cursor;
    const removed = cursor.ids(this.ids);
    const overrides = this.overrides;
    overrides.clear();
    const count = cursor.next();
    for (let k = 0; k < count; k++) {
      const placement = cursor.next();
      overrides.set(placement, cursor.next() === 1);
    }
    const stranding = this.search.strandedByRemoval(removed, this.restsOnTable);
    this.words.push(stranding.kind === "stranded" ? stranding.placement : ABSENT);
  }

  private readonly restsOnTable = (placement: number): boolean =>
    this.overrides.get(placement) ?? this.onTable.get(placement) ?? true;

  private standsOnTable(): void {
    const cursor = this.cursor;
    const placement = cursor.next();
    const tableYPlates = cursor.next();
    const clearance = cursor.next();
    let cover: TableCover | null = null;
    if (clearance !== ABSENT) {
      cover = this.tableCover;
      cover.clearance = this.trackEngine().clearance(clearance);
      cover.tracks = cursor.next();
      cursor.next();
      cover.skipped = cursor.list(this.asked);
    }
    const answer = this.search.standsOnTable(placement, tableYPlates, cover);
    this.words.push(answer & 1);
    this.words.push((answer >> 1) & 1);
  }

  private zetaPose(cursor: LayoutCursor): KernelZetaPose {
    const position: bigint[] = [];
    for (let k = 0; k < ZETA_WORDS; k++) position.push(BigInt(cursor.next()));
    return { position, heading: cursor.next() };
  }

  private among(): void {
    const cursor = this.cursor;
    const count = cursor.next();
    const ends: NetworkAmongEnd[] = [];
    for (let e = 0; e < count; e++) {
      const { position, heading } = this.zetaPose(cursor);
      const yPlates = cursor.next();
      ends.push({
        pose: { position: position as unknown as Zeta16, heading },
        yPlates,
        frame: cursor.next(),
      });
    }
    const { partner, point } = this.kernel.networkAmong(ends);
    this.words.list(partner);
    this.words.list(point);
  }

  private refs(): void {
    const cursor = this.cursor;
    const network = this.search.network;
    const count = cursor.next();
    const words = this.words;
    for (let r = 0; r < count; r++) {
      const owner = cursor.next();
      const piece = cursor.next();
      const end = cursor.next();
      pushRef(words, network.partner(owner, piece, end));
      const holders = network.pointHolders(owner, piece, end);
      words.push(holders.length);
      for (const holder of holders) pushRef(words, holder);
    }
  }

  private roadWorld: KernelRoadWorld | null = null;
  private readonly roadSurfaces = new Map<number, RoadSurface>();
  private readonly roadCells = new Map<number, RoadCellVolumes>();
  private readonly roadBodies = new Map<number, number>();
  private readonly roadViews = new Map<number, number>();
  private readonly roadCounts: RoadFitCounts = {
    metCells: 0,
    equalCells: 0,
    joinedCells: 0,
    joinedRoadCells: 0,
    mismatchedCells: 0,
    overlappingCells: 0,
  };
  private readonly roadRows: RoadMeetingRows = {
    rows: 0,
    partner: new Int32Array(ROAD_ROWS),
    continues: new Int32Array(ROAD_ROWS),
    level: new Int32Array(ROAD_ROWS),
    mismatched: new Int32Array(ROAD_ROWS),
    ends: new Int32Array(ROAD_ROWS),
    stepped: new Int32Array(ROAD_ROWS),
    stepSixteenths: new Int32Array(ROAD_ROWS),
    unevenSteps: new Uint8Array(ROAD_ROWS),
  };
  private readonly snaps = new RoadSnaps();
  private readonly roadTurns = { preferredRot: 0, direction: 1, turns: 1 };
  private readonly roadHeight: { fixedYLdu: number | null; tablePlates: number } = {
    fixedYLdu: null,
    tablePlates: 0,
  };
  private footprints = new Uint32Array(0);
  private steps = new Int32Array(0);
  private verdicts = new Uint8Array(0);

  private roads(): KernelRoadWorld {
    this.roadWorld ??= new KernelRoadWorld(this.kernel);
    return this.roadWorld;
  }

  private roadView(view: number): number {
    return view === LIVE_VIEW ? view : handleOf(this.roadViews, view);
  }

  private roadSurface(key: number): RoadSurface {
    const surface = this.roadSurfaces.get(key);
    if (!surface) throw new RangeError(`road surface ${key} wasn't sent`);
    return surface;
  }

  private roadVolumes(key: number): RoadCellVolumes {
    const volumes = this.roadCells.get(key);
    if (!volumes) throw new RangeError(`road cells ${key} weren't sent`);
    return volumes;
  }

  private roadPlacement(cursor: LayoutCursor): RoadPlacement {
    const id = cursor.next();
    const surface = this.roadSurface(cursor.next());
    const x = cursor.next();
    const z = cursor.next();
    const yLdu = cursor.next();
    return { id, surface, x, z, yLdu, rot: cursor.next() };
  }

  private road(call: RoadCall): void {
    const world = this.roads();
    switch (call.op) {
      case "surface":
        this.roadSurfaces.set(call.key, call.surface);
        return;
      case "crossingColumns":
        world.registerCrossing(this.roadSurface(call.surface), call.columns);
        return;
      case "cells":
        this.roadCells.set(call.key, call.volumes);
        return;
      case "body": {
        const key = world.newKey();
        this.roadBodies.set(call.key, key);
        world.body(key, call.boxes, call.count, call.road);
        return;
      }
      case "dropBody":
        world.dropBody(handleOf(this.roadBodies, call.key));
        this.roadBodies.delete(call.key);
        return;
      case "place":
        world.place(call.id, handleOf(this.roadBodies, call.body), call.pose, call.box);
        return;
      case "unplace":
        world.unplace(call.id);
        return;
      case "unplaceAll":
        world.unplaceAll();
        return;
      case "add": {
        const { id, x, z, yLdu, rot } = call;
        world.add({ id, x, z, yLdu, rot, surface: this.roadSurface(call.surface) });
        return;
      }
      case "remove":
        world.remove(call.id);
        return;
      case "clear":
        world.clear();
        return;
      case "touch":
        world.touch(call.minCellX, call.minCellZ, call.maxCellX, call.maxCellZ);
        return;
      case "view":
        this.roadViews.set(call.view, world.view(call.exempt, call.exempt.length, call.carryLdu));
        return;
      case "dropView":
        world.dropView(handleOf(this.roadViews, call.view));
        this.roadViews.delete(call.view);
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled road call ${String(unhandled)}`);
      }
    }
  }

  private roadLift(): void {
    const cursor = this.cursor;
    const world = this.roads();
    const held = this.roadVolumes(cursor.next());
    const pose = cursor.pose(this.at);
    const footprintCount = cursor.next();
    if (this.footprints.length < footprintCount * FOOTPRINT_WORDS) {
      this.footprints = new Uint32Array(footprintCount * FOOTPRINT_WORDS * 2);
    }
    for (let f = 0; f < footprintCount; f++) {
      const volumes = this.roadVolumes(cursor.next());
      world.footprint(volumes, cursor.next(), cursor.next(), cursor.next(), this.footprints, f);
    }
    const stepCount = cursor.next();
    if (this.steps.length < stepCount * STEP_WORDS) {
      this.steps = new Int32Array(stepCount * STEP_WORDS * 2);
    }
    for (let k = 0; k < stepCount * STEP_WORDS; k++) this.steps[k] = cursor.next();
    const verdicts = footprintCount * stepCount;
    if (this.verdicts.length < verdicts) this.verdicts = new Uint8Array(verdicts * 2);
    world.lift(held, pose, this.footprints, footprintCount, this.steps, stepCount, this.verdicts);
    this.words.list(this.verdicts, verdicts);
  }

  private readonly refillTiles = new RefillTiles();
  private readonly refillPlates: RoadCellVolumes[] = [];

  private roadRefill(): void {
    const cursor = this.cursor;
    const world = this.roads();
    const held = this.roadVolumes(cursor.next());
    const pose = cursor.pose(this.at);
    const footprintCount = cursor.next();
    if (this.footprints.length < footprintCount * FOOTPRINT_WORDS) {
      this.footprints = new Uint32Array(footprintCount * FOOTPRINT_WORDS * 2);
    }
    for (let f = 0; f < footprintCount; f++) {
      const volumes = this.roadVolumes(cursor.next());
      world.footprint(volumes, cursor.next(), cursor.next(), cursor.next(), this.footprints, f);
    }
    const plates = this.refillPlates;
    plates.length = 0;
    const plateCount = cursor.next();
    for (let p = 0; p < plateCount; p++) plates.push(this.roadVolumes(cursor.next()));
    const stepCount = cursor.next();
    if (this.steps.length < stepCount * STEP_WORDS) {
      this.steps = new Int32Array(stepCount * STEP_WORDS * 2);
    }
    for (let k = 0; k < stepCount * STEP_WORDS; k++) this.steps[k] = cursor.next();
    const into = this.refillTiles;
    const step = world.refill(
      held,
      pose,
      this.footprints,
      footprintCount,
      plates,
      this.steps,
      stepCount,
      into,
    );
    const words = this.words;
    words.push(step);
    words.push(into.count);
    for (let t = 0; t < into.count; t++) {
      words.push(into.plate[t] ?? 0);
      words.push(into.x[t] ?? 0);
      words.push(into.z[t] ?? 0);
      words.push(into.rot[t] ?? 0);
    }
  }

  private roadReport(): void {
    const report = this.roads().report();
    const words = this.words;
    words.push(report.placements);
    words.push(report.joinedCells);
    words.push(report.openCells);
    words.push(report.flushCells);
    words.push(report.mismatchedCells);
    words.list(report.placementCells);
    words.push(report.overlaps.length);
    for (const [a, b] of report.overlaps) {
      words.push(a);
      words.push(b);
    }
    words.push(report.segments.length);
    report.segments.forEach((segment, s) => {
      words.push(segment.placement);
      words.push(ROAD_SIDES.indexOf(segment.side));
      words.push(segment.line);
      words.push(segment.from);
      words.push(segment.to);
      words.push(segment.topLdu);
      words.push(ROAD_STATUSES.indexOf(segment.status));
      words.push(report.endedSegments[s] ?? 0);
    });
  }

  private connector(call: ConnectorCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "clear":
        kernel.clearConnectors();
        return;
      case "place": {
        const count = call.words.length / CONNECTOR_WORDS;
        kernel.unplace(call.placement);
        kernel.connectorWords(count).set(call.words);
        kernel.place(call.placement, count);
        return;
      }
      case "hold": {
        const count = call.words.length / CONNECTOR_WORDS;
        kernel.connectorWords(count).set(call.words);
        kernel.hold(call.lattice, count);
        return;
      }
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled connector call ${String(unhandled)}`);
      }
    }
  }

  private readonly guideways = new Map<number, number>();
  private readonly envelopes = new Map<number, number | null>();

  private nextClearance(
    envelope: number,
    batch: ClearanceBatch,
    deadlineMs = Number.POSITIVE_INFINITY,
  ): boolean {
    const { call, verdicts } = batch;
    const { counts } = call.parts;
    while (verdicts.length < counts.length) {
      if (this.now() >= deadlineMs) return false;
      const model = verdicts.length;
      const verdict = this.startCheck(envelope, call, model, 1, batch.at);
      batch.at += counts[model] ?? 0;
      if (verdict === null) {
        batch.running = true;
        return false;
      }
      verdicts.push(verdict);
    }
    return true;
  }

  private startCheck(
    envelope: number,
    { parts, budget, units, job, forget }: Extract<EnvelopeCall, { op: "check" }>,
    model: number,
    models: number,
    first: number,
  ): KernelClearance | null {
    const bodies = Array.from(
      parts.bodies.subarray(model, model + models),
      (id) => this.bodies.get(id) ?? null,
    );
    const asked = forget ? FORGOTTEN_CHECK : job + model;
    return this.search.envelopeCheckStart(
      envelope,
      asked,
      parts,
      bodies,
      model,
      first,
      budget,
      units,
    );
  }

  private checked(envelope: number, call: Extract<EnvelopeCall, { op: "check" }>): KernelClearance {
    let verdict = this.startCheck(envelope, call, 0, call.parts.counts.length, 0);
    while (verdict === null) verdict = this.kernel.envelopeCheckResume(envelope, call.units);
    return verdict;
  }

  private envelope(call: EnvelopeCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "guideway": {
        try {
          const made = kernel.guidewayNew(call.guideway);
          this.guideways.set(call.handle, made.handle);
          this.reply({
            kind: "guideway",
            handle: call.handle,
            refused: made.refused,
            failed: null,
          });
        } catch (error) {
          const failed = error instanceof Error ? error.message : String(error);
          this.reply({ kind: "guideway", handle: call.handle, refused: [], failed });
        }
        return;
      }
      case "envelope": {
        const guideway = this.guideways.get(call.guideway);
        try {
          const made =
            guideway === undefined ? "refused" : kernel.envelopeNew(guideway, call.sections);
          this.envelopes.set(call.handle, typeof made === "number" ? made : null);
          const built = typeof made === "number";
          const before = call.follows ? this.envelopes.get(call.follows.handle) : null;
          if (typeof made === "number" && call.follows && typeof before === "number") {
            this.envelopes.delete(call.follows.handle);
            kernel.envelopeFollow(made, before, call.follows.jobs);
          }
          this.reply({ kind: "envelope", handle: call.handle, made: built, failed: null });
        } catch (error) {
          const failed = error instanceof Error ? error.message : String(error);
          this.envelopes.set(call.handle, null);
          this.reply({ kind: "envelope", handle: call.handle, made: false, failed });
        }
        const envelope = this.envelopes.get(call.handle);
        if (call.follows && typeof envelope === "number") {
          this.followsOwed.push({ handle: call.handle, envelope });
          this.settleFollows(this.background ? this.now() + FOLLOW_MS : Infinity);
        }
        return;
      }
      case "check": {
        const envelope = this.envelopes.get(call.handle) ?? null;
        this.cancelOwedClearance(call.handle);
        if (call.each) {
          const batch: ClearanceBatch = {
            call,
            at: 0,
            sent: 0,
            running: false,
            verdicts: [],
          };
          if (envelope === null) {
            for (let k = 0; k < call.parts.counts.length; k++) batch.verdicts.push(CLEAR_VERDICT);
          } else if (this.background) {
            this.clearancesOwed.push({
              handle: call.handle,
              envelope,
              job: call.job,
              units: call.units,
              batch,
            });
            return;
          } else {
            while (!this.nextClearance(envelope, batch)) {
              let verdict = kernel.envelopeCheckResume(envelope, call.units);
              while (verdict === null) verdict = kernel.envelopeCheckResume(envelope, call.units);
              batch.running = false;
              batch.verdicts.push(verdict);
            }
          }
          this.reply(clearanceReply(call.job, CLEAR_VERDICT, batch));
          return;
        }
        if (envelope !== null && this.background) {
          const verdict = this.startCheck(envelope, call, 0, call.parts.counts.length, 0);
          if (verdict === null) {
            this.clearancesOwed.push({
              handle: call.handle,
              envelope,
              job: call.job,
              units: call.units,
              batch: null,
            });
            return;
          }
          this.reply({ kind: "clearance", job: call.job, verdict });
          return;
        }
        const verdict = envelope === null ? CLEAR_VERDICT : this.checked(envelope, call);
        this.reply({ kind: "clearance", job: call.job, verdict });
        return;
      }
      case "outline": {
        const envelope = this.envelopes.get(call.handle) ?? null;
        if (envelope !== null && this.background) {
          this.outlinesOwed.push({ handle: call.handle, envelope, call });
          return;
        }
        const segments = envelope === null ? NO_SEGMENTS : outlined(kernel, envelope, call);
        this.reply(
          envelope === null
            ? { kind: "outline", job: call.job, segments: NO_SEGMENTS, routes: NO_ROUTES }
            : outlineReply(kernel, call.job, segments),
        );
        return;
      }
      case "passing": {
        const envelope = this.envelopes.get(call.handle) ?? null;
        const guideway = this.guideways.get(call.guideway);
        if (envelope === null || guideway === undefined) {
          this.reply({
            kind: "passing",
            job: call.job,
            result: new Float64Array(0),
            failed: "the trains' envelope is no longer available",
          });
          return;
        }
        if (this.background) {
          this.passingOwed.push({ handle: call.handle, envelope, guideway, call });
          return;
        }
        let reply = this.passingStep(envelope, guideway, call);
        while (reply === null) reply = this.passingStep(envelope, guideway, call);
        this.reply(reply);
        return;
      }
      case "dropGuideway": {
        const guideway = this.guideways.get(call.handle);
        if (guideway !== undefined) kernel.guidewayDrop(guideway);
        this.guideways.delete(call.handle);
        return;
      }
      case "dropEnvelope": {
        const envelope = this.envelopes.get(call.handle);
        if (envelope !== undefined && envelope !== null) kernel.envelopeDrop(envelope);
        this.envelopes.delete(call.handle);
        return;
      }
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled envelope call ${String(unhandled)}`);
      }
    }
  }

  private readonly reheld: number[] = [];
  private readonly settledSupport: number[] = [];
  private readonly noteReheld = (node: number): void => {
    this.reheld.push(node);
  };
  private readonly noteSupport = (node: number, support: number): void => {
    this.settledSupport.push(node, support);
  };

  private slantedOf(body: number): object {
    return this.search.slantedOf(this.body(body));
  }

  private bodyBuild(ticket: number, facts: BodyFacts): void {
    const kernel = this.kernel;
    kernel.mirror(this.search.shapes);
    const jobs = new ModelJobs();
    let volumes = -1;
    if (!facts.prebuiltVolumes) {
      volumes = jobs.jobs.length;
      stageModelVolumes(jobs, facts);
    }
    let studs = -1;
    if (!facts.prebuiltStuds) {
      stageStudSolids(jobs, {
        instances: facts.instances,
        parts: facts.studParts,
        tables: facts.tables,
        primitiveBoxes: facts.primitiveBoxes,
      });
      studs = jobs.jobs.length - 1;
    }
    const boxCount = Math.floor(facts.partBoxes.length / PART_BOX_INTS);
    let boxes = -1;
    if (!facts.prebuiltBoxes && boxCount > 0) {
      const length = boxCount * PART_BOX_INTS;
      const { floats } = jobs.modelStage(1, length);
      for (let k = 0; k < length; k++) floats[k] = facts.partBoxes[k] ?? 0;
      boxes = jobs.modelCall(MODEL_BOXES, boxCount);
    }
    const shapes = this.mainShapes();
    const out = kernel.modelTable({
      ...stageModelTable(facts.tables, facts.instances, shapes),
      jobs: jobs.jobs,
    });
    this.editorReply(ticket, { op: "bodyBuild", out, volumes, studs, boxes });
  }

  private mainShapes(): KernelShapes {
    const shapes = this.search.shapes;
    const workerOf = this.workerShapeOf;
    if (workerOf.every((worker, main) => worker === main)) return shapes;
    const view = this.mainShapeView;
    for (let main = view.count; main < workerOf.length; main++) {
      const worker = workerOf[main] ?? main;
      const from = shapes.firstSection(worker);
      const sections = Array.from({ length: shapes.sectionCount(worker) }, (_, k) => from + k);
      const copied = view.add(
        shapes.caps(worker),
        shapes.slides(worker),
        sections.map((s) => shapes.internedCode(s)),
        sections.map((s) => shapes.internedSize(s)),
        sections.map((s) => shapes.span(s)),
        shapes.groupName(worker),
      );
      view.twin(
        copied,
        shapes.twinRole(worker),
        shapes.spanLead(worker),
        shapes.spanReach(worker),
        shapes.twinFamily(worker),
      );
    }
    return view;
  }

  private editorReply(ticket: number, answer: EditorAnswer): void {
    const firstShape = this.announced;
    const shapes = this.announce();
    this.announced = this.search.shapes.count;
    this.reply({ kind: "editor", ticket, answer, firstShape, shapes });
  }

  private readonly coverSets = new Map<number, Float64Array>();
  private readonly loadedCovers = new Set<number>();

  private loadCover(id: number, op: number): void {
    const edges = this.coverSets.get(id);
    if (edges === undefined)
      throw new Error("the layout engine lost the tables it was asked to cover with");
    const kernel = this.kernel;
    const at = kernel.coverStage(edges.length);
    const floats = kernel.coverFloats();
    for (let i = 0; i < edges.length; i++) floats[at + i] = edges[i] ?? Number.NaN;
    const load = op === COVER_SEAMS ? COVER_LOAD_SEAMS : COVER_LOAD;
    kernel.cover(load, id, edges.length / 4, 0, true);
    this.loadedCovers.add(id);
  }

  private readonly trackQuestion = new TrackQuestionReader();

  private planCoverage(
    call: Extract<EngineCall, { op: "planCoverage" }>,
  ): Extract<EditorAnswer, { op: "planCoverage" }> {
    const kernel = this.kernel;
    for (let s = 0; s < call.setIds.length; s++) {
      const from = call.setStarts[s] ?? 0;
      const to = call.setStarts[s + 1] ?? from;
      const id = call.setIds[s] ?? 0;
      this.coverSets.set(id, call.setEdges.slice(from, to));
      this.loadedCovers.delete(id);
    }
    const covers = call.covers;
    const status: number[] = [];
    const out: number[] = [];
    const outStarts: number[] = [0];
    let at = 0;
    while (at < covers.length) {
      const id = covers[at] ?? 0;
      const op = covers[at + 1] ?? 0;
      const count = covers[at + 2] ?? 0;
      const by = covers[at + 3] ?? 0;
      const length = covers[at + 4] ?? 0;
      const subjects = at + COVER_HEADER;
      at = subjects + length;
      if (!this.loadedCovers.has(id)) this.loadCover(id, op);
      let staged = kernel.coverStage(Math.max(length, COVER_ROOM_FLOATS));
      let floats = kernel.coverFloats();
      for (let i = 0; i < length; i++) floats[staged + i] = covers[subjects + i] ?? Number.NaN;
      let answer = kernel.cover(op, id, count, by, false);
      if (answer === UNKNOWN_COVER_SET) {
        this.loadCover(id, op);
        staged = kernel.coverStage(Math.max(length, COVER_ROOM_FLOATS));
        floats = kernel.coverFloats();
        for (let i = 0; i < length; i++) floats[staged + i] = covers[subjects + i] ?? Number.NaN;
        answer = kernel.cover(op, id, count, by, false);
        if (answer === UNKNOWN_COVER_SET)
          throw new Error("the layout engine lost the tables it was asked to cover with");
      }
      if (op === COVER_PIECES && answer > 0) kernel.coverStage(0);
      const from = kernel.coverAt();
      const view = kernel.coverFloats();
      const span =
        op === COVER_SEAMS
          ? answer
          : Math.max(length, COVER_ROOM_FLOATS, op === COVER_PIECES && answer > 0 ? answer * 4 : 0);
      for (let i = 0; i < span; i++) out.push(view[from + i] ?? Number.NaN);
      status.push(answer);
      outStarts.push(out.length);
    }
    const tracks: number[] = [];
    const trackStarts: number[] = [0];
    const question = this.trackQuestion;
    for (let t = 0; t < call.tracks.count; t++) {
      question.read(call.tracks, t);
      const found = kernel.trackPlanStaged(question.words, question.floats);
      for (let k = 0; k < found.length; k++) tracks.push(found[k] ?? 0);
      trackStarts.push(tracks.length);
    }
    return {
      op: "planCoverage",
      status: Int32Array.from(status),
      out: Float64Array.from(out),
      outStarts: Uint32Array.from(outStarts),
      tracks: Int32Array.from(tracks),
      trackStarts: Uint32Array.from(trackStarts),
    };
  }

  private engine(call: EngineCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "supportSet":
        kernel.supportSet(call.node, call.anchored, call.holders, call.holders.length);
        return;
      case "supportRemove":
        kernel.supportRemove(call.node);
        return;
      case "supportClear":
        kernel.supportClear();
        this.reheld.length = 0;
        return;
      case "supportReplace":
        kernel.supportHoldees(call.node, this.noteReheld);
        return;
      case "supportSettle": {
        this.settledSupport.length = 0;
        kernel.supportSettle(this.noteSupport);
        this.reply({
          kind: "support",
          reheld: this.reheld.splice(0),
          settled: [...this.settledSupport],
        });
        return;
      }
      case "studdedRest":
        this.reply({
          kind: "studdedRest",
          ticket: call.ticket,
          rests: kernel.trackStuddedRest(
            this.trackEngine().clearance(call.tops),
            call.outline,
            call.cells,
            call.cells.length / 2,
          ),
        });
        return;
      case "ladder":
        this.reply({
          kind: "ladder",
          ticket: call.ticket,
          laid: [...kernel.trackLadder(call.ladder)],
        });
        return;
      case "heldBy":
        this.editorReply(call.ticket, {
          op: "heldBy",
          connections: this.search.heldBy(call.asked),
        });
        return;
      case "recheckNeighbours":
        this.editorReply(call.ticket, {
          op: "recheckNeighbours",
          neighbours: this.search.recheckNeighbours(call.owner),
        });
        return;
      case "slantedHold": {
        const { model } = this.body(call.body);
        kernel.mirror(this.search.shapes);
        kernel.holdSlanted(
          this.slantedOf(call.body),
          { packed: call.raw, registeredMatrices: () => modelMatrices(model) },
          call.slanted,
        );
        return;
      }
      case "slantedRelease":
        kernel.releaseSlanted(this.slantedOf(call.body));
        return;
      case "slantedParts":
        for (const part of call.solids) kernel.ensureSolid(part, this.solid(part));
        kernel.holdSlantedParts(this.slantedOf(call.body), call.parts);
        return;
      case "slantedOpen": {
        kernel.mirror(this.search.shapes);
        const openings: SlantedOpening[] = [];
        const held = this.slantedOf(call.held);
        const open = kernel.holdSlantedOpen(held);
        openings.push({
          body: kernel.slantedBodyOf(held) ?? null,
          open: open === null ? null : open.slice(),
          openCount: kernel.slantedOpenCount(held),
        });
        for (const body of call.placed) {
          const placed = this.slantedOf(body);
          openings.push({
            body: kernel.slantedBodyOf(placed) ?? null,
            open: null,
            openCount: kernel.slantedOpenCount(placed),
          });
        }
        this.editorReply(call.ticket, { op: "slantedOpen", openings });
        return;
      }
      case "slantedSeat": {
        const seat = kernel.slantedSeat(call.staged);
        this.editorReply(call.ticket, {
          op: "slantedSeat",
          seat: seat === null ? null : seat.slice(),
        });
        return;
      }
      case "slantedSettle":
        this.editorReply(call.ticket, {
          op: "slantedSettle",
          settled: kernel.slantedSettle(call.staged).slice(),
        });
        return;
      case "slantedJoints": {
        const held = this.slantedOf(call.body);
        const joints =
          call.withdrawn.length === 0
            ? kernel.slantedJoints(held, call.pose)
            : this.search.withdrawn(new Set(call.withdrawn), () =>
                kernel.slantedJoints(held, call.pose),
              );
        this.editorReply(call.ticket, {
          op: "slantedJoints",
          joints: joints.slice(0, kernel.slantedJointLength()),
        });
        return;
      }
      case "boxSeat": {
        const answer = new Int32Array(BOX_SEAT_ANSWER_WORDS);
        const seated = this.search.boxSeat(
          this.model(call.model),
          call.rot,
          call.ray,
          call.reach,
          answer,
        );
        this.editorReply(call.ticket, { op: "boxSeat", seated, answer });
        return;
      }
      case "unseatableWarm":
        kernel.unseatableOwner(call.held, [], 0);
        return;
      case "unseatableOwner":
        this.editorReply(call.ticket, {
          op: "unseatableOwner",
          owner: kernel.unseatableOwner(call.held, call.placed, call.placed.length),
        });
        return;
      case "tileAlign": {
        const aligned = new Int32Array(TILE_ALIGN_OUT_WORDS);
        kernel.tileAlign(call.input, aligned);
        this.editorReply(call.ticket, { op: "tileAlign", aligned });
        return;
      }
      case "tilingFill": {
        const cover: TilingCover = { bare: 0, tiles: new Int32Array(0) };
        kernel.tilingFill(call.input, cover);
        this.editorReply(call.ticket, {
          op: "tilingFill",
          bare: cover.bare,
          tiles: cover.tiles,
          existing: cover.existing ?? 0,
        });
        return;
      }
      case "holdFootprints":
        kernel.holdFootprints(footprintsOf(call.words, call.floats));
        return;
      case "releaseFootprints":
        kernel.releaseFootprints();
        return;
      case "compareFootprints": {
        const changes = new VersionChanges();
        kernel.compareFootprints(footprintsOf(call.words, call.floats), call.guideY, changes);
        this.editorReply(call.ticket, {
          op: "compareFootprints",
          added: changes.added,
          removed: changes.removed,
          moved: changes.moved,
          segments: changes.segments.slice(0, changes.segmentCount * FOOTPRINT_SEGMENT_FLOATS),
        });
        return;
      }
      case "bodyBuild":
        this.bodyBuild(call.ticket, call.facts);
        return;
      case "shapeMate": {
        kernel.mateShapes(this.mainShapes());
        this.editorReply(call.ticket, {
          op: "shapeMate",
          out: kernel.modelMate(call.male, call.female, call.offset).slice(),
        });
        return;
      }
      case "planCoverage":
        this.editorReply(call.ticket, this.planCoverage(call));
        return;
      case "runFrameJudge": {
        let output: Float64Array;
        try {
          output = call.fit ? kernel.fitSurfaces(call.input) : kernel.runFrame(call.input);
        } catch {
          output = new Float64Array(0);
        }
        this.editorReply(call.ticket, { op: "runFrameJudge", output });
        return;
      }
      case "upperParts": {
        let output: Float64Array | null;
        try {
          output = kernel.upperParts(call.input);
        } catch {
          output = null;
        }
        this.editorReply(call.ticket, { op: "upperParts", output });
        return;
      }
      case "verticalGaps":
        this.editorReply(call.ticket, {
          op: "verticalGaps",
          gaps: kernel.verticalGaps(call.input),
        });
        return;
      case "crossingCheck": {
        let output: Float64Array;
        try {
          output = kernel.crossingCheck(call.input);
        } catch {
          output = new Float64Array(0);
        }
        this.editorReply(call.ticket, { op: "crossingCheck", output });
        return;
      }
      case "playObstacles": {
        let output: Float64Array | null;
        try {
          output = kernel.playObstacles(call.query);
        } catch {
          output = null;
        }
        this.editorReply(call.ticket, { op: "playObstacles", output });
        return;
      }
      case "modelBuild":
        kernel.mirror(this.search.shapes);
        this.editorReply(call.ticket, { op: "modelBuild", out: kernel.modelTable(call.staged) });
        return;
      case "boundsGrow": {
        const b = call.bounds;
        const growth: BoundsGrowth = kernel.boundsGrow(
          b[0] ?? 0,
          b[1] ?? 0,
          b[2] ?? 0,
          b[3] ?? 0,
          b[4] ?? 0,
          b[5] ?? 0,
          b[6] ?? 0,
          b[7] ?? 0,
          b[8] ?? 0,
        );
        this.editorReply(call.ticket, { op: "boundsGrow", growth });
        return;
      }
      case "guidewayRiding": {
        const { handle } = kernel.guidewayNew(call.guideway);
        try {
          const riding = kernel.guidewayRiding(
            handle,
            call.rails,
            call.identified,
            call.edges,
            call.chosen,
            call.models,
            call.vehicles,
            this.search.shapes,
            call.bands,
          );
          this.editorReply(call.ticket, { op: "guidewayRiding", riding });
        } finally {
          kernel.guidewayDrop(handle);
        }
        return;
      }
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled engine call ${String(unhandled)}`);
      }
    }
  }

  private closure(call: ClosureCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "clearanceNew":
        this.clearances.set(call.handle, kernel.clearanceNew());
        return;
      case "clearanceTruncate":
        kernel.clearanceTruncate(handleOf(this.clearances, call.handle), call.count);
        return;
      case "clearanceAdd":
        kernel.clearanceAdd(handleOf(this.clearances, call.handle), call.outlines);
        return;
      case "clearanceDrop":
        kernel.clearanceDrop(handleOf(this.clearances, call.handle));
        this.clearances.delete(call.handle);
        return;
      case "kitNew":
        this.kits.set(call.handle, kernel.trackKitNew(call.kit));
        return;
      case "kitDrop":
        kernel.trackKitDrop(handleOf(this.kits, call.handle));
        this.kits.delete(call.handle);
        return;
      case "begin": {
        const { begin } = call;
        const track = this.trackEngine();
        this.jobs.set(
          call.job,
          kernel.closureBegin({
            ...begin,
            kit: track.kit(begin.kit),
            clearance: track.clearance(begin.clearance),
            studlessTops: track.clearance(begin.studlessTops),
          }),
        );
        return;
      }
      case "advance": {
        const handle = handleOf(this.jobs, call.job);
        let prefetch = this.closurePrefetch.get(call.job);
        if (!prefetch) {
          prefetch = { answers: new Map(), clearing: new Map(), support: true };
          this.closurePrefetch.set(call.job, prefetch);
        }
        let status: KernelClosureStatus = kernel.closureAdvance(handle, call.budget, this.query);
        while (status === "support" || status === "clearing") {
          const key = closureQueryKey(status, this.query);
          const known = prefetch.answers.get(key);
          if (!known) break;
          prefetch.answers.delete(key);
          const left = this.query[SUPPORT_QUERY_WORK_LEFT] ?? 0;
          if (left <= 0) {
            prefetch.answers.set(key, known);
            status = "pending";
            break;
          }
          kernel.closureAnswer(handle, known.supported, {
            ids: known.skips,
            length: known.skips.length,
          });
          status = kernel.closureAdvance(handle, left, this.query);
        }
        const stepped = this.stepped;
        stepped.job = call.job;
        stepped.status = status;
        stepped.run = status === "exact" ? kernel.closureRun() : NO_RUN;
        stepped.blocker = status === "blocked" ? kernel.closureBlocker() : 0;
        stepped.ahead =
          status === "support" || status === "clearing"
            ? this.closureAhead(handle, status, prefetch)
            : NO_CLOSURE_AHEAD;
        this.reply(stepped);
        return;
      }
      case "answer": {
        kernel.closureAnswer(handleOf(this.jobs, call.job), call.supported, {
          ids: call.skips,
          length: call.skips.length,
        });
        const prefetch = this.closurePrefetch.get(call.job);
        if (prefetch) {
          const current = prefetch.current;
          if (current)
            rememberClosureAnswer(prefetch, current.status, current.query, call.supported);
          prefetch.current = null;
          for (const answer of call.ahead ?? []) {
            prefetch.answers.set(closureQueryKey(answer.status, answer.query), answer);
            rememberClosureAnswer(prefetch, answer.status, answer.query, answer.supported);
          }
        }
        return;
      }
      case "drop":
        kernel.closureDrop(handleOf(this.jobs, call.job));
        this.jobs.delete(call.job);
        this.closurePrefetch.delete(call.job);
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled closure call ${String(unhandled)}`);
      }
    }
  }

  private closureAhead(
    handle: number,
    status: "support" | "clearing",
    prefetch: ClosurePrefetch,
  ): ReadonlyArray<ClosureAhead> {
    const kernel = this.kernel;
    prefetch.current = { status, query: this.query.slice() };
    const found = new Map<string, ClosureAhead>();
    const primary = closureQueryKey(status, this.query);
    for (let branch = 0; branch < 2 && found.size < CLOSURE_AHEAD; branch++) {
      const copy = kernel.closureClone(handle);
      try {
        const query = this.query.slice();
        let current: KernelClosureStatus = status;
        let budget = CLOSURE_AHEAD_WORK;
        while ((current === "support" || current === "clearing") && budget > 0) {
          const key = closureQueryKey(current, query);
          const known = prefetch.answers.get(key);
          if (known) {
            kernel.closureAnswer(copy, known.supported, {
              ids: known.skips,
              length: known.skips.length,
            });
          } else {
            if (key !== primary && !found.has(key)) {
              if (found.size >= CLOSURE_AHEAD) break;
              found.set(key, { status: current, query: query.slice() });
            }
            const blocker = query[CLEAR_QUERY_BLOCKER] ?? -1;
            const predicted =
              current === "clearing" ? (prefetch.clearing.get(blocker) ?? true) : prefetch.support;
            kernel.closureAnswer(copy, branch === 0 ? predicted : !predicted);
          }
          current = kernel.closureAdvance(copy, budget, query);
          budget =
            current === "support" || current === "clearing"
              ? (query[SUPPORT_QUERY_WORK_LEFT] ?? 0)
              : 0;
        }
      } finally {
        kernel.closureDrop(copy);
      }
      if (found.size >= CLOSURE_AHEAD / 2) break;
    }
    return [...found.values()];
  }

  private proposals(proposals: KernelProposals | null): void {
    const words = this.words;
    if (proposals === null) {
      words.push(ABSENT);
      return;
    }
    words.push(proposals.completions.length);
    for (const completion of proposals.completions) {
      words.push(completion.part);
      words.pose(completion.pose);
      words.push(completion.orientation);
      for (const k of completion.offset) words.push(k);
      for (const [placement, connector] of completion.joins) {
        words.push(placement);
        words.push(connector);
      }
      for (const k of completion.rank) words.push(k);
    }
    words.push(proposals.unmet.length);
    for (const joins of proposals.unmet) {
      for (const [placement, connector] of joins) {
        words.push(placement);
        words.push(connector);
      }
    }
  }
}

interface ClearanceBatch {
  readonly call: Extract<EnvelopeCall, { op: "check" }>;
  at: number;
  sent: number;
  running: boolean;
  readonly verdicts: KernelClearance[];
}

function clearanceReply(
  job: number,
  verdict: KernelClearance,
  batch: ClearanceBatch | null,
  more = false,
): EnvelopeReply {
  if (batch === null) return { kind: "clearance", job, verdict };
  const from = batch.sent;
  const verdicts = batch.verdicts.slice(from);
  batch.sent = batch.verdicts.length;
  return more
    ? { kind: "clearance", job, verdict, verdicts, from, more }
    : { kind: "clearance", job, verdict, verdicts, from };
}

function outlined(
  kernel: LayoutKernel,
  envelope: number,
  call: Extract<EnvelopeCall, { op: "outline" }>,
): Float64Array {
  let segments = kernel.envelopeOutline(envelope, call.stepLdu, call.pairs);
  while (segments === null) segments = kernel.envelopeOutline(envelope, call.stepLdu, call.pairs);
  return segments;
}

function footprintsOf(words: Uint32Array, floats: Float64Array): FootprintColumns {
  const columns = new FootprintColumns();
  columns.words = words.slice();
  columns.floats = floats.slice();
  columns.wordCount = words.length;
  columns.floatCount = floats.length;
  return columns;
}

function outlineReply(kernel: LayoutKernel, job: number, segments: Float64Array): EnvelopeReply {
  const routes = kernel.envelopeOutlineRoutes(segments.length / ENVELOPE_SEGMENT_FLOATS);
  return { kind: "outline", job, segments: segments.slice(), routes };
}

function handleOf(handles: ReadonlyMap<number, number>, handle: number): number {
  const found = handles.get(handle);
  if (found === undefined) throw new RangeError(`the layout worker has no handle ${handle}`);
  return found;
}

function pushRef(words: LayoutWords, ref: NetworkEndRef | null): void {
  words.push(ref?.owner ?? ABSENT);
  words.push(ref?.piece ?? ABSENT);
  words.push(ref?.end ?? ABSENT);
}

function sameIds(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function copySet(from: ReadonlySet<number>, to: Set<number>): void {
  if (from.size === 0 && to.size === 0) return;
  if (sameIds(from, to)) return;
  if (to.size > 0) to.clear();
  for (const value of from) to.add(value);
}

const CLOSURE_AHEAD = 64;
const CLOSURE_AHEAD_WORK = 16384;
const NO_CLOSURE_AHEAD: ReadonlyArray<ClosureAhead> = [];

interface ClosurePrefetch {
  readonly answers: Map<string, ClosureAheadAnswer>;
  readonly clearing: Map<number, boolean>;
  support: boolean;
  current?: ClosureAhead | null;
}

function closureQueryKey(status: "support" | "clearing", query: Int32Array): string {
  const words: number[] = [];
  for (let k = 0; k < SUPPORT_QUERY_WORK_LEFT; k++) words.push(query[k] ?? 0);
  if (status === "clearing") {
    for (let k = CLEAR_QUERY_BLOCKER; k < CLEAR_QUERY_WORDS; k++) words.push(query[k] ?? -1);
  }
  return `${status}:${words.join(",")}`;
}

function rememberClosureAnswer(
  prefetch: ClosurePrefetch,
  status: "support" | "clearing",
  query: Int32Array,
  supported: boolean,
): void {
  if (status === "clearing") prefetch.clearing.set(query[CLEAR_QUERY_BLOCKER] ?? -1, supported);
  else prefetch.support = supported;
}
