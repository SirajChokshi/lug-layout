import type {
  BoundsGrowth,
  PlayObstacleQuery,
  EditCheckOp,
  KernelAuthoredVehicle,
  KernelModelFrame,
  KernelRiding,
  KernelConnectorModel,
  StagedModelTable,
  TileAlignInput,
  TilingInput,
  ClosureAhead,
  ClosureAheadAnswer,
  KernelClosureBegin,
  KernelClearance,
  KernelClosureStatus,
  EnvelopeParts,
  KernelGuideway,
  KernelKit,
  KernelLadder,
  KernelLaidPiece,
  KernelTrainSection,
  KernelPose,
  LayoutPluginInfo,
  RoadCellVolumes,
  RoadHeldColumns,
  RoadPlacedBox,
} from "../layout-kernel.ts";
import type { RoadSurface } from "../road-joins.ts";
import type { PartSolid, StudSolid } from "../solid-contact.ts";
import type { NetworkMember } from "../track/track-network.ts";
import type { BodyFacts, TableColumns } from "./kernel-search-world.ts";
import type { LayoutCursor, LayoutWords } from "./layout-words.ts";
import type { PackedSlanted } from "./slanted-data.ts";
import type { TrackQuestions } from "./track-questions.ts";
import type { KernelVolumesShape } from "../layout-kernel.ts";

export const SOLID_MATRIX_WORDS = 12;

export const LAYOUT_EDIT = {
  add: 1,
  remove: 2,
  insertFixed: 3,
  removeFixed: 4,
  clear: 5,
  bridgesChanged: 6,
  pinModels: 7,
  settleWithdrawn: 8,
  cancelWalk: 9,
  ownerTop: 10,
  trackEngine: 11,
} as const;

export type LayoutEditOp = (typeof LAYOUT_EDIT)[keyof typeof LAYOUT_EDIT];

export const LAYOUT_BATCH = { edit: 0, ask: 1 } as const;

export const LAYOUT_ASK = {
  aim: 1,
  check: 2,
  accepts: 3,
  evaluate: 4,
  restingOn: 5,
  stranded: 6,
  holdingMates: 7,
  matedPartners: 8,
  partnersReaching: 9,
  partnersOfConnectors: 10,
  connections: 11,
  keepsConnectionsMoved: 12,
  overlapOf: 13,
  standsOnTable: 14,
  holeCount: 15,
  holeProposals: 16,
  trackEndCount: 17,
  trackEndPropose: 18,
  networkAmong: 19,
  networkRefs: 20,
  editCheck: 21,
  trackFitMiss: 22,
  solidsCross: 23,
  roadFit: 24,
  roadOverlap: 25,
  roadDescribe: 26,
  roadSnaps: 27,
  roadResting: 28,
  roadLift: 29,
  roadReport: 30,
  snap: 31,
  snapJoins: 32,
  hover: 33,
  roadRefill: 34,
  holeTip: 35,
  seam: 36,
  roadStreetSides: 37,
  roadsParts: 38,
  trackEngine: 39,
  modelTrack: 40,
  trackSeat: 41,
  boxSeat: 42,
  builtStudsUp: 43,
  trackSnapOver: 44,
  roadCrossing: 45,
  joinedComponents: 46,
  standsLifting: 47,
  raySeats: 49,
  groupCheck: 50,
  groupAccepts: 51,
  groupEvaluate: 52,
} as const;

export const HELD_MODELS = { scene: 0, model: 1, check: 2, clear: 3, piece: 4 } as const;

export const HELD_MODEL_EVENT = {
  blocked: 0,
  joined: 1,
  stud: 2,
  studBlocked: 3,
  pieceBlocked: 4,
  end: -1,
} as const;

export type WorkerEditCheck = EditCheckOp | "riders";

export const EDIT_CHECK_CODES: Readonly<Record<WorkerEditCheck, number>> = {
  strand: 0,
  support: 1,
  keeps: 2,
  holders: 3,
  partners: 4,
  carry: 5,
  riders: 6,
};

export const EDIT_CHECK_OPS: ReadonlyArray<WorkerEditCheck | undefined> = [
  "strand",
  "support",
  "keeps",
  "holders",
  "partners",
  "carry",
  "riders",
];

export const TRACK_ENGINE = {
  kitNew: 1,
  kitDrop: 2,
  clearanceNew: 3,
  clearanceDrop: 4,
  clearanceTruncate: 5,
  clearanceAdd: 6,
  seamKitNew: 7,
  seamsSet: 8,
  outerLoop: 9,
  outerLoopAt: 10,
  insertionsPrepare: 11,
  insertions: 12,
  straightThrough: 13,
  endFit: 14,
  branchEnd: 15,
  branchSide: 16,
  straightRun: 17,
  beside: 18,
  swap: 19,
  planRun: 20,
  roomRun: 21,
  railMeetings: 22,
  seamRuns: 23,
  dragBegin: 24,
  dragStep: 25,
  dragDrop: 26,
  dragAnswer: 27,
  dragBlocker: 28,
  dragQuery: 29,
  dragCall: 30,
  descent: 31,
  reset: 32,
  dragBlockers: 33,
  joinTargets: 34,
  strokeLines: 35,
  heldModels: 36,
  everyTurn: 37,
} as const;

const VALUE = {
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  number: 4,
  bigint: 5,
  string: 6,
  array: 7,
  object: 8,
  float64: 9,
  float32: 10,
  int32: 11,
  uint32: 12,
  int16: 13,
  uint16: 14,
  int8: 15,
  uint8: 16,
  bigint64: 17,
  biguint64: 18,
  map: 19,
  set: 20,
} as const;

export interface ValueSink {
  push(value: number): void;
}

export interface ValueSource {
  next(): number;
}

function pushText(sink: LayoutWords, text: string): void {
  sink.text(text);
}

function readText(source: ValueSource): string {
  const length = source.next();
  let text = "";
  for (let k = 0; k < length; k++) text += String.fromCharCode(source.next());
  return text;
}

function pushNumbers(sink: LayoutWords, values: ArrayLike<number>): void {
  sink.numbers(values);
}

const recordKeys = new WeakMap<object, ReadonlyArray<string>>();

function keysOf(record: Record<string, unknown>): ReadonlyArray<string> {
  let keys = recordKeys.get(record);
  if (keys === undefined) {
    keys = Object.keys(record).filter((key) => typeof record[key] !== "function");
    recordKeys.set(record, keys);
  }
  return keys;
}

const bigTexts = new Map<bigint, string>();
const BIG_TEXTS = 4096;

function pushBig(sink: LayoutWords, value: bigint): void {
  let text = bigTexts.get(value);
  if (text === undefined) {
    if (bigTexts.size >= BIG_TEXTS) bigTexts.clear();
    text = value.toString();
    bigTexts.set(value, text);
  }
  pushText(sink, text);
}

export function writeInts(
  sink: LayoutWords,
  values: Int32Array | Uint32Array,
  length: number,
): void {
  sink.ints(values instanceof Uint32Array ? VALUE.uint32 : VALUE.int32, values, length);
}

export function writeFloats(sink: LayoutWords, values: Float64Array, length: number): void {
  sink.floats(VALUE.float64, values, length);
}

export function valueLength(source: ValueSource & { at: number }): number {
  const start = source.at;
  skipValue(source);
  const length = source.at - start;
  source.at = start;
  return length;
}

function skipValue(source: ValueSource): void {
  const tag = source.next();
  switch (tag) {
    case VALUE.undefined:
    case VALUE.null:
    case VALUE.false:
    case VALUE.true:
      return;
    case VALUE.number:
      source.next();
      return;
    case VALUE.bigint:
    case VALUE.string: {
      const length = source.next();
      for (let k = 0; k < length; k++) source.next();
      return;
    }
    case VALUE.array:
    case VALUE.set: {
      const length = source.next();
      for (let k = 0; k < length; k++) skipValue(source);
      return;
    }
    case VALUE.object: {
      const length = source.next();
      for (let k = 0; k < length; k++) {
        const key = source.next();
        for (let c = 0; c < key; c++) source.next();
        skipValue(source);
      }
      return;
    }
    case VALUE.map: {
      const length = source.next();
      for (let k = 0; k < length * 2; k++) skipValue(source);
      return;
    }
    case VALUE.bigint64:
    case VALUE.biguint64: {
      const length = source.next();
      for (let k = 0; k < length; k++) {
        const text = source.next();
        for (let c = 0; c < text; c++) source.next();
      }
      return;
    }
    default: {
      const length = source.next();
      for (let k = 0; k < length; k++) source.next();
    }
  }
}

export function readIntsInto(source: LayoutCursor, into: Int32Array | Uint32Array): number {
  return source.readInto(into);
}

export function readFloatsInto(source: LayoutCursor, into: Float64Array): number {
  return source.readInto(into);
}

export function writeValue(sink: LayoutWords, value: unknown): void {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    sink.push(VALUE.undefined);
    return;
  }
  if (value === null) {
    sink.push(VALUE.null);
    return;
  }
  switch (typeof value) {
    case "boolean":
      sink.push(value ? VALUE.true : VALUE.false);
      return;
    case "number":
      sink.pair(VALUE.number, value);
      return;
    case "bigint":
      sink.push(VALUE.bigint);
      pushBig(sink, value);
      return;
    case "string":
      sink.push(VALUE.string);
      pushText(sink, value);
      return;
    case "object":
      break;
  }
  if (Array.isArray(value)) {
    sink.push(VALUE.array);
    sink.push(value.length);
    for (let k = 0; k < value.length; k++) writeValue(sink, value[k]);
    return;
  }
  if (ArrayBuffer.isView(value)) {
    if (value instanceof BigInt64Array || value instanceof BigUint64Array) {
      sink.push(value instanceof BigInt64Array ? VALUE.bigint64 : VALUE.biguint64);
      sink.push(value.length);
      for (let k = 0; k < value.length; k++) pushBig(sink, value[k] ?? 0n);
      return;
    }
    const typed = value as Float64Array;
    const tag =
      value instanceof Float64Array
        ? VALUE.float64
        : value instanceof Float32Array
          ? VALUE.float32
          : value instanceof Int32Array
            ? VALUE.int32
            : value instanceof Uint32Array
              ? VALUE.uint32
              : value instanceof Int16Array
                ? VALUE.int16
                : value instanceof Uint16Array
                  ? VALUE.uint16
                  : value instanceof Int8Array
                    ? VALUE.int8
                    : VALUE.uint8;
    sink.push(tag);
    pushNumbers(sink, typed);
    return;
  }
  if (value instanceof Map) {
    sink.push(VALUE.map);
    sink.push(value.size);
    for (const [key, item] of value) {
      writeValue(sink, key);
      writeValue(sink, item);
    }
    return;
  }
  if (value instanceof Set) {
    sink.push(VALUE.set);
    sink.push(value.size);
    for (const item of value) writeValue(sink, item);
    return;
  }
  const record = value as Record<string, unknown>;
  const keys = keysOf(record);
  sink.push(VALUE.object);
  sink.push(keys.length);
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k] ?? "";
    pushText(sink, key);
    writeValue(sink, record[key]);
  }
}

function readNumbers(source: ValueSource): number[] {
  const length = source.next();
  const values: number[] = Array.from({ length }, () => 0);
  for (let k = 0; k < length; k++) values[k] = source.next();
  return values;
}

export function readValue(source: ValueSource): unknown {
  const tag = source.next();
  switch (tag) {
    case VALUE.undefined:
      return undefined;
    case VALUE.null:
      return null;
    case VALUE.false:
      return false;
    case VALUE.true:
      return true;
    case VALUE.number:
      return source.next();
    case VALUE.bigint:
      return BigInt(readText(source));
    case VALUE.string:
      return readText(source);
    case VALUE.array: {
      const length = source.next();
      const values: unknown[] = Array.from({ length });
      for (let k = 0; k < length; k++) values[k] = readValue(source);
      return values;
    }
    case VALUE.object: {
      const length = source.next();
      const record: Record<string, unknown> = {};
      for (let k = 0; k < length; k++) {
        const key = readText(source);
        record[key] = readValue(source);
      }
      return record;
    }
    case VALUE.float64:
      return Float64Array.from(readNumbers(source));
    case VALUE.float32:
      return Float32Array.from(readNumbers(source));
    case VALUE.int32:
      return Int32Array.from(readNumbers(source));
    case VALUE.uint32:
      return Uint32Array.from(readNumbers(source));
    case VALUE.int16:
      return Int16Array.from(readNumbers(source));
    case VALUE.uint16:
      return Uint16Array.from(readNumbers(source));
    case VALUE.int8:
      return Int8Array.from(readNumbers(source));
    case VALUE.uint8:
      return Uint8Array.from(readNumbers(source));
    case VALUE.bigint64:
    case VALUE.biguint64: {
      const length = source.next();
      const values = Array.from({ length }, () => BigInt(readText(source)));
      return tag === VALUE.bigint64 ? BigInt64Array.from(values) : BigUint64Array.from(values);
    }
    case VALUE.map: {
      const length = source.next();
      const map = new Map<unknown, unknown>();
      for (let k = 0; k < length; k++) {
        const key = readValue(source);
        map.set(key, readValue(source));
      }
      return map;
    }
    case VALUE.set: {
      const length = source.next();
      const set = new Set<unknown>();
      for (let k = 0; k < length; k++) set.add(readValue(source));
      return set;
    }
    default:
      throw new RangeError(`unknown layout value ${tag}`);
  }
}

export const CONNECTOR_KIND_NAMES = ["track.end"] as const;
export const SNAP_LATTICE_NAMES = ["track", "quarter-turn"] as const;

export type ConnectorCall =
  | { readonly op: "clear" }
  | { readonly op: "place"; readonly placement: number; readonly words: Int32Array }
  | { readonly op: "hold"; readonly lattice: number; readonly words: Int32Array };

export type LayoutAskOp = (typeof LAYOUT_ASK)[keyof typeof LAYOUT_ASK];

export interface ShapeDefinitions {
  readonly caps: ReadonlyArray<number>;
  readonly slides: ReadonlyArray<boolean>;
  readonly sectionCounts: ReadonlyArray<number>;
  readonly codes: ReadonlyArray<number>;
  readonly sizes: ReadonlyArray<number>;
  readonly lengths: ReadonlyArray<number>;
  readonly groups: ReadonlyArray<string>;
  readonly widestMale?: ReadonlyArray<number>;
  readonly widestFemale?: ReadonlyArray<number>;
  readonly twinRoles?: ReadonlyArray<number>;
  readonly twinLeads?: ReadonlyArray<number>;
  readonly twinReaches?: ReadonlyArray<number>;
  readonly twinFamilies?: ReadonlyArray<string>;
}

export interface StagedModel {
  readonly count: number;
  readonly shape: Uint16Array;
  readonly gender: Uint8Array;
  readonly source: Uint8Array;
  readonly status: Uint8Array;
  readonly origin: Int32Array;
  readonly axis: Int8Array;
  readonly instance: Uint32Array;
  readonly instanceStart: Int32Array;
  readonly trackEndCount: number;
  readonly track: StagedTrack;
  readonly matrices?: Float64Array;
}

export interface StagedTrack {
  readonly pieceCount: number;
  readonly pieceInstance: Int32Array;
  readonly pieceRun: Int32Array;
  readonly pieceYPlates: Int32Array;
  readonly pieceEndStart: Int32Array;
  readonly piecePosition: Int32Array;
  readonly pieceHeading: Int32Array;
  readonly runCount: number;
  readonly endHeading: Uint8Array;
  readonly endPosition: Int32Array;
  readonly endYPlates: Int32Array;
  readonly endInstance: Int32Array;
}

export interface StagedBody {
  readonly volumes: Uint32Array;
  readonly volumeShape: KernelVolumesShape;
  readonly cells: StagedCells;
  readonly body: Uint32Array;
  readonly rest: Uint32Array;
  readonly restTops: number;
  readonly restBlocks: number;
}

export interface StagedCells {
  readonly count: number;
  readonly cellX: Int32Array;
  readonly cellZ: Int32Array;
  readonly bottomLdu: Int32Array;
  readonly topLdu: Int32Array;
  readonly minCellX: number;
  readonly minCellZ: number;
  readonly maxCellX: number;
  readonly maxCellZ: number;
}

export interface BodyDefinition {
  readonly body: number;
  readonly model: number;
  readonly item: string;
  readonly staged: StagedBody;
  readonly stagedModel: StagedModel;
}

export interface ModelDefinition {
  readonly model: number;
  readonly staged: StagedModel;
}

export type SolidFacts = Omit<PartSolid, "primitives">;

export interface LayoutFacts {
  readonly firstShape: number;
  readonly shapes: ShapeDefinitions;
  readonly models: ReadonlyArray<ModelDefinition>;
  readonly bodies: ReadonlyArray<BodyDefinition>;
  readonly forgotten: ReadonlyArray<number>;
  readonly primitives: ReadonlyArray<StudSolid> | null;
  readonly solids: ReadonlyArray<{ readonly part: number; readonly solid: SolidFacts }>;
}

export type ClosureCall =
  | { readonly op: "clearanceNew"; readonly handle: number }
  | { readonly op: "clearanceTruncate"; readonly handle: number; readonly count: number }
  | {
      readonly op: "clearanceAdd";
      readonly handle: number;
      readonly outlines: ReadonlyArray<Float64Array>;
    }
  | { readonly op: "clearanceDrop"; readonly handle: number }
  | { readonly op: "kitNew"; readonly handle: number; readonly kit: KernelKit }
  | { readonly op: "kitDrop"; readonly handle: number }
  | { readonly op: "begin"; readonly job: number; readonly begin: KernelClosureBegin }
  | { readonly op: "advance"; readonly job: number; readonly budget: number }
  | {
      readonly op: "answer";
      readonly job: number;
      readonly supported: boolean;
      readonly skips: Int32Array;
      readonly ahead?: ReadonlyArray<ClosureAheadAnswer>;
    }
  | { readonly op: "drop"; readonly job: number };

export type RoadCall =
  | { readonly op: "surface"; readonly key: number; readonly surface: RoadSurface }
  | {
      readonly op: "crossingColumns";
      readonly surface: number;
      readonly columns: RoadHeldColumns;
    }
  | { readonly op: "cells"; readonly key: number; readonly volumes: RoadCellVolumes }
  | {
      readonly op: "body";
      readonly key: number;
      readonly boxes: ArrayLike<number>;
      readonly count: number;
      readonly road: boolean;
    }
  | { readonly op: "dropBody"; readonly key: number }
  | {
      readonly op: "place";
      readonly id: number;
      readonly body: number;
      readonly pose: KernelPose;
      readonly box: RoadPlacedBox;
    }
  | { readonly op: "unplace"; readonly id: number }
  | { readonly op: "unplaceAll" }
  | {
      readonly op: "add";
      readonly id: number;
      readonly surface: number;
      readonly x: number;
      readonly z: number;
      readonly yLdu: number;
      readonly rot: number;
    }
  | { readonly op: "remove"; readonly id: number }
  | { readonly op: "clear" }
  | {
      readonly op: "touch";
      readonly minCellX: number;
      readonly minCellZ: number;
      readonly maxCellX: number;
      readonly maxCellZ: number;
    }
  | {
      readonly op: "view";
      readonly view: number;
      readonly exempt: ReadonlyArray<number>;
      readonly carryLdu: number;
    }
  | { readonly op: "dropView"; readonly view: number };

export const NO_ENVELOPE_BODY = -1;

export interface FollowedEnvelope {
  readonly handle: number;
  readonly jobs: Uint32Array;
}

export type EnvelopeCall =
  | { readonly op: "guideway"; readonly handle: number; readonly guideway: KernelGuideway }
  | {
      readonly op: "envelope";
      readonly handle: number;
      readonly guideway: number;
      readonly sections: ReadonlyArray<KernelTrainSection>;
      readonly follows: FollowedEnvelope | null;
    }
  | {
      readonly op: "check";
      readonly handle: number;
      readonly job: number;
      readonly parts: EnvelopeParts;
      readonly each?: true;
      readonly forget?: true;
      readonly budget: number;
      readonly units: number;
    }
  | {
      readonly op: "outline";
      readonly handle: number;
      readonly job: number;
      readonly stepLdu: number;
      readonly pairs: number;
    }
  | {
      readonly op: "passing";
      readonly handle: number;
      readonly guideway: number;
      readonly job: number;
      readonly budget: number;
      readonly units: number;
    }
  | { readonly op: "dropGuideway"; readonly handle: number }
  | { readonly op: "dropEnvelope"; readonly handle: number };

export type EnvelopeReply =
  | {
      readonly kind: "guideway";
      readonly handle: number;
      readonly refused: ReadonlyArray<number>;
      readonly failed: string | null;
    }
  | {
      readonly kind: "envelope";
      readonly handle: number;
      readonly made: boolean;
      readonly failed: string | null;
    }
  | { readonly kind: "standing"; readonly handle: number; readonly jobs: Uint32Array }
  | {
      readonly kind: "clearance";
      readonly job: number;
      readonly verdict: KernelClearance;
      readonly verdicts?: ReadonlyArray<KernelClearance>;
      readonly from?: number;
      readonly more?: boolean;
    }
  | {
      readonly kind: "outline";
      readonly job: number;
      readonly segments: Float64Array;
      readonly routes: Uint32Array;
    }
  | {
      readonly kind: "passing";
      readonly job: number;
      readonly result: Float64Array;
      readonly failed: string | null;
    };

export interface ClosureStepped {
  readonly kind: "closureStep";
  readonly job: number;
  readonly status: KernelClosureStatus;
  readonly query: Int32Array;
  readonly ahead?: ReadonlyArray<ClosureAhead>;
  readonly run: ReadonlyArray<number>;
  readonly blocker: number;
}

export type LayoutRequest =
  | { readonly kind: "closure"; readonly call: ClosureCall }
  | { readonly kind: "roads"; readonly call: RoadCall }
  | { readonly kind: "envelopes"; readonly call: EnvelopeCall }
  | { readonly kind: "connectors"; readonly call: ConnectorCall }
  | { readonly kind: "facts"; readonly facts: LayoutFacts }
  | { readonly kind: "laid"; readonly members: ReadonlyArray<NetworkMember> }
  | { readonly kind: "engine"; readonly call: EngineCall }
  | { readonly kind: "pins"; readonly tables: ReadonlyArray<TableColumns> }
  | { readonly kind: "batch"; readonly words: Float64Array; readonly count: number }
  | { readonly kind: "recycle"; readonly words: Float64Array };

export type LayoutReply =
  | {
      readonly kind: "ready";
      readonly protocol: number;
      readonly plugins: ReadonlyArray<LayoutPluginInfo>;
      readonly kinds: Readonly<Record<string, number | null>>;
      readonly lattices: Readonly<Record<string, number | null>>;
    }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "shapesWanted"; readonly wanted: ReadonlyArray<WantedShape> }
  | {
      readonly kind: "twins";
      readonly firstShape: number;
      readonly roles: ReadonlyArray<number>;
      readonly leads: ReadonlyArray<number>;
      readonly reaches: ReadonlyArray<number>;
      readonly families: ReadonlyArray<string>;
    }
  | {
      readonly kind: "pinned";
      readonly keys: ReadonlyArray<number | null>;
    }
  | {
      readonly kind: "answer";
      readonly op: LayoutAskOp;
      readonly generation: number;
      readonly args: Float64Array;
      readonly argCount: number;
      readonly answer: Float64Array;
      readonly answerCount: number;
      readonly firstShape: number;
      readonly shapes: ShapeDefinitions | null;
      readonly error: unknown;
    }
  | {
      readonly kind: "walked";
      readonly walk: number;
      readonly answer: Float64Array;
      readonly answerCount: number;
    }
  | Hovered
  | { readonly kind: "alive" }
  | { readonly kind: "recycle"; readonly words: Float64Array }
  | ClosureStepped
  | EnvelopeReply
  | EngineReply;

export const HOVER_REPLY = { answers: 0, lifted: 1, followUp: 2, header: 3 } as const;
export const HOVER_FOLLOW = { none: 0, now: 1, later: 2 } as const;

export interface Hovered {
  readonly kind: "hovered";
  readonly generation: number;
  readonly words: Float64Array;
  readonly count: number;
  readonly firstShape: number;
  readonly shapes: ShapeDefinitions | null;
  readonly errors: ReadonlyArray<unknown> | null;
}

export type EngineCall =
  | {
      readonly op: "supportSet";
      readonly node: number;
      readonly anchored: boolean;
      readonly holders: Uint32Array;
    }
  | { readonly op: "supportRemove"; readonly node: number }
  | { readonly op: "supportClear" }
  | { readonly op: "supportReplace"; readonly node: number }
  | { readonly op: "supportSettle" }
  | {
      readonly op: "studdedRest";
      readonly ticket: number;
      readonly tops: number;
      readonly outline: Float64Array;
      readonly cells: Uint32Array;
    }
  | { readonly op: "ladder"; readonly ticket: number; readonly ladder: KernelLadder }
  | { readonly op: "heldBy"; readonly ticket: number; readonly asked: Int32Array }
  | { readonly op: "recheckNeighbours"; readonly ticket: number; readonly owner: number }
  | {
      readonly op: "slantedHold";
      readonly body: number;
      readonly raw: PackedSlanted;
      readonly slanted: boolean;
    }
  | { readonly op: "slantedRelease"; readonly body: number }
  | {
      readonly op: "slantedParts";
      readonly body: number;
      readonly parts: Float64Array;
      readonly solids: Int32Array;
    }
  | {
      readonly op: "slantedOpen";
      readonly ticket: number;
      readonly held: number;
      readonly placed: Int32Array;
    }
  | { readonly op: "slantedSeat"; readonly ticket: number; readonly staged: Float64Array }
  | { readonly op: "slantedSettle"; readonly ticket: number; readonly staged: Float64Array }
  | {
      readonly op: "slantedJoints";
      readonly ticket: number;
      readonly body: number;
      readonly pose: KernelPose;
      readonly withdrawn: Float64Array;
    }
  | {
      readonly op: "boxSeat";
      readonly ticket: number;
      readonly model: number;
      readonly rot: number;
      readonly ray: Float64Array;
      readonly reach: number;
    }
  | { readonly op: "unseatableWarm"; readonly held: KernelConnectorModel }
  | {
      readonly op: "unseatableOwner";
      readonly ticket: number;
      readonly held: KernelConnectorModel;
      readonly placed: ReadonlyArray<KernelConnectorModel>;
    }
  | { readonly op: "tileAlign"; readonly ticket: number; readonly input: TileAlignInput }
  | { readonly op: "tilingFill"; readonly ticket: number; readonly input: TilingInput }
  | { readonly op: "holdFootprints"; readonly words: Uint32Array; readonly floats: Float64Array }
  | { readonly op: "releaseFootprints" }
  | {
      readonly op: "compareFootprints";
      readonly ticket: number;
      readonly words: Uint32Array;
      readonly floats: Float64Array;
      readonly guideY: number;
    }
  | { readonly op: "modelBuild"; readonly ticket: number; readonly staged: StagedModelTable }
  | {
      readonly op: "planCoverage";
      readonly ticket: number;
      readonly setIds: Uint32Array;
      readonly setEdges: Float64Array;
      readonly setStarts: Uint32Array;
      readonly covers: Float64Array;
      readonly tracks: TrackQuestions;
    }
  | {
      readonly op: "runFrameJudge";
      readonly ticket: number;
      readonly input: Float64Array;
      readonly fit?: true;
    }
  | { readonly op: "upperParts"; readonly ticket: number; readonly input: Float64Array }
  | { readonly op: "verticalGaps"; readonly ticket: number; readonly input: Float64Array }
  | { readonly op: "crossingCheck"; readonly ticket: number; readonly input: Float64Array }
  | { readonly op: "playObstacles"; readonly ticket: number; readonly query: PlayObstacleQuery }
  | { readonly op: "bodyBuild"; readonly ticket: number; readonly facts: BodyFacts }
  | {
      readonly op: "shapeMate";
      readonly ticket: number;
      readonly male: number;
      readonly female: number;
      readonly offset: number;
    }
  | { readonly op: "boundsGrow"; readonly ticket: number; readonly bounds: Float64Array }
  | {
      readonly op: "guidewayRiding";
      readonly ticket: number;
      readonly guideway: KernelGuideway;
      readonly rails: Uint32Array;
      readonly identified: Uint32Array;
      readonly edges: Float64Array;
      readonly chosen: Uint32Array;
      readonly models: ReadonlyArray<KernelModelFrame>;
      readonly vehicles: ReadonlyArray<KernelAuthoredVehicle>;
      readonly bands: ReadonlyArray<readonly [string, string] | null>;
    };

export type EngineReply =
  | {
      readonly kind: "support";
      readonly reheld: ReadonlyArray<number>;
      readonly settled: ReadonlyArray<number>;
    }
  | { readonly kind: "studdedRest"; readonly ticket: number; readonly rests: boolean }
  | {
      readonly kind: "ladder";
      readonly ticket: number;
      readonly laid: ReadonlyArray<KernelLaidPiece>;
    }
  | {
      readonly kind: "editor";
      readonly ticket: number;
      readonly answer: EditorAnswer;
      readonly firstShape?: number;
      readonly shapes?: ShapeDefinitions | null;
    };

export interface WantedShape {
  readonly body: number;
  readonly instance: number;
}

export interface SlantedOpening {
  readonly body: readonly [number, number] | null;
  readonly open: Float64Array | null;
  readonly openCount: number;
}

export type EditorAnswer =
  | { readonly op: "heldBy"; readonly connections: Int32Array }
  | { readonly op: "recheckNeighbours"; readonly neighbours: Int32Array }
  | { readonly op: "slantedOpen"; readonly openings: ReadonlyArray<SlantedOpening> }
  | { readonly op: "slantedSeat"; readonly seat: Float64Array | null }
  | { readonly op: "slantedSettle"; readonly settled: Float64Array }
  | { readonly op: "slantedJoints"; readonly joints: Float64Array }
  | { readonly op: "boxSeat"; readonly seated: boolean; readonly answer: Int32Array }
  | { readonly op: "unseatableOwner"; readonly owner: number }
  | { readonly op: "tileAlign"; readonly aligned: Int32Array }
  | {
      readonly op: "tilingFill";
      readonly bare: number;
      readonly tiles: Int32Array;
      readonly existing: number;
    }
  | {
      readonly op: "compareFootprints";
      readonly added: number;
      readonly removed: number;
      readonly moved: number;
      readonly segments: Float64Array;
    }
  | { readonly op: "modelBuild"; readonly out: Uint32Array }
  | {
      readonly op: "planCoverage";
      readonly status: Int32Array;
      readonly out: Float64Array;
      readonly outStarts: Uint32Array;
      readonly tracks: Int32Array;
      readonly trackStarts: Uint32Array;
    }
  | { readonly op: "runFrameJudge"; readonly output: Float64Array }
  | { readonly op: "upperParts"; readonly output: Float64Array | null }
  | { readonly op: "verticalGaps"; readonly gaps: Float64Array }
  | { readonly op: "crossingCheck"; readonly output: Float64Array }
  | { readonly op: "playObstacles"; readonly output: Float64Array | null }
  | { readonly op: "shapeMate"; readonly out: Int32Array }
  | {
      readonly op: "bodyBuild";
      readonly out: Uint32Array;
      readonly volumes: number;
      readonly studs: number;
      readonly boxes: number;
    }
  | { readonly op: "boundsGrow"; readonly growth: BoundsGrowth }
  | { readonly op: "guidewayRiding"; readonly riding: KernelRiding };
