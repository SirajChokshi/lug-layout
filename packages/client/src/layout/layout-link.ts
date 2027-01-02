import {
  HOVER_FOLLOW,
  UNSEATABLE_CONNECTOR_FLOATS,
  UNSEATABLE_SECTION_FLOATS,
  type KernelEncodedConnectors,
  HOVER_REPLY,
  EDIT_CHECK_CODES,
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  LAYOUT_PROTOCOL,
  TRACK_ENGINE,
  readValue,
  valueLength,
  writeFloats,
  writeInts,
  writeValue,
  TrackDrag,
  PLAN_PIECE_WORDS,
  PLAN_PIECE_FLOATS,
  PLAN_ROOM_FLOATS,
  TRACK_DRAG_PROJECT,
  TRACK_DRAG_SHORT_CROSSING_APPROACH,
  TRACK_DRAG_RAMP_KIT,
  TRACK_DRAG_RAMP_BAND,
  TRACK_DRAG_RAMP_DRAG,
  keepsDragJob,
  bindShapeMates,
  useSeamEngine,
  PLAN_ASK_BOUNDS_SEAM,
  type WorkerEditCheck,
  PLAN_ASK_TABLES,
  PLAN_ASK_MARKS,
  type LayoutKernel,
  type ModelJob,
  SOLID_MATRIX_WORDS,
  LayoutCursor,
  LayoutWords,
  stagedBodyWords,
  stagedRestWords,
  stagedVolumeWords,
  type BodyDefinition,
  type BodyFacts,
  type ClosureCall,
  type ClosureStepped,
  type ConnectorCall,
  type EnvelopeCall,
  type EnvelopeReply,
  type EngineCall,
  type EngineReply,
  type EditorAnswer,
  type SlantedOpening,
  type WantedShape,
  type KernelConnectorModel,
  type TileAlignInput,
  type PlayObstacleQuery,
  type TilingCover,
  type TilingInput,
  type StagedModelTable,
  type BoundsGrowth,
  type KernelRiding,
  type KernelPose,
  type RoadCall,
  type SharedOutline,
  type CellVolumes,
  type LayoutAskOp,
  type LayoutEditOp,
  type LayoutFacts,
  type LayoutPluginInfo,
  type LayoutReply,
  type LayoutRequest,
  type ModelConnectors,
  type LatticePose,
  type PackedSlanted,
  type ModelDefinition,
  type NetworkMember,
  type PartSolid,
  type PlacementBody,
  type SolidFacts,
  type StudSolid,
  type ShapeDefinitions,
  type SnapShapes,
  type TableColumns,
  type BuiltRoadSurface,
  type RoadParts,
} from "@brr/domain";
import { LINK_SILENCE_LIMIT_MS } from "@brr/catalog/link-silence-limit";
import { LAYOUT_RPC_PROTOCOL, RpcEndpoint, type LayoutWorkerStart, type RpcPort } from "@brr/rpc";
import { inject, injectable } from "inversify";
import { EngineModuleUnreachable, type IEngineModules } from "../engine/engine-modules.ts";
import { ENGINE_MODULES, LAYOUT_DRIVE, LAYOUT_WORKER, SNAP_SHAPES } from "../tokens.ts";
import { LayoutCoverage } from "./layout-coverage.ts";
import { compactedJournal } from "./layout-journal.ts";
import { SentOutlines, sameOutline } from "./sent-outlines.ts";

function journaled(request: LayoutRequest): boolean {
  switch (request.kind) {
    case "facts":
    case "laid":
    case "connectors":
    case "roads":
    case "pins":
      return true;
    case "closure":
      return (
        request.call.op === "clearanceNew" ||
        request.call.op === "clearanceTruncate" ||
        request.call.op === "clearanceAdd" ||
        request.call.op === "clearanceDrop" ||
        request.call.op === "kitNew" ||
        request.call.op === "kitDrop"
      );
    case "envelopes":
      return true;
    case "engine":
      switch (request.call.op) {
        case "supportSet":
        case "supportRemove":
        case "supportClear":
        case "supportReplace":
        case "heldBy":
        case "slantedHold":
        case "slantedRelease":
        case "slantedParts":
        case "holdFootprints":
        case "releaseFootprints":
          return true;
        default:
          return false;
      }
    case "batch":
    case "recycle":
      return false;
    default: {
      const unhandled: never = request;
      return unhandled;
    }
  }
}

function slantedState(request: LayoutRequest): boolean {
  return (
    request.kind === "engine" &&
    (request.call.op === "slantedHold" || request.call.op === "slantedParts")
  );
}

type RoadRequest = Extract<LayoutRequest, { readonly kind: "roads" }>;

function retainedRoadRequests(journal: ReadonlyArray<LayoutRequest>): Set<LayoutRequest> {
  const surfaces = new Map<number, RoadRequest>();
  const crossingColumns = new Map<number, RoadRequest>();
  const cells = new Map<number, RoadRequest>();
  const bodies = new Map<number, RoadRequest>();
  const places = new Map<number, RoadRequest>();
  const added = new Map<number, RoadRequest[]>();
  const views = new Map<number, RoadRequest>();
  for (const request of journal) {
    if (request.kind !== "roads") continue;
    const call = request.call;
    switch (call.op) {
      case "surface":
        surfaces.set(call.key, request);
        break;
      case "crossingColumns":
        crossingColumns.set(call.surface, request);
        break;
      case "cells":
        cells.set(call.key, request);
        break;
      case "body":
        bodies.set(call.key, request);
        break;
      case "dropBody":
        bodies.delete(call.key);
        break;
      case "place":
        places.set(call.id, request);
        break;
      case "unplace":
        places.delete(call.id);
        break;
      case "unplaceAll":
        places.clear();
        break;
      case "add": {
        const same = added.get(call.id);
        if (same) same.push(request);
        else added.set(call.id, [request]);
        break;
      }
      case "remove": {
        const same = added.get(call.id);
        same?.shift();
        if (same?.length === 0) added.delete(call.id);
        break;
      }
      case "clear":
        added.clear();
        break;
      case "view":
        views.set(call.view, request);
        break;
      case "dropView":
        views.delete(call.view);
        break;
      case "touch":
        break;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled road call ${String(unhandled)}`);
      }
    }
  }
  const kept = new Set<LayoutRequest>();
  for (const group of [surfaces, crossingColumns, cells, bodies, places, views]) {
    for (const request of group.values()) kept.add(request);
  }
  for (const same of added.values()) {
    for (const request of same) kept.add(request);
  }
  return kept;
}

function replayOwes(request: LayoutRequest): boolean {
  if (request.kind === "pins") return true;
  if (request.kind === "engine") return request.call.op === "heldBy";
  if (request.kind !== "envelopes") return false;
  const op = request.call.op;
  return (
    op !== "check" &&
    op !== "outline" &&
    op !== "passing" &&
    op !== "dropGuideway" &&
    op !== "dropEnvelope"
  );
}

interface RegisteredDefinition {
  readonly model: number;
  readonly body: number;
  readonly item: string;
  readonly hash: number;
  readonly holders: WeakRef<ModelConnectors | PlacementBody>[];
  pruneAt: number;
}

interface HeldDefinition {
  readonly connectors: ModelConnectors;
  readonly matrices: Float64Array;
  readonly source: PlacementBody | null;
}

const NO_FORGOTTEN: ReadonlyArray<number> = [];
const FEWEST_HOLDERS = 4;
const NO_SHAPES: ShapeDefinitions = {
  caps: [],
  slides: [],
  sectionCounts: [],
  codes: [],
  sizes: [],
  lengths: [],
  groups: [],
};

const NO_SLANTED: PackedSlanted = {
  instances: 0,
  connectors: 0,
  matrices: null,
  templates: new Float64Array(0),
  starts: new Uint32Array(0),
  parts: new Int32Array(0),
};
const NO_ROAD_BOXES = new Float64Array(0);

function roadRebuild(rebuild: () => RoadCall): () => LayoutRequest {
  return () => ({ kind: "roads", call: rebuild() });
}

function stagedHash(value: unknown, seed = 2166136261): number {
  let hash = seed;
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    hash = Math.imul(hash ^ bytes.length, 16777619);
    let i = 0;
    if (value.byteOffset % 4 === 0) {
      const words = new Uint32Array(value.buffer, value.byteOffset, value.byteLength >>> 2);
      for (let w = 0; w < words.length; w++) hash = Math.imul(hash ^ (words[w] ?? 0), 16777619);
      i = words.length * 4;
    }
    for (; i < bytes.length; i++) hash = Math.imul(hash ^ (bytes[i] ?? 0), 16777619);
    return hash >>> 0;
  }
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value)) {
      hash = stagedHash(key, hash);
      hash = stagedHash(Reflect.get(value, key), hash);
    }
    return hash >>> 0;
  }
  const text = String(value);
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return Math.imul(hash ^ text.length, 16777619) >>> 0;
}

function sameStaged(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false;
    if (a.constructor !== b.constructor || a.byteLength !== b.byteLength) return false;
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    let i = 0;
    if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
      const count = a.byteLength >>> 2;
      const xw = new Uint32Array(a.buffer, a.byteOffset, count);
      const yw = new Uint32Array(b.buffer, b.byteOffset, count);
      for (let w = 0; w < count; w++) if (xw[w] !== yw[w]) return false;
      i = count * 4;
    }
    for (; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameStaged(Reflect.get(a, key), Reflect.get(b, key)))
      return false;
  }
  return true;
}

function stagedBody(body: PlacementBody): BodyDefinition["staged"] {
  const volumes = body.volumes;
  const stagedVolumes = stagedVolumeWords(volumes);
  const rest = stagedRestWords(volumes);
  return {
    volumes: stagedVolumes.words,
    volumeShape: stagedVolumes.shape,
    cells: {
      count: volumes.count,
      cellX: Int32Array.from(volumes.cellX),
      cellZ: Int32Array.from(volumes.cellZ),
      bottomLdu: Int32Array.from(volumes.bottomLdu),
      topLdu: Int32Array.from(volumes.topLdu),
      minCellX: volumes.minCellX,
      minCellZ: volumes.minCellZ,
      maxCellX: volumes.maxCellX,
      maxCellZ: volumes.maxCellZ,
    },
    body: stagedBodyWords(body),
    rest: rest.words,
    restTops: rest.tops,
    restBlocks: rest.blocks,
  };
}

function stagedModel(model: ModelConnectors, matrices: Float64Array): ModelDefinition["staged"] {
  const pieces = model.trackPieces;
  return {
    count: model.count,
    shape: model.shape,
    gender: model.gender,
    source: model.source,
    status: model.status,
    origin: model.origin,
    axis: model.axis,
    instance: model.instance,
    instanceStart: model.instanceStart,
    trackEndCount: model.trackEndCount,
    track: {
      pieceCount: pieces.count,
      pieceInstance: pieces.instance,
      pieceRun: pieces.run,
      pieceYPlates: pieces.yPlates,
      pieceEndStart: pieces.endStart,
      piecePosition: pieces.position,
      pieceHeading: Int32Array.from(pieces.heading),
      runCount: pieces.runCount,
      endHeading: model.trackHeading,
      endPosition: model.trackPosition,
      endYPlates: model.trackYPlates,
      endInstance: model.trackInstance,
    },
    matrices,
  };
}

export class LayoutPending extends Error {
  constructor() {
    super("the layout worker hasn't answered yet");
    this.name = "LayoutPending";
  }
}

export const LAYOUT_PENDING = new LayoutPending();

const EDITOR_TICKETS = 256;
const SLANTED_MATRIX_FLOATS = 12;
const ANY_WORLD = "any|";

function connectorModelCopy(model: KernelConnectorModel): KernelConnectorModel {
  return {
    owner: model.owner,
    pose: {
      x: model.pose.x,
      z: model.pose.z,
      yPlates: model.pose.yPlates,
      rot: model.pose.rot,
    },
    shift: [model.shift[0], model.shift[1], model.shift[2]],
    connectors: { count: model.connectors.count, floats: model.connectors.floats.slice() },
    sites: { count: model.sites.count, floats: model.sites.floats.slice() },
  };
}

const UNSEATABLE_SHAPE_AT = 7;
const UNSEATABLE_SECTIONS_AT = 10;

interface WarmShape {
  readonly bits: Uint32Array;
  readonly from: number;
  readonly length: number;
}

type WarmShapes = Map<number, WarmShape[]>;

function sameWarmShape(a: WarmShape, bits: Uint32Array, from: number, length: number): boolean {
  if (a.length !== length) return false;
  for (let k = 0; k < length; k++) if (a.bits[a.from + k] !== bits[from + k]) return false;
  return true;
}

function warmConnectors(
  encoded: KernelEncodedConnectors,
  seen: WarmShapes,
): KernelEncodedConnectors {
  const floats = encoded.floats;
  const bits = new Uint32Array(floats.buffer, floats.byteOffset, floats.length * 2);
  const starts: number[] = [];
  const lengths: number[] = [];
  let length = 0;
  let at = 0;
  let previousFrom = -1;
  let previousLength = -1;
  for (let k = 0; k < encoded.count; k++) {
    const sections = floats[at + UNSEATABLE_SECTIONS_AT];
    if (sections === undefined || !Number.isSafeInteger(sections) || sections < 0)
      return { count: encoded.count, floats: floats.slice() };
    const size = UNSEATABLE_CONNECTOR_FLOATS + sections * UNSEATABLE_SECTION_FLOATS;
    if (at + size > floats.length) return { count: encoded.count, floats: floats.slice() };
    const from = (at + UNSEATABLE_SHAPE_AT) * 2;
    const words = (size - UNSEATABLE_SHAPE_AT) * 2;
    let repeated = previousLength === words;
    if (repeated) {
      for (let w = 0; w < words; w++) {
        if (bits[previousFrom + w] !== bits[from + w]) {
          repeated = false;
          break;
        }
      }
    }
    if (!repeated) {
      let hash = 2166136261;
      for (let w = from; w < from + words; w++) hash = Math.imul(hash ^ (bits[w] ?? 0), 16777619);
      const bucket = seen.get(hash);
      let known = false;
      if (bucket !== undefined) {
        for (const shape of bucket) {
          if (sameWarmShape(shape, bits, from, words)) {
            known = true;
            break;
          }
        }
      }
      if (!known) {
        const shape = { bits, from, length: words };
        if (bucket === undefined) seen.set(hash, [shape]);
        else bucket.push(shape);
        starts.push(at);
        lengths.push(size);
        length += size;
      }
      previousFrom = from;
      previousLength = words;
    }
    at += size;
  }
  const out = new Float64Array(length);
  let to = 0;
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k] ?? 0;
    const size = lengths[k] ?? 0;
    out.set(floats.subarray(from, from + size), to);
    to += size;
  }
  return { count: starts.length, floats: out };
}

const connectorArrays = new WeakMap<Float64Array, number>();
let nextConnectorArray = 0;

function connectorArrayKey(values: Float64Array): number {
  const known = connectorArrays.get(values);
  if (known !== undefined) return known;
  const id = ++nextConnectorArray;
  connectorArrays.set(values, id);
  return id;
}

function connectorKey(model: KernelConnectorModel): string {
  return [
    model.owner,
    model.pose.x,
    model.pose.z,
    model.pose.yPlates,
    model.pose.rot,
    model.shift.join(","),
    model.connectors.count,
    connectorArrayKey(model.connectors.floats),
    model.sites.count,
    connectorArrayKey(model.sites.floats),
  ].join(";");
}

const KEY_CHUNK = 8192;

function binaryKey(value: Uint32Array | Float64Array): string {
  const pairs = new Uint16Array(value.buffer, value.byteOffset, value.byteLength / 2);
  let text = `${value.byteLength}:`;
  for (let i = 0; i < pairs.length; i += KEY_CHUNK) {
    text += Reflect.apply(String.fromCharCode, null, pairs.subarray(i, i + KEY_CHUNK));
  }
  return text;
}

function roadKey(parts: RoadParts): string {
  let a = HASH_SEED;
  let b = 0x9e3779b9;
  let c = 0x85ebca6b;
  let d = 0xc2b2ae35;
  for (const value of [parts.floats, parts.words]) {
    const words = new Uint32Array(value.buffer, value.byteOffset, value.byteLength >>> 2);
    for (let k = 0; k < words.length; k++) {
      const word = words[k] ?? 0;
      a = Math.imul(a ^ word, HASH_PRIME);
      b = Math.imul(b ^ word, 0x5bd1e995);
      c = Math.imul((c + word) | 0, 0x27d4eb2d) ^ (a >>> 13);
      d = Math.imul((d ^ word) + b, 0x165667b1) ^ (c >>> 11);
    }
  }
  return `${parts.minX},${parts.minZ},${parts.columns},${parts.rows}|${parts.floats.length},${parts.words.length}|${a >>> 0},${b >>> 0},${c >>> 0},${d >>> 0}`;
}

function stagedKey(staged: StagedModelTable): string {
  const jobs = (staged.jobs ?? [])
    .map(
      (job) =>
        `${job.op},${job.a},${job.b},${job.c},${binaryKey(job.words)},${binaryKey(job.floats)}`,
    )
    .join("|");
  return [
    staged.parts,
    staged.faces,
    staged.instances,
    staged.submodels,
    binaryKey(staged.words),
    binaryKey(staged.floats),
    jobs,
  ].join(";");
}

export const LAYOUT_ENGINE_STOPPED = "the layout engine stopped";

export function raiseLater(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

export function isLayoutPending(error: unknown): boolean {
  return error === LAYOUT_PENDING;
}

export interface ILayoutDrive {
  until(deadlineMs: number, budget: number): void;
}

export const DRIVEN_ELSEWHERE: ILayoutDrive = { until: () => {} };
const SETTLE_SUPPORT: EngineCall = { op: "supportSettle" };
const ENGINE_TICKETS = 64;

export type LayoutModuleStatus =
  | { readonly state: "loading" }
  | { readonly state: "absent" }
  | {
      readonly state: "loaded";
      readonly protocol: number;
      readonly plugins: ReadonlyArray<LayoutPluginInfo>;
    }
  | { readonly state: "unreachable"; readonly reason: string }
  | { readonly state: "failed"; readonly reason: string };

export type LayoutWorkerFactory = () => RpcPort;

const NO_BUDGET = -1;
const HOVER_PLAN_WORDS = 10;
const SILENT_WORKER_MS = 15_000;
const SCRIPT_TRIES = 4;
export const LAYOUT_SCRIPT_UNLOADED = "the layout worker's script didn't load";
export const LAYOUT_WORKER_SILENT = "the layout worker never answered";
const BATCH_WORDS = 256;
const FEWEST_JOURNALED_WORDS = 1 << 13;
const FEWEST_JOURNALED_REQUESTS = 256;
const NO_JOURNAL_WORDS = new Float64Array(0);
const MOST_QUEUED_WORDS = 16_384;
const MAX_SPARE_BATCHES = 32;
const NO_HOVER = new Float64Array(0);
const NO_TRANSFERS: Transferable[] = [];
const EVERY_TURN = 4;
const NEXT_TURN = 1;
const NO_OWNERS: number[] = [];

interface HoverAim {
  generation: number;
  generationB: number;
  argsAt: number;
  argCount: number;
  answerAt: number;
  answerCount: number;
  error: unknown;
}

export interface HoverPlan {
  model: number;
  volumes: number;
  baseTop: number;
  flags: number;
  turnWalk: number;
}

export const HOVER_PLAN = { lift: 1, turn: 2, holes: 4, resting: 8 } as const;
const WORLD_LANE_A = 0x3c6ef372;
const WORLD_LANE_B = 0x5be0cd19;
const FLIGHTS = 1024;
const MOST_ASKED_TOGETHER = FLIGHTS / 2;
const SMALL_INT_MASK = 0x3fffffff;
const NO_LANE = 0;
const NO_FLIGHT = -1;
const ANSWER_WORDS = 1 << 19;
const AIM_ANSWER_WORDS = 1 << 12;
const RECORD_WORDS = 8;
const WORDS_PER_SLOT = 64;
const MOST_WORDS_FOR_REPEATS = 1 << 23;
const REPEATS_IN_ROOM = 8;
const DROPPED_QUESTIONS = 1 << 14;
const FEWEST_BLOCKERS = 64;
const MOST_KEPT_BLOCKERS = 1024;
const NO_BLOCKER_LISTED = -1;
const EPOCH_TAG = -3;
const STATELESS = -1;
const STATELESS_ASKS: ReadonlySet<number> = new Set([
  LAYOUT_ASK.roadsParts,
  LAYOUT_ASK.networkAmong,
  LAYOUT_ASK.trackFitMiss,
  LAYOUT_ASK.solidsCross,
]);
const UNJOURNALED_EDITS: ReadonlySet<number> = new Set([
  LAYOUT_EDIT.cancelWalk,
  LAYOUT_EDIT.trackEngine,
]);
const CONNECTOR_ASKS: ReadonlySet<number> = new Set([
  LAYOUT_ASK.snap,
  LAYOUT_ASK.snapJoins,
  LAYOUT_ASK.trackSnapOver,
]);
const INITIAL_KEY_WORDS = 32;
const WALK_RING = 4;
const NO_WALK = 0;
const HASH_SEED = 0x811c9dc5;
const HASH_PRIME = 0x01000193;
const HASH_HALF = 15;
const FRACTION_SCALE = 65_536;

class AnswerStore {
  words = new Float64Array(0);
  private room = 0;
  private owners: Array<AnswerSlot | null> = [];
  private starts = new Int32Array(0);
  private oldest = 0;
  private records = 0;
  private top = 0;
  private moved = 0;
  private repeated = 0;
  private readonly dropped = new Int32Array(DROPPED_QUESTIONS);
  private slots: ReadonlyArray<AnswerSlot> = [];
  private heads: Array<AnswerSlot | null> = [];
  private free: AnswerSlot | null = null;

  constructor(
    private readonly leastRoom: number,
    private readonly spent: (slot: AnswerSlot) => boolean,
  ) {
    this.setRoom(leastRoom);
    this.addSlots(leastRoom / WORDS_PER_SLOT);
  }

  find(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): AnswerSlot | null {
    let slot = this.heads[hash & (this.heads.length - 1)] ?? null;
    while (slot !== null && !slot.holds(op, generation, generationB, hash, key, count)) {
      slot = slot.next;
    }
    return slot;
  }

  claim(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): AnswerSlot {
    const slot = this.free ?? new AnswerSlot(this);
    this.free = slot.next;
    slot.ask(op, generation, generationB, hash, key, count);
    this.list(slot);
    return slot;
  }

  hasDropped(slot: AnswerSlot): boolean {
    const question = slot.question();
    return this.dropped[question & (DROPPED_QUESTIONS - 1)] === question;
  }

  forgetUnanswered(): void {
    for (const slot of this.slots) if (slot.kept && !slot.answered) this.unlist(slot);
  }

  shrink(): void {
    if (this.room === this.leastRoom) return;
    for (const slot of this.slots) if (slot.kept) this.unlist(slot);
    this.setRoom(this.leastRoom);
    this.slots = [];
    this.free = null;
    this.addSlots(this.leastRoom / WORDS_PER_SLOT);
  }

  restart(): void {
    this.records = 0;
    this.top = 0;
    this.moved = 0;
    this.repeated = 0;
  }

  write(slot: AnswerSlot, source: ArrayLike<number>, count: number): number {
    if (count === 0) return 0;
    this.repeated += slot.repeats ? count : 0;
    this.clearAhead(count < RECORD_WORDS ? RECORD_WORDS : count);
    const at = this.top;
    const { words } = this;
    for (let k = 0; k < count; k++) words[at + k] = source[k] ?? 0;
    this.record(slot, count);
    return at;
  }

  private list(slot: AnswerSlot): void {
    const at = slot.hash & (this.heads.length - 1);
    slot.next = this.heads[at] ?? null;
    this.heads[at] = slot;
  }

  private unlist(slot: AnswerSlot): void {
    const at = slot.hash & (this.heads.length - 1);
    let before: AnswerSlot | null = null;
    let listed = this.heads[at] ?? null;
    while (listed !== null && listed !== slot) {
      before = listed;
      listed = listed.next;
    }
    if (before === null) this.heads[at] = slot.next;
    else before.next = slot.next;
    slot.kept = false;
    slot.next = this.free;
    this.free = slot;
  }

  private drop(slot: AnswerSlot): void {
    const question = slot.question();
    this.dropped[question & (DROPPED_QUESTIONS - 1)] = question;
    this.unlist(slot);
  }

  private addSlots(count: number): void {
    const added = Array.from({ length: count }, () => new AnswerSlot(this));
    this.slots = [...this.slots, ...added];
    this.heads = Array.from({ length: this.slots.length }, () => null);
    for (const slot of this.slots) if (slot.kept) this.list(slot);
    for (const slot of added) {
      slot.next = this.free;
      this.free = slot;
    }
  }

  private record(slot: AnswerSlot, count: number): void {
    const next = (this.oldest + this.records) % this.starts.length;
    this.owners[next] = slot;
    this.starts[next] = this.top;
    this.records++;
    this.top += count < RECORD_WORDS ? RECORD_WORDS : count;
  }

  private clearAhead(count: number): void {
    if (count * 2 > this.room) this.grow(count);
    else if (this.repeated * REPEATS_IN_ROOM > this.room && this.room < MOST_WORDS_FOR_REPEATS)
      this.grow(this.room);
    for (;;) {
      const at = this.records === 0 ? -1 : (this.starts[this.oldest] ?? 0);
      const to = this.top;
      const fits = to + count <= (at < to ? this.room : at);
      if (fits && this.free !== null) return;
      const slot = this.records === 0 ? null : (this.owners[this.oldest] ?? null);
      const held = slot === null ? 0 : slot.wordsAt(at);
      const moves = slot !== null && held > 0 && !this.spent(slot);
      if (at < to && (!fits || (moves && to + held > this.room))) {
        this.top = 0;
        this.moved = 0;
        this.repeated = 0;
        continue;
      }
      this.oldest = (this.oldest + 1) % this.starts.length;
      this.records--;
      if (slot === null || held === 0) continue;
      if (!moves) {
        this.drop(slot);
        continue;
      }
      this.words.copyWithin(to, at, at + held);
      if (slot.keyAt === at && slot.keyCount > 0) slot.keyAt = to;
      else slot.answerAt = to;
      this.record(slot, held);
      this.moved += this.top - to;
      if ((this.moved + count) * 2 > this.room) this.grow(this.moved + count);
    }
  }

  private grow(needed: number): void {
    const { words, owners, starts, oldest, records, room } = this;
    let grown = room;
    while (needed * 2 > grown) grown *= 2;
    this.setRoom(grown);
    this.top = room;
    for (let k = 0; k < records; k++) {
      const index = (oldest + k) % starts.length;
      const slot = owners[index];
      const at = starts[index] ?? 0;
      const held = slot ? slot.wordsAt(at) : 0;
      if (!slot || held === 0) continue;
      const to = this.top;
      this.words.set(words.subarray(at, at + held), to);
      if (slot.keyAt === at && slot.keyCount > 0) slot.keyAt = to;
      else slot.answerAt = to;
      this.record(slot, held);
    }
    if (this.free === null || this.records * 2 > this.slots.length) {
      this.addSlots(this.slots.length);
    }
  }

  private setRoom(room: number): void {
    const words = new Float64Array(room);
    const starts = new Int32Array(room / RECORD_WORDS);
    this.owners = Array.from({ length: room / RECORD_WORDS }, () => null);
    this.words = words;
    this.starts = starts;
    this.room = room;
    this.oldest = 0;
    this.restart();
  }
}

class AnswerSlot {
  op = 0;
  generation = STATELESS;
  generationB = NO_LANE;
  hash = 0;
  keyAt = 0;
  keyCount = 0;
  answerAt = 0;
  answerCount = 0;
  kept = false;
  answered = false;
  repeats = false;
  error: unknown = null;
  used = 0;
  following: AnswerSlot | null = null;
  next: AnswerSlot | null = null;

  constructor(private readonly store: AnswerStore) {}

  wordsAt(at: number): number {
    if (!this.kept) return 0;
    if (this.keyAt === at && this.keyCount > 0) return this.keyCount;
    return this.answerAt === at ? this.answerCount : 0;
  }

  question(): number {
    const lanes = Math.imul(this.generation, HASH_PRIME) ^ this.generationB;
    return this.hash ^ Math.imul(lanes, HASH_PRIME);
  }

  holds(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): boolean {
    if (this.op !== op || this.hash !== hash) return false;
    if (this.generation !== generation || this.generationB !== generationB) return false;
    if (this.keyCount !== count || !this.kept) return false;
    const { words } = this.store;
    const at = this.keyAt;
    for (let k = 0; k < count; k++) {
      const kept = words[at + k] ?? 0;
      const asked = key[k] ?? 0;
      if (kept !== asked && (kept === kept || asked === asked)) return false;
    }
    return true;
  }

  ask(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): void {
    this.op = op;
    this.generation = generation;
    this.generationB = generationB;
    this.hash = hash;
    this.kept = false;
    this.repeats = this.store.hasDropped(this);
    this.keyAt = this.store.write(this, key, count);
    this.keyCount = count;
    this.kept = true;
    this.answered = false;
    this.error = null;
    this.answerCount = 0;
  }

  answerWith(answer: Float64Array, count: number, error: unknown): void {
    this.error = error;
    this.answerCount = 0;
    this.answerAt = this.store.write(this, answer, count);
    this.answerCount = count;
    this.answered = true;
    this.repeats = false;
  }

  read(cursor: LayoutCursor): LayoutCursor {
    return cursor.over(this.store.words, this.answerAt);
  }
}

class IdStack {
  private ids = new Float64Array(INITIAL_KEY_WORDS);
  top = 0;

  includes(id: number): boolean {
    for (let k = 0; k < this.top; k++) if (this.ids[k] === id) return true;
    return false;
  }

  push(id: number): void {
    if (this.top === this.ids.length) {
      const grown = new Float64Array(this.ids.length * 2);
      grown.set(this.ids);
      this.ids = grown;
    }
    this.ids[this.top++] = id;
  }

  writeTo(words: LayoutWords): void {
    words.push(this.top);
    for (let k = 0; k < this.top; k++) words.push(this.ids[k] ?? 0);
  }

  copy(): Float64Array {
    return this.ids.slice(0, this.top);
  }
}

function sameNumbers(kept: ArrayLike<number>, now: ArrayLike<number>, count: number): boolean {
  if (kept.length !== count) return false;
  for (let k = 0; k < count; k++) if (!Object.is(kept[k], now[k])) return false;
  return true;
}

function hashOf(op: number, words: Float64Array, count: number): number {
  let hash = Math.imul(HASH_SEED ^ op, HASH_PRIME);
  for (let k = 0; k < count; k++) {
    const value = words[k] ?? 0;
    hash = Math.imul(hash ^ (value | 0), HASH_PRIME);
    hash = Math.imul(hash ^ ((value * FRACTION_SCALE) | 0), HASH_PRIME);
  }
  return (hash ^ (hash >>> HASH_HALF)) & SMALL_INT_MASK;
}

interface WalkAnswer {
  id: number;
  answer: Float64Array;
  count: number;
  running: boolean;
}

@injectable()
export class LayoutLink {
  private endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> | null = null;
  private starting: Promise<LayoutModuleStatus> | null = null;
  private current: LayoutModuleStatus = { state: "loading" };
  private settleStart: ((reply: LayoutReply) => void) | null = null;
  private settlePins: ((keys: ReadonlyArray<number | null>) => void) | null = null;
  kinds: Readonly<Record<string, number | null>> = {};
  lattices: Readonly<Record<string, number | null>> = {};
  private worldA = 0;
  private worldB = 0;
  private readonly answers = new AnswerStore(ANSWER_WORDS, (slot) => this.evictable(slot));
  private readonly aimAnswers = new AnswerStore(AIM_ANSWER_WORDS, () => false);
  private readonly aimSlot = new AnswerSlot(this.aimAnswers);
  private uses = 0;
  private lastAsked: AnswerSlot | null = null;
  private batchStart = 0;
  private previousBatchStart = 0;
  private passing = false;
  private nextFlight = 0;
  private flightIds = new Int32Array(FLIGHTS).fill(NO_FLIGHT);
  private flightLanes = new Int32Array(FLIGHTS * 2);
  private connectorEpoch = 0;
  private readonly requestWords = new LayoutWords();
  private readonly editWordsBuffer = new LayoutWords();
  private readonly answerCursor = new LayoutCursor();
  private readonly withdrawnIds = new IdStack();
  private readonly laidIds = new IdStack();
  private withdrawing = false;
  private readonly walks: ReadonlyArray<WalkAnswer> = Array.from({ length: WALK_RING }, () => ({
    id: NO_WALK,
    answer: new Float64Array(INITIAL_KEY_WORDS),
    count: 0,
    running: false,
  }));
  private nextWalk = 1;
  private shapesSent = 0;
  private readonly mainShapeOfWorker: number[] = [];
  private readonly bodies: BodyDefinition[] = [];
  private readonly solidFacts: Array<{ readonly part: number; readonly solid: SolidFacts }> = [];
  private readonly solidSent = new Set<number>();
  private primitivesSent: ReadonlyArray<StudSolid> | null = null;
  private primitivesPending: ReadonlyArray<StudSolid> | null = null;
  private readonly bodyIds = new WeakMap<PlacementBody, number>();
  private readonly volumesIds = new WeakMap<CellVolumes, number>();
  private readonly modelIds = new WeakMap<ModelConnectors, number>();
  private readonly bodyBuildIds = new WeakMap<BodyFacts, number>();
  private readonly bodyBuilds = new WeakMap<
    BodyFacts,
    Extract<EditorAnswer, { op: "bodyBuild" }>
  >();
  private nextId = 1;
  private readonly models: ModelDefinition[] = [];
  private sending = 0;
  private owedReplies = 0;
  private readonly backgroundJobs = new Set<number>();
  private arrived = false;
  private readonly listeners: Array<() => void> = [];
  private readonly waiters: Array<(error?: Error) => void> = [];
  private readonly runningWaiters: Array<() => void> = [];
  private readonly laidListeners: Array<() => void> = [];
  private shapesListener: ((wanted: ReadonlyArray<WantedShape>) => void) | null = null;
  private closureListener: ((step: ClosureStepped) => void) | null = null;
  private envelopeListener: ((reply: EnvelopeReply) => void) | null = null;
  private supportAnswer: Extract<EngineReply, { kind: "support" }> | null = null;
  private supportSettling = false;
  private supportChanged = false;
  private nextEngineTicket = 1;
  private editorEpoch = 0;
  private readonly editorTickets = new Map<string, number>();
  private readonly editorAnswers = new Map<number, EditorAnswer | null>();
  private readonly editorUsed = new Map<number, number>();
  private editorPruneAt = EDITOR_TICKETS;
  private readonly engineTickets = new Map<string, number>();
  private readonly engineAnswers = new Map<number, EngineReply>();
  private epoch = 0;
  private readonly epochWords = Float64Array.of(0, EPOCH_TAG);
  private readonly batchWords = new LayoutWords();
  private readonly batchRequest = { kind: "batch" as const, words: new Float64Array(0), count: 0 };
  private readonly closureRequest: { readonly kind: "closure"; call: ClosureCall } = {
    kind: "closure",
    call: { op: "drop", job: 0 },
  };

  constructor(
    @inject(LAYOUT_WORKER) private readonly worker: LayoutWorkerFactory,
    @inject(ENGINE_MODULES) private readonly modules: IEngineModules,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(LAYOUT_DRIVE) private readonly drive: ILayoutDrive,
  ) {
    this.useWorkerSeams();
    bindShapeMates(shapes, {
      mateShapes: () => undefined,
      modelMate: (male, female, offset) => this.shapeMate(male, female, offset),
      modelTable: (staged) => this.modelBuild(staged),
    });
  }

  private shapeMate(male: number, female: number, offset: number): Int32Array {
    const answer = this.editorQuery(`shapeMate:${male}:${female}:${offset}`, (ticket) => ({
      op: "shapeMate",
      ticket,
      male,
      female,
      offset,
    }));
    if (answer.op !== "shapeMate") throw LAYOUT_PENDING;
    return answer.out;
  }

  get status(): LayoutModuleStatus {
    return this.current;
  }

  get generation(): number {
    return this.worldA;
  }

  get generationB(): number {
    return this.worldB;
  }

  changeWorld(words: Float64Array, count: number): void {
    this.worldA ^= hashOf(WORLD_LANE_A, words, count);
    this.worldB ^= hashOf(WORLD_LANE_B, words, count);
  }

  start(): Promise<LayoutModuleStatus> {
    if (this.starting) return this.starting;
    const starting = this.startOnce();
    this.starting = starting;
    void starting.then((status) => {
      if (status.state === "unreachable" && this.starting === starting) this.starting = null;
    });
    return starting;
  }

  startNow(module: WebAssembly.Module): LayoutModuleStatus {
    if (this.current.state === "loaded") return this.current;
    this.module = module;
    let reply: LayoutReply | null = null;
    this.settleStart = (answer) => {
      reply = answer;
    };
    this.open().post({ kind: "start", module });
    const answer = reply as LayoutReply | null;
    if (answer === null || answer.kind !== "ready") {
      this.settleStart = null;
      return this.current;
    }
    this.useWorkerSeams();
    this.kinds = answer.kinds;
    this.lattices = answer.lattices;
    this.current = { state: "loaded", protocol: answer.protocol, plugins: answer.plugins };
    this.starting = Promise.resolve(this.current);
    this.coverage.settle();
    return this.current;
  }

  private async startOnce(): Promise<LayoutModuleStatus> {
    try {
      return await this.startModule();
    } finally {
      queueMicrotask(() => this.coverage.settle());
    }
  }

  private async startModule(): Promise<LayoutModuleStatus> {
    try {
      const module = await this.modules.module("layout");
      if (module === null) {
        this.current = { state: "absent" };
        return this.current;
      }
      this.module = module;
      const reply = await new Promise<LayoutReply>((resolve) => this.askToStart(module, resolve));
      if (reply.kind !== "ready") return this.current;
      this.scriptFailures = 0;
      this.useWorkerSeams();
      this.kinds = reply.kinds;
      this.lattices = reply.lattices;
      this.current =
        reply.protocol === LAYOUT_PROTOCOL
          ? { state: "loaded", protocol: reply.protocol, plugins: reply.plugins }
          : {
              state: "failed",
              reason: `the layout worker speaks protocol ${reply.protocol}, not ${LAYOUT_PROTOCOL}`,
            };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.current =
        error instanceof EngineModuleUnreachable
          ? { state: "unreachable", reason }
          : { state: "failed", reason };
    }
    return this.current;
  }

  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private scriptFailures = 0;

  private askToStart(module: WebAssembly.Module, settle: (reply: LayoutReply) => void): void {
    this.settleStart = settle;
    this.open().post({ kind: "start", module });
    if (!this.watched || this.settleStart === null) return;
    this.startTimer = setTimeout(
      () => this.workerFailed(LAYOUT_WORKER_SILENT),
      LINK_SILENCE_LIMIT_MS,
    );
  }

  private startSettled(): ((reply: LayoutReply) => void) | null {
    if (this.startTimer !== null) clearTimeout(this.startTimer);
    this.startTimer = null;
    const settle = this.settleStart;
    this.settleStart = null;
    return settle;
  }

  private worthStartingAgain(reason: string): boolean {
    if (reason === LAYOUT_WORKER_SILENT) return true;
    if (reason !== LAYOUT_SCRIPT_UNLOADED) return false;
    if (globalThis.navigator?.onLine === false) return true;
    this.scriptFailures++;
    return this.scriptFailures < SCRIPT_TRIES;
  }

  private port: RpcPort | null = null;
  private module: WebAssembly.Module | null = null;
  private workerEpoch = 0;
  private recovering = false;
  private sendFailed = false;
  private readonly journal: LayoutRequest[] = [];
  private readonly owedEnvelopes = new Map<number, LayoutRequest>();

  private open(): RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> {
    if (this.endpoint) return this.endpoint;
    const port = this.worker();
    const epoch = ++this.workerEpoch;
    const endpoint = new RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>(
      port,
      LAYOUT_RPC_PROTOCOL,
    );
    endpoint.listen((reply) => {
      if (epoch === this.workerEpoch) this.receive(reply);
    });
    port.onFailure?.((reason) => {
      if (epoch === this.workerEpoch) this.workerFailed(reason);
    });
    this.asynchronous = port.onFailure !== undefined;
    this.watched = this.asynchronous;
    this.port = port;
    this.endpoint = endpoint;
    return endpoint;
  }

  private failureListener: ((reason: string) => void) | null = null;

  onFailure(listener: (reason: string) => void): void {
    this.failureListener = listener;
  }

  private aliveTimer: ReturnType<typeof setTimeout> | null = null;

  private watchAlive(): void {
    if (!this.watched) return;
    if (this.owedReplies <= 0) {
      if (this.aliveTimer !== null) clearTimeout(this.aliveTimer);
      this.aliveTimer = null;
      return;
    }
    if (this.aliveTimer !== null) return;
    this.heardAt = performance.now();
    this.aliveTimer = setTimeout(this.checkAlive, SILENT_WORKER_MS);
  }

  private crashed = false;

  get engineStopped(): boolean {
    return this.crashed;
  }

  private watched = false;
  private heardAt = 0;
  private readonly checkAlive = (): void => {
    this.aliveTimer = null;
    if (this.owedReplies <= 0) return;
    const quiet = performance.now() - this.heardAt;
    if (quiet >= SILENT_WORKER_MS) this.workerFailed("the layout worker stopped answering");
    else this.aliveTimer = setTimeout(this.checkAlive, SILENT_WORKER_MS - quiet);
  };

  private readonly workerFailed = (reason: string): void => {
    if (this.aliveTimer !== null) clearTimeout(this.aliveTimer);
    this.aliveTimer = null;
    this.port?.terminate?.();
    this.port = null;
    this.endpoint = null;
    this.workerEpoch++;
    this.sendFailed = false;
    const failed: LayoutReply = { kind: "failed", reason };
    const settle = this.startSettled();
    this.owedReplies = 0;
    this.backgroundJobs.clear();
    this.heldPosts.length = 0;
    this.holding = false;
    if (settle) {
      this.current = { state: this.worthStartingAgain(reason) ? "unreachable" : "failed", reason };
      this.batchWords.reset();
      this.abandonCoverage();
      this.rejectWaiters(reason);
      settle(failed);
      return;
    }
    if (reason === LAYOUT_ENGINE_STOPPED) {
      this.crashed = true;
      this.current = { state: "failed", reason };
      this.batchWords.reset();
      this.abandonCoverage();
      this.rejectWaiters(reason);
      this.failureListener?.(reason);
      return;
    }
    if (this.module !== null && !this.recovering) {
      this.restart(this.module, reason);
      return;
    }
    this.current = { state: "failed", reason };
    this.batchWords.reset();
    this.abandonCoverage();
    this.rejectWaiters(reason);
    this.failureListener?.(reason);
  };

  private unsent(): void {
    this.sendFailed = this.asynchronous;
    queueMicrotask(this.replaceUnsentWorker);
  }

  private readonly replaceUnsentWorker = (): void => {
    if (this.sendFailed) this.workerFailed("the layout worker couldn't be sent a message");
  };

  private rejectWaiters(reason: string): void {
    const error = new Error(reason);
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) waiter(error);
  }

  private abandonCoverage(): void {
    this.coverage.forget();
    for (const waiting of this.runFrameWaits.values()) waiting.settle(null);
    this.runFrameWaits.clear();
  }

  private replay: {
    readonly journal: ReadonlyArray<LayoutRequest>;
    readonly connectors: ReadonlyArray<LayoutRequest>;
    readonly envelopes: ReadonlyArray<LayoutRequest>;
  } | null = null;

  private keepReplay(): void {
    this.rewriteJournal();
    const connectors = [...this.placedConnectors.values()];
    if (this.heldConnectors !== null) connectors.push(this.heldConnectors);
    this.replay = {
      journal: this.journal.slice(),
      connectors,
      envelopes: [...this.owedEnvelopes.values()],
    };
  }

  private restart(module: WebAssembly.Module, reason: string): void {
    this.recovering = true;
    if (this.editsQueued) this.rememberBatch(this.batchWords.words, this.batchWords.count);
    this.editsQueued = false;
    this.batchWords.reset();
    this.forgetAnswers();
    this.keepReplay();
    for (const entry of this.registeredByModel.values()) {
      for (const known of entry.holders) {
        const holder = known.deref();
        if (holder) this.keptWhileRecovering.push(holder);
      }
    }
    this.askToStart(module, (reply) => {
      this.recovering = false;
      if (reply.kind !== "ready") {
        const stopped = reply.kind === "failed" ? reply.reason : reason;
        this.current = { state: "failed", reason: stopped };
        this.keptWhileRecovering.length = 0;
        this.replay = null;
        this.batchWords.reset();
        this.abandonCoverage();
        this.rejectWaiters(stopped);
        this.failureListener?.(stopped);
        return;
      }
      this.useWorkerSeams();
      this.current = { state: "loaded", protocol: reply.protocol, plugins: reply.plugins };
      const endpoint = this.endpoint;
      if (!endpoint) return;
      this.models.length = 0;
      this.bodies.length = 0;
      this.forgotten.length = 0;
      const pending = this.pendingFacts();
      if (pending) this.keepFacts(pending);
      const replay = this.replay;
      this.replay = null;
      for (const request of this.journal) if (request.kind === "facts") endpoint.post(request);
      endpoint.post({ kind: "facts", facts: this.liveDefinitions() });
      for (const request of replay?.journal ?? []) {
        if (request.kind === "facts") continue;
        if (replayOwes(request)) this.owedReplies++;
        endpoint.post(this.restaged.get(request)?.() ?? request);
      }
      for (const request of replay?.connectors ?? []) endpoint.post(request);
      for (const request of replay?.envelopes ?? []) {
        this.owedReplies++;
        endpoint.post(request);
      }
      this.watchAlive();
      const runFrames = new Map(this.runFrameWaits);
      this.runFrameWaits.clear();
      this.holdBatch();
      const held = this.heldPosts.splice(0);
      this.flushFacts(endpoint);
      for (const request of held) {
        if (request.kind !== "facts") endpoint.post(request);
      }
      for (const [ticket, waiting] of runFrames) {
        if (waiting.retried) {
          waiting.settle(null);
          continue;
        }
        if (!waiting.unsent) {
          waiting.retried = true;
          this.owedReplies++;
        }
        waiting.unsent = false;
        this.runFrameWaits.set(ticket, waiting);
        try {
          this.engine(waiting.call);
        } catch {
          this.runFrameWaits.delete(ticket);
          this.owedReplies--;
          waiting.settle(null);
        }
      }
      this.keptWhileRecovering.length = 0;
      this.flush();
      this.coverage.settle();
      this.arriveNow();
    });
    if (this.endpoint === null) return;
    if (this.supportChanged) this.requestSupportSettle();
    this.coverage.forget();
  }

  private forgetAnswers(): void {
    this.answers.forgetUnanswered();
    if (!this.aimSlot.answered) this.aimSlot.kept = false;
    this.flightIds.fill(NO_FLIGHT);
    this.hoverPending = null;
    this.hoverAimCount = 0;
    this.turnFollowUp = false;
    this.mainShapeOfWorker.length = 0;
    this.engineTickets.clear();
    this.editorTickets.clear();
    this.editorAnswers.clear();
    this.editorUsed.clear();
    this.editorPruneAt = EDITOR_TICKETS;
    this.editorEpoch++;
    this.engineAnswers.clear();
    if (this.supportOwed) this.supportChanged = true;
    this.supportAnswer = null;
    this.supportSettling = false;
    this.worldA ^= 1;
    for (const walk of this.walks) walk.running = false;
  }

  private loaded(): RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> {
    if (this.recovering && this.endpoint) return this.endpoint;
    if (this.current.state === "failed" || this.recovering) throw LAYOUT_PENDING;
    if (this.current.state !== "loaded" || !this.endpoint) {
      throw new Error("the layout engine isn't installed, so nothing can be placed or checked");
    }
    return this.endpoint;
  }

  onShapesWanted(listener: (wanted: ReadonlyArray<WantedShape>) => void): void {
    this.shapesListener = listener;
  }

  onAnswers(listener: () => void): void {
    this.listeners.push(listener);
  }

  private readonly receive = (reply: LayoutReply): void => {
    if (this.watched) this.heardAt = performance.now();
    this.heard(reply);
    if (reply.kind !== "failed") this.watchAlive();
  };

  private heard(reply: LayoutReply): void {
    switch (reply.kind) {
      case "alive":
        return;
      case "ready": {
        this.startSettled()?.(reply);
        return;
      }
      case "failed":
        this.workerFailed(reply.reason);
        return;
      case "shapesWanted":
        this.shapesListener?.(reply.wanted);
        return;
      case "twins":
        for (let k = 0; k < reply.roles.length; k++) {
          this.shapes.twin(
            reply.firstShape + k,
            reply.roles[k] ?? -1,
            reply.leads[k] ?? 0,
            reply.reaches[k] ?? 0,
            reply.families[k] ?? "",
          );
        }
        return;
      case "pinned": {
        this.owedReplies--;
        const settle = this.settlePins;
        this.settlePins = null;
        settle?.(reply.keys);
        this.arrive();
        return;
      }
      case "answer":
        this.owedReplies--;
        this.learnShapes(reply.firstShape, reply.shapes);
        this.landed(reply);
        this.arrive();
        return;
      case "hovered": {
        const follow = reply.words[HOVER_REPLY.followUp] ?? HOVER_FOLLOW.none;
        if (follow !== HOVER_FOLLOW.now) this.owedReplies--;
        this.learnShapes(reply.firstShape, reply.shapes);
        this.landedHover(reply, follow);
        this.recycleReply(reply.words);
        this.arriveNow();
        return;
      }
      case "recycle":
        if (
          reply.words.buffer instanceof ArrayBuffer &&
          this.spareBatches.length < MAX_SPARE_BATCHES
        ) {
          this.spareBatches.push(reply.words as Float64Array<ArrayBuffer>);
        }
        return;
      case "closureStep":
        this.owedReplies--;
        this.closureStepped = true;
        this.closureListener?.(reply);
        this.arrive();
        return;
      case "standing":
        this.envelopeListener?.(reply);
        this.arrive();
        return;
      case "guideway":
      case "envelope":
        this.owedReplies--;
        this.envelopeListener?.(reply);
        this.arrive();
        return;
      case "clearance":
        if (reply.more) {
          this.envelopeListener?.(reply);
          return;
        }
        this.owedEnvelopes.delete(reply.job);
        if (!this.backgroundJobs.delete(reply.job)) this.owedReplies--;
        this.envelopeListener?.(reply);
        this.arrive();
        return;
      case "outline":
      case "passing":
        this.owedEnvelopes.delete(reply.job);
        if (!this.backgroundJobs.delete(reply.job)) this.owedReplies--;
        this.envelopeListener?.(reply);
        this.arrive();
        return;
      case "support":
        this.owedReplies--;
        this.supportAnswer = reply;
        this.arrive();
        return;
      case "editor":
        this.owedReplies--;
        this.learnShapes(reply.firstShape ?? 0, reply.shapes ?? null);
        if (reply.answer.op === "planCoverage") {
          this.coverage.landed(reply.ticket, reply.answer);
          this.arrive();
          return;
        }
        if (
          reply.answer.op === "runFrameJudge" ||
          reply.answer.op === "upperParts" ||
          reply.answer.op === "crossingCheck" ||
          reply.answer.op === "playObstacles"
        ) {
          const waiting = this.runFrameWaits.get(reply.ticket);
          this.runFrameWaits.delete(reply.ticket);
          waiting?.settle(reply.answer.output);
          this.arrive();
          return;
        }
        if (this.editorAnswers.has(reply.ticket)) {
          this.editorAnswers.set(reply.ticket, reply.answer);
          this.editorUsed.set(reply.ticket, ++this.uses);
        }
        this.arrive();
        return;
      case "studdedRest":
      case "ladder":
        this.owedReplies--;
        this.engineAnswers.set(reply.ticket, reply);
        this.arrive();
        return;
      case "walked": {
        const known = this.walkOf(reply.walk);
        if (!known) return;
        this.stopRunning(known);
        if (known.answer.length < reply.answerCount) {
          known.answer = new Float64Array(reply.answerCount);
        }
        for (let k = 0; k < reply.answerCount; k++) known.answer[k] = reply.answer[k] ?? 0;
        known.count = reply.answerCount;
        this.arrive();
        return;
      }
      default: {
        const unhandled: never = reply;
        throw new Error(`unhandled layout reply ${String(unhandled)}`);
      }
    }
  }

  private arriveNow(): void {
    if (this.sending > 0) return;
    this.asynchronous = true;
    this.notify();
  }

  private arrive(): void {
    if (this.sending > 0 || this.arrived) return;
    this.asynchronous = true;
    this.arrived = true;
    queueMicrotask(this.notify);
  }

  private holding = false;

  private asynchronous = false;

  hold(): void {
    this.replaceUnsentWorker();
    this.holding = this.asynchronous;
  }

  release(): void {
    this.holding = false;
    if (this.recovering) return;
    const endpoint = this.endpoint;
    if (endpoint && this.heldPosts.length > 0) {
      this.sending++;
      try {
        for (const request of this.heldPosts) endpoint.post(request);
      } catch (error) {
        this.unsent();
        throw error;
      } finally {
        this.sending--;
        this.heldPosts.length = 0;
      }
      this.watchAlive();
    }
    this.flush();
    if (endpoint && this.forgotten.length > 0 && this.current.state === "loaded") {
      this.flushFacts(endpoint);
    }
  }

  askEach(count: number, ask: (index: number) => void): void {
    const nested = this.holding;
    if (!nested) this.hold();
    let waits = false;
    try {
      for (let index = 0; index < count; index++) {
        if (this.owedReplies >= MOST_ASKED_TOGETHER) throw LAYOUT_PENDING;
        try {
          ask(index);
        } catch (error) {
          if (!isLayoutPending(error)) throw error;
          waits = true;
        }
      }
    } finally {
      if (!nested) this.release();
    }
    if (waits) throw LAYOUT_PENDING;
  }

  get deferred(): boolean {
    return this.asynchronous;
  }

  get held(): boolean {
    return this.holding;
  }

  private laterResting: Float64Array | null = null;
  private readonly restingWords = new Float64Array(3);
  private roadLiftTemplate: Float64Array | null = null;
  private flatOwnerIds: number[] = [];

  flatOwners(owners: ReadonlyArray<number>): void {
    const kept = this.keptFlatOwners;
    kept.length = 0;
    for (let k = 0; k < owners.length; k++) kept.push(owners[k] ?? 0);
    this.flatOwnerIds = kept;
  }

  rememberRoadLift(): void {
    const words = this.requestWords;
    if (this.keptRoadLift.length < words.count)
      this.keptRoadLift = new Float64Array(words.count * 2);
    for (let k = 0; k < words.count; k++) this.keptRoadLift[k] = words.words[k] ?? 0;
    this.keptRoadLiftCount = words.count;
    this.roadLiftTemplate = this.keptRoadLift;
  }

  reuseRoadLift(): void {
    if (this.keptRoadLiftCount === 0) return;
    this.roadLiftTemplate = this.keptRoadLift;
    this.flatOwnerIds = this.keptFlatOwners;
  }

  private keptRoadLift = new Float64Array(0);
  private keptRoadLiftCount = 0;
  private keptFlatOwners: number[] = [];

  restingLater(x: number, z: number, tablePlates: number): void {
    const resting = this.restingWords;
    resting[0] = x;
    resting[1] = z;
    resting[2] = tablePlates;
    this.laterResting = resting;
  }

  flush(): void {
    const endpoint = this.endpoint;
    if (!endpoint || this.recovering || this.current.state !== "loaded") return;
    if (this.batchWords.count === 0) return;
    this.sending++;
    try {
      this.sendBatch(endpoint);
    } catch (error) {
      this.unsent();
      throw error;
    } finally {
      this.sending--;
    }
  }

  flushFull(): void {
    if (this.batchWords.count < MOST_QUEUED_WORDS) return;
    if (this.recovering) this.holdBatch();
    else this.flush();
  }

  private sendBatch(endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>): void {
    if (this.heldPosts.length > 0) {
      const held = this.heldPosts.splice(0);
      for (const request of held) endpoint.post(request);
    }
    const batch = this.batchWords;
    if (batch.count === 0) return;
    const request = this.batchRequest;
    if (this.editsQueued) {
      this.editsQueued = false;
      this.rememberBatch(batch.words, batch.count);
    }
    if (!this.asynchronous) {
      request.words = batch.words;
      request.count = batch.count;
      endpoint.post(request, NO_TRANSFERS);
      batch.reset();
      this.watchAlive();
      return;
    }
    const words = this.spareBatch(batch.count);
    const source = batch.words;
    for (let k = 0; k < batch.count; k++) words[k] = source[k] ?? 0;
    request.words = words;
    request.count = batch.count;
    batch.reset();
    endpoint.post(request, this.batchTransferOf(words));
    this.watchAlive();
  }

  private editsQueued = false;
  private journalEdits: { readonly kind: "batch"; words: Float64Array; count: number } = {
    kind: "batch",
    words: NO_JOURNAL_WORDS,
    count: 0,
  };

  private rememberBatch(words: Float64Array, count: number): void {
    const journal = this.journalEdits;
    let wanted = journal.count;
    for (let at = 0; at < count;) {
      const asking = words[at] === LAYOUT_BATCH.ask ? 1 : 0;
      const head = 3 + asking;
      const length = (head + (words[at + head - 1] ?? 0)) | 0;
      if (asking === 0 && !UNJOURNALED_EDITS.has(words[at + 1] ?? 0)) wanted += length;
      at += length;
    }
    if (wanted === journal.count) return;
    if (journal.words.length < wanted) {
      const grown = new Float64Array(Math.max(wanted, journal.count * 2));
      grown.set(journal.words.subarray(0, journal.count));
      journal.words = grown;
    }
    const kept = journal.words;
    let to = journal.count;
    for (let at = 0; at < count;) {
      const asking = words[at] === LAYOUT_BATCH.ask ? 1 : 0;
      const head = 3 + asking;
      const length = (head + (words[at + head - 1] ?? 0)) | 0;
      if (asking === 0 && !UNJOURNALED_EDITS.has(words[at + 1] ?? 0)) {
        for (let k = 0; k < length; k++) kept[to++] = words[at + k] ?? 0;
      }
      at += length;
    }
    this.journaledWords += to - journal.count;
    journal.count = to;
    if (this.journal[this.journal.length - 1] !== journal) this.journal.push(journal);
    this.compactJournal();
  }

  private journaledWords = 0;
  private journalWordLimit = FEWEST_JOURNALED_WORDS;
  private journalRequestLimit = FEWEST_JOURNALED_REQUESTS;

  private compactJournal(): void {
    if (this.recovering) return;
    if (
      this.journaledWords < this.journalWordLimit &&
      this.journal.length < this.journalRequestLimit
    )
      return;
    this.rewriteJournal();
  }

  private rewriteJournal(): void {
    const compacted = compactedJournal(this.journal, retainedRoadRequests(this.journal));
    this.journal.length = 0;
    this.journaledWords = 0;
    for (const request of compacted) {
      this.journal.push(request);
      if (request.kind === "batch") this.journaledWords += request.count;
    }
    this.journalEdits = { kind: "batch", words: NO_JOURNAL_WORDS, count: 0 };
    this.journalWordLimit = Math.max(FEWEST_JOURNALED_WORDS, this.journaledWords * 2);
    this.journalRequestLimit = Math.max(FEWEST_JOURNALED_REQUESTS, this.journal.length * 2);
  }

  resetJournal(): void {
    this.answers.shrink();
    this.laidJournaled = false;
    const roads = retainedRoadRequests(this.journal);
    const kept = this.journal.filter(
      (request) =>
        request.kind === "facts" ||
        request.kind === "pins" ||
        slantedState(request) ||
        roads.has(request),
    );
    this.journal.length = 0;
    for (const request of kept) this.journal.push(request);
    this.journalEdits = { kind: "batch", words: NO_JOURNAL_WORDS, count: 0 };
    this.journaledWords = 0;
    this.journalWordLimit = FEWEST_JOURNALED_WORDS;
    this.journalRequestLimit = Math.max(FEWEST_JOURNALED_REQUESTS, this.journal.length * 2);
    this.owedEnvelopes.clear();
    if (!this.recovering) return;
    this.heldPosts.length = 0;
    this.batchWords.reset();
    this.editsQueued = false;
    this.backgroundJobs.clear();
    this.owedReplies = 0;
    for (const waiting of this.runFrameWaits.values()) if (waiting.unsent) this.owedReplies++;
    this.forgetAnswers();
    this.droppedRecoveries++;
    this.keepReplay();
    if (this.supportChanged) this.requestSupportSettle();
  }

  private remember(request: LayoutRequest): void {
    const last = this.journal[this.journal.length - 1];
    this.journalRequest(request);
    if (last === this.journalEdits && this.journal[this.journal.length - 1] !== last) {
      this.journalEdits = { kind: "batch", words: NO_JOURNAL_WORDS, count: 0 };
    }
    this.compactJournal();
  }

  private readonly placedConnectors = new Map<number, LayoutRequest>();
  private heldConnectors: LayoutRequest | null = null;

  private keepConnectors(request: Extract<LayoutRequest, { readonly kind: "connectors" }>): void {
    const { call } = request;
    if (call.op === "clear") this.placedConnectors.clear();
    else if (call.op === "hold") this.heldConnectors = request;
    else if (call.words.length === 0) this.placedConnectors.delete(call.placement);
    else this.placedConnectors.set(call.placement, request);
  }

  private readonly restaged = new WeakMap<LayoutRequest, () => LayoutRequest>();
  private readonly restageable = new WeakMap<object, () => LayoutRequest>();

  private keepRestaged(stub: LayoutRequest, rebuild: () => LayoutRequest): void {
    this.restaged.set(stub, rebuild);
    this.journal.push(stub);
  }

  private keepFacts({ firstShape, shapes, primitives, solids }: LayoutFacts): void {
    if (shapes.caps.length === 0 && solids.length === 0 && primitives === null) return;
    const kept = structuredClone({ firstShape, shapes, primitives, solids });
    this.journal.push({
      kind: "facts",
      facts: { ...kept, models: [], bodies: [], forgotten: NO_FORGOTTEN },
    });
  }

  private liveDefinitions(): LayoutFacts {
    const models: ModelDefinition[] = [];
    const bodies: BodyDefinition[] = [];
    for (const entry of this.registeredByModel.values()) {
      const held = this.heldDefinition(entry);
      if (!held) continue;
      const staged = stagedModel(held.connectors, held.matrices);
      if (held.source === null) models.push({ model: entry.model, staged });
      else {
        bodies.push({
          body: entry.body,
          model: entry.model,
          item: entry.item,
          staged: stagedBody(held.source),
          stagedModel: staged,
        });
      }
    }
    return {
      firstShape: 0,
      shapes: NO_SHAPES,
      models,
      bodies,
      forgotten: NO_FORGOTTEN,
      primitives: null,
      solids: [],
    };
  }

  private keepRoad(request: RoadRequest): void {
    const call = request.call;
    if (call.op === "surface") {
      this.journal.push({ kind: "roads", call: { ...call } });
      return;
    }
    const rebuild = this.restageable.get(call);
    if (rebuild && call.op === "body") {
      this.keepRestaged({ kind: "roads", call: { ...call, boxes: NO_ROAD_BOXES } }, rebuild);
      return;
    }
    this.journal.push(structuredClone(request));
  }

  private journalRequest(request: LayoutRequest): void {
    switch (request.kind) {
      case "facts":
        this.keepFacts(request.facts);
        return;
      case "roads":
        this.keepRoad(request);
        return;
      case "laid": {
        const before = this.journal.findIndex((kept) => kept.kind === "laid");
        if (before >= 0) this.journal.splice(before, 1);
        this.journal.push(structuredClone(request));
        return;
      }
      case "connectors":
        this.keepConnectors(request);
        return;
      case "closure":
        if (
          request.call.op === "clearanceNew" ||
          request.call.op === "clearanceTruncate" ||
          request.call.op === "clearanceAdd" ||
          request.call.op === "clearanceDrop" ||
          request.call.op === "kitNew" ||
          request.call.op === "kitDrop"
        ) {
          this.journal.push(structuredClone(request));
        }
        return;
      case "envelopes":
        const envelope = request.call;
        if (envelope.op === "check" || envelope.op === "outline" || envelope.op === "passing") {
          this.owedEnvelopes.set(envelope.job, structuredClone(request));
        } else if (envelope.op === "dropGuideway" || envelope.op === "dropEnvelope") {
          const made = envelope.op === "dropGuideway" ? "guideway" : "envelope";
          const at = this.journal.findIndex(
            (kept) =>
              kept.kind === "envelopes" &&
              kept.call.op === made &&
              kept.call.handle === envelope.handle,
          );
          if (at >= 0) this.journal.splice(at, 1);
        } else {
          this.journal.push(structuredClone(request));
        }
        return;
      case "engine":
        if (
          request.call.op === "supportSet" ||
          request.call.op === "supportRemove" ||
          request.call.op === "supportClear" ||
          request.call.op === "supportReplace" ||
          request.call.op === "heldBy"
        ) {
          this.journal.push(structuredClone(request));
        } else if (
          request.call.op === "holdFootprints" ||
          request.call.op === "releaseFootprints"
        ) {
          const before = this.journal.findIndex(
            (kept) => kept.kind === "engine" && kept.call.op === "holdFootprints",
          );
          if (before >= 0) this.journal.splice(before, 1);
          if (request.call.op === "holdFootprints") this.journal.push(structuredClone(request));
        } else if (
          request.call.op === "slantedHold" ||
          request.call.op === "slantedParts" ||
          request.call.op === "slantedRelease"
        ) {
          const call = request.call;
          let to = 0;
          let earlier: Int32Array | null = null;
          for (const kept of this.journal) {
            if (
              kept.kind === "engine" &&
              (kept.call.op === "slantedHold" || kept.call.op === "slantedParts") &&
              kept.call.body === call.body &&
              (call.op === "slantedRelease" || kept.call.op === call.op)
            ) {
              if (kept.call.op === "slantedParts") earlier = kept.call.solids;
              continue;
            }
            this.journal[to++] = kept;
          }
          this.journal.length = to;
          const rebuild = this.restageable.get(call);
          if (rebuild && call.op === "slantedHold") {
            this.keepRestaged({ kind: "engine", call: { ...call, raw: NO_SLANTED } }, rebuild);
          } else if (call.op === "slantedParts" && earlier !== null) {
            const solids = Int32Array.from(new Set([...earlier, ...call.solids]));
            this.journal.push({
              kind: "engine",
              call: { ...call, parts: call.parts.slice(), solids },
            });
          } else if (call.op !== "slantedRelease") this.journal.push(structuredClone(request));
        }
        return;
      case "pins":
        this.journal.push(structuredClone(request));
        return;
      case "batch":
      case "recycle":
        return;
      default: {
        const unhandled: never = request;
        throw new Error(`unhandled layout request ${String(unhandled)}`);
      }
    }
  }

  private readonly batchTransfer: Transferable[] = [];

  private batchTransferOf(words: Float64Array): Transferable[] {
    if (!this.asynchronous) return NO_TRANSFERS;
    const transfer = this.batchTransfer;
    transfer[0] = words.buffer;
    return transfer;
  }

  private spareBatch(count: number): Float64Array<ArrayBuffer> {
    const spare = this.spareBatches.pop();
    if (spare && spare.length >= count) return spare;
    return new Float64Array(Math.max(count, BATCH_WORDS));
  }

  private readonly spareBatches: Array<Float64Array<ArrayBuffer>> = [];

  answerRounds = 0;

  private readonly notify = (): void => {
    this.answerRounds++;
    this.arrived = false;
    if (this.owedReplies === 0) this.beginBatch();
    this.passing = true;
    try {
      const listeners = this.listeners;
      for (let k = 0; k < listeners.length; k++) listeners[k]?.();
      const waiters = this.waiters;
      const running = this.runningWaiters;
      const count = waiters.length;
      for (let k = 0; k < count; k++) running[k] = waiters[k] ?? this.notify;
      waiters.length = 0;
      for (let k = 0; k < count; k++) running[k]?.();
      running.length = 0;
    } finally {
      this.passing = false;
    }
  };

  settle<T>(compute: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      const attempt = (failure?: Error): void => {
        if (failure !== undefined) {
          reject(failure);
          return;
        }
        try {
          resolve(compute());
        } catch (error) {
          if (error === LAYOUT_PENDING && this.current.state === "failed") {
            reject(new Error(this.current.reason));
          } else if (error === LAYOUT_PENDING) this.waiters.push(attempt);
          else reject(error);
        }
      };
      attempt();
    });
  }

  private learnShapes(first: number, shapes: ShapeDefinitions | null): void {
    if (shapes === null) return;
    let section = 0;
    for (let k = 0; k < shapes.caps.length; k++) {
      const count = shapes.sectionCounts[k] ?? 0;
      const shape = this.shapes.intern(
        shapes.caps[k] ?? 0,
        shapes.slides[k] ?? false,
        shapes.codes.slice(section, section + count),
        shapes.sizes.slice(section, section + count),
        shapes.lengths.slice(section, section + count),
        shapes.groups[k],
      );
      this.mainShapeOfWorker[first + k] = shape;
      const role = shapes.twinRoles?.[k];
      if (role !== undefined) {
        this.shapes.twin(
          shape,
          role,
          shapes.twinLeads?.[k] ?? 0,
          shapes.twinReaches?.[k] ?? 0,
          shapes.twinFamilies?.[k] ?? "",
        );
      }
      section += count;
    }
  }

  readonly mainShape = (workerShape: number): number => {
    const shape = this.mainShapeOfWorker[workerShape];
    if (shape === undefined)
      throw new RangeError(`the layout worker never defined shape ${workerShape}`);
    return shape;
  };

  registerBody(item: string, facts: BodyFacts, body: PlacementBody): void {
    const staged = stagedBody(body);
    const matrices = facts.instances.matrices;
    const modelData = stagedModel(body.model, matrices);
    const hash = stagedHash(modelData, stagedHash(staged, stagedHash(item, 2166136261)));
    for (const entry of this.registeredBodies.get(hash) ?? []) {
      if (entry.item !== item) continue;
      const held = this.liveHolder(entry);
      if (
        held?.source &&
        sameStaged(stagedBody(held.source), staged) &&
        sameStaged(stagedModel(held.connectors, held.matrices), modelData)
      ) {
        this.holdBody(entry, body, matrices);
        return;
      }
    }
    const id = this.nextId++;
    const model = this.nextId++;
    this.bodies.push({
      body: id,
      model,
      item,
      staged,
      stagedModel: modelData,
    });
    this.holdBody(
      this.register(this.registeredBodies, { model, body: id, item, hash }),
      body,
      matrices,
    );
  }

  registerModel(model: ModelConnectors, matrices: Float64Array): void {
    const staged = stagedModel(model, matrices);
    const hash = stagedHash(staged);
    for (const entry of this.registeredModels.get(hash) ?? []) {
      const held = this.liveHolder(entry);
      if (held && sameStaged(stagedModel(held.connectors, held.matrices), staged)) {
        this.holdModel(entry, model, matrices);
        return;
      }
    }
    const id = this.nextId++;
    this.models.push({ model: id, staged });
    this.holdModel(
      this.register(this.registeredModels, { model: id, body: -1, item: "", hash }),
      model,
      matrices,
    );
  }

  private register(
    into: Map<number, RegisteredDefinition[]>,
    definition: Omit<RegisteredDefinition, "holders" | "pruneAt">,
  ): RegisteredDefinition {
    const entry: RegisteredDefinition = { ...definition, holders: [], pruneAt: FEWEST_HOLDERS };
    const known = into.get(entry.hash);
    if (known) known.push(entry);
    else into.set(entry.hash, [entry]);
    this.registeredByModel.set(entry.model, entry);
    return entry;
  }

  private holdModel(
    entry: RegisteredDefinition,
    model: ModelConnectors,
    matrices: Float64Array,
  ): void {
    if (this.modelIds.get(model) === entry.model) return;
    this.modelIds.set(model, entry.model);
    this.heldMatrices.set(model, matrices);
    this.holdDefinition(entry, model);
  }

  private holdBody(entry: RegisteredDefinition, body: PlacementBody, matrices: Float64Array): void {
    if (this.bodyIds.get(body) === entry.body) return;
    this.bodyIds.set(body, entry.body);
    this.volumesIds.set(body.volumes, entry.body);
    this.modelIds.set(body.model, entry.model);
    this.heldMatrices.set(body.model, matrices);
    this.bodyOfPart.set(body.volumes, body);
    this.bodyOfPart.set(body.model, body);
    this.holdDefinition(entry, body);
  }

  private holdDefinition(
    entry: RegisteredDefinition,
    holder: ModelConnectors | PlacementBody,
  ): void {
    const { holders } = entry;
    if (holders.length >= entry.pruneAt) {
      let to = 0;
      for (const known of holders) if (known.deref() !== undefined) holders[to++] = known;
      holders.length = to;
      entry.pruneAt = Math.max(FEWEST_HOLDERS, to * 2);
    }
    holders.push(new WeakRef(holder));
    if (this.recovering) this.keptWhileRecovering.push(holder);
    this.released.register(holder, entry);
  }

  private liveHolder(entry: RegisteredDefinition): HeldDefinition | null {
    const { holders } = entry;
    while (holders.length > 0) {
      const holder = holders[holders.length - 1]?.deref();
      if (holder === undefined) {
        holders.pop();
        continue;
      }
      const source = entry.body < 0 ? null : (holder as PlacementBody);
      const connectors = source ? source.model : (holder as ModelConnectors);
      const matrices = this.heldMatrices.get(connectors);
      if (matrices) return { connectors, matrices, source };
      holders.pop();
    }
    return null;
  }

  private heldDefinition(entry: RegisteredDefinition): HeldDefinition | null {
    const held = this.liveHolder(entry);
    if (!held) this.forgetDefinition(entry);
    return held;
  }

  private readonly released = new FinalizationRegistry<RegisteredDefinition>((entry) => {
    this.heldDefinition(entry);
  });

  private forgetDefinition(entry: RegisteredDefinition): void {
    if (!this.registeredByModel.delete(entry.model)) return;
    const from = entry.body < 0 ? this.registeredModels : this.registeredBodies;
    const known = from.get(entry.hash);
    if (known) {
      known.splice(known.indexOf(entry), 1);
      if (known.length === 0) from.delete(entry.hash);
    }
    this.forgotten.push(entry.model);
    if (entry.body < 0) return;
    this.forgotten.push(entry.body);
    let to = 0;
    for (const kept of this.journal) {
      if (
        kept.kind === "engine" &&
        (kept.call.op === "slantedHold" || kept.call.op === "slantedParts") &&
        kept.call.body === entry.body
      ) {
        continue;
      }
      this.journal[to++] = kept;
    }
    this.journal.length = to;
  }

  private readonly registeredBodies = new Map<number, RegisteredDefinition[]>();
  private readonly registeredModels = new Map<number, RegisteredDefinition[]>();
  private readonly registeredByModel = new Map<number, RegisteredDefinition>();
  private readonly heldMatrices = new WeakMap<ModelConnectors, Float64Array>();
  private readonly bodyOfPart = new WeakMap<object, PlacementBody>();
  private readonly forgotten: number[] = [];
  private readonly keptWhileRecovering: Array<ModelConnectors | PlacementBody> = [];

  private sendSolid(part: number, solid: PartSolid): void {
    if (solid.primitives !== this.primitivesSent) {
      this.primitivesSent = solid.primitives;
      this.primitivesPending = solid.primitives;
      this.solidSent.clear();
    }
    if (this.solidSent.has(part)) return;
    this.solidSent.add(part);
    const { box, triangles, bodyTriangles, studFrames, studPrimitive } = solid;
    this.solidFacts.push({
      part,
      solid: { box, triangles, bodyTriangles, studFrames, studPrimitive },
    });
  }

  solidsCross(
    a: number,
    solidA: PartSolid,
    ma: ArrayLike<number>,
    maAt: number,
    b: number,
    solidB: PartSolid,
    mb: ArrayLike<number>,
    mbAt: number,
  ): boolean {
    this.sendSolid(a, solidA);
    this.sendSolid(b, solidB);
    const words = this.request();
    words.push(a);
    words.push(b);
    words.copy(ma, maAt, SOLID_MATRIX_WORDS);
    words.copy(mb, mbAt, SOLID_MATRIX_WORDS);
    return this.ask(LAYOUT_ASK.solidsCross).next() === 1;
  }

  bodyId(body: PlacementBody): number {
    const id = this.bodyIds.get(body);
    if (id === undefined) throw new RangeError("this body wasn't made by the placement search");
    return id;
  }

  volumesId(volumes: CellVolumes): number {
    const id = this.volumesIds.get(volumes);
    if (id === undefined)
      throw new RangeError("these volumes weren't made by the placement search");
    return id;
  }

  modelId(model: ModelConnectors): number {
    const id = this.modelIds.get(model);
    if (id === undefined) throw new RangeError("this model wasn't made by the placement search");
    return id;
  }

  private pendingFacts(): LayoutFacts | null {
    const shapes = this.shapes;
    if (
      this.bodies.length === 0 &&
      this.models.length === 0 &&
      (this.forgotten.length === 0 || this.holding) &&
      this.solidFacts.length === 0 &&
      shapes.count === this.shapesSent
    ) {
      return null;
    }
    const first = this.shapesSent;
    const definitions: {
      caps: number[];
      slides: boolean[];
      sectionCounts: number[];
      codes: number[];
      sizes: number[];
      lengths: number[];
      groups: string[];
      widestMale: number[];
      widestFemale: number[];
    } = {
      caps: [],
      slides: [],
      sectionCounts: [],
      codes: [],
      sizes: [],
      lengths: [],
      groups: [],
      widestMale: [],
      widestFemale: [],
    };
    for (let shape = first; shape < shapes.count; shape++) {
      definitions.caps.push(shapes.caps(shape));
      definitions.slides.push(shapes.slides(shape));
      definitions.groups.push(shapes.groupName(shape));
      const from = shapes.firstSection(shape);
      const count = shapes.sectionCount(shape);
      definitions.sectionCounts.push(count);
      let widestMale = 0;
      let widestFemale = 0;
      for (let s = from; s < from + count; s++) {
        definitions.codes.push(shapes.internedCode(s));
        definitions.sizes.push(shapes.internedSize(s));
        definitions.lengths.push(shapes.span(s));
        widestMale = Math.max(widestMale, shapes.maleSize(s));
        widestFemale = Math.max(widestFemale, shapes.femaleSize(s));
      }
      definitions.widestMale.push(widestMale);
      definitions.widestFemale.push(widestFemale);
    }
    this.shapesSent = shapes.count;
    const models = this.models.splice(0);
    const bodies = this.bodies.splice(0);
    const forgotten =
      this.forgotten.length === 0 || this.holding ? NO_FORGOTTEN : this.forgotten.splice(0);
    const solids = this.solidFacts.splice(0);
    const primitives = this.primitivesPending;
    this.primitivesPending = null;
    return {
      firstShape: first,
      shapes: definitions,
      models,
      bodies,
      forgotten,
      primitives,
      solids,
    };
  }

  private flushFacts(endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>): void {
    const facts = this.pendingFacts();
    if (facts) this.post(endpoint, { kind: "facts", facts });
  }

  private post(
    endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>,
    request: LayoutRequest,
  ): void {
    if (this.holding && this.editsQueued) this.flush();
    if (
      !this.recovering &&
      !this.holding &&
      this.editsQueued &&
      this.batchWords.count > 0 &&
      request.kind === "engine" &&
      journaled(request)
    ) {
      this.rememberBatch(this.batchWords.words, this.batchWords.count);
      this.editsQueued = false;
    }
    if (this.recovering) this.holdBatch();
    this.remember(request);
    if (this.recovering || this.holding) {
      this.heldPosts.push(
        request.kind === "closure" ? { kind: "closure", call: request.call } : request,
      );
      return;
    }
    this.sending++;
    try {
      this.sendBatch(endpoint);
      endpoint.post(request);
    } catch (error) {
      this.unsent();
      throw error;
    } finally {
      this.sending--;
    }
    this.watchAlive();
  }

  private holdBatch(): void {
    const { words, count } = this.batchWords;
    if (count === 0) return;
    if (this.editsQueued) this.rememberBatch(words, count);
    this.editsQueued = false;
    this.heldPosts.push({ kind: "batch", words: words.slice(0, count), count });
    this.batchWords.reset();
  }

  private readonly heldPosts: LayoutRequest[] = [];

  private closureStepped = false;

  takeClosureStepped(): boolean {
    const stepped = this.closureStepped;
    this.closureStepped = false;
    return stepped;
  }

  onClosureStep(listener: (step: ClosureStepped) => void): void {
    this.closureListener = listener;
  }

  onEnvelopeReply(listener: (reply: EnvelopeReply) => void): void {
    this.envelopeListener = listener;
  }

  envelopes(call: EnvelopeCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (call.op === "check" || call.op === "outline" || call.op === "passing")
      this.backgroundJobs.add(call.job);
    else if (call.op !== "dropGuideway" && call.op !== "dropEnvelope") this.owedReplies++;
    this.post(endpoint, { kind: "envelopes", call });
  }

  roads(call: RoadCall, rebuild?: () => RoadCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (rebuild) this.restageable.set(call, roadRebuild(rebuild));
    this.post(endpoint, { kind: "roads", call });
  }

  closure(call: ClosureCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (call.op === "advance") this.owedReplies++;
    const request = this.closureRequest;
    request.call = call;
    this.post(endpoint, request);
  }

  engine(call: EngineCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    this.post(endpoint, { kind: "engine", call });
  }

  supportEdit(call: EngineCall): void {
    if (this.current.state !== "loaded" && !this.recovering) return;
    this.supportChanged = true;
    this.editorEpoch++;
    this.engine(call);
  }

  private editorEdit(call: EngineCall): void {
    this.editorEpoch++;
    this.engine(call);
  }

  get editorVersion(): number {
    return this.editorEpoch;
  }

  private editorKey(key: string): string {
    return `${this.editorEpoch}:${this.worldA}:${this.worldB}|${key}`;
  }

  private buildQuery(query: string, call: (ticket: number) => EngineCall): EditorAnswer {
    return this.editorQuery(query, call, `${ANY_WORLD}${query}`);
  }

  private editorQuery(
    query: string,
    call: (ticket: number) => EngineCall,
    key = this.editorKey(query),
  ): EditorAnswer {
    const known = this.editorTickets.get(key);
    if (known !== undefined) {
      this.editorUsed.set(known, ++this.uses);
      const answer = this.editorAnswers.get(known);
      if (answer) return answer;
      throw LAYOUT_PENDING;
    }
    if (this.editorTickets.size >= this.editorPruneAt) this.pruneEditorQueries();
    const ticket = this.nextEngineTicket++;
    this.editorTickets.set(key, ticket);
    this.editorAnswers.set(ticket, null);
    this.editorUsed.set(ticket, ++this.uses);
    this.owedReplies++;
    this.engine(call(ticket));
    const landed = this.editorAnswers.get(ticket);
    if (landed) return landed;
    throw LAYOUT_PENDING;
  }

  private pruneEditorQueries(): void {
    const current = this.editorKey("");
    for (const [key, ticket] of this.editorTickets) {
      if (this.editorTickets.size < EDITOR_TICKETS) break;
      if (
        !(key.startsWith(current) || key.startsWith(ANY_WORLD)) ||
        (this.editorAnswers.get(ticket) &&
          (this.editorUsed.get(ticket) ?? 0) <= this.previousBatchStart)
      ) {
        this.editorTickets.delete(key);
        this.editorAnswers.delete(ticket);
        this.editorUsed.delete(ticket);
      }
    }
    this.editorPruneAt =
      this.editorTickets.size < EDITOR_TICKETS
        ? EDITOR_TICKETS
        : this.editorTickets.size + EDITOR_TICKETS;
  }

  heldBy(asked: Int32Array, count: number, connections: Int32Array): void {
    const payload = new Int32Array(count * 2 + 1);
    payload[0] = count;
    payload.set(asked.subarray(0, count * 2), 1);
    const key = `heldBy:${payload.join(",")}`;
    const known = this.editorTickets.get(this.editorKey(key));
    if (known === undefined) this.supportChanged = true;
    const answer = this.editorQuery(key, (ticket) => ({ op: "heldBy", ticket, asked: payload }));
    if (answer.op !== "heldBy") return;
    for (let k = 0; k < count; k++) connections[k] = answer.connections[k] ?? 0;
  }

  recheckNeighbours(owner: number): Int32Array {
    const answer = this.editorQuery(`recheck:${owner}`, (ticket) => ({
      op: "recheckNeighbours",
      ticket,
      owner,
    }));
    return answer.op === "recheckNeighbours" ? answer.neighbours : new Int32Array(0);
  }

  slantedHold(
    body: PlacementBody,
    raw: PackedSlanted,
    slanted: boolean,
    rebuild?: () => PackedSlanted,
  ): void {
    const id = this.bodyId(body);
    const model = this.modelIds.get(body.model);
    const call = this.slantedCall(id, model, raw, slanted);
    if (rebuild) this.restageable.set(call, this.slantedRebuild(id, model, slanted, rebuild));
    this.editorEdit(call);
  }

  private slantedRebuild(
    id: number,
    model: number | undefined,
    slanted: boolean,
    rebuild: () => PackedSlanted,
  ): () => LayoutRequest {
    return () => ({ kind: "engine", call: this.slantedCall(id, model, rebuild(), slanted) });
  }

  private slantedCall(
    id: number,
    model: number | undefined,
    raw: PackedSlanted,
    slanted: boolean,
  ): EngineCall {
    const entry = model === undefined ? undefined : this.registeredByModel.get(model);
    const registered = entry?.body === id ? this.heldDefinition(entry)?.matrices : undefined;
    const length = raw.instances * SLANTED_MATRIX_FLOATS;
    const shared =
      raw.matrices !== null &&
      registered !== undefined &&
      registered.length >= length &&
      sameStaged(raw.matrices.subarray(0, length), registered.subarray(0, length));
    const packed: PackedSlanted = {
      instances: raw.instances,
      connectors: raw.connectors,
      matrices: shared ? null : (raw.matrices?.slice() ?? null),
      templates: raw.templates.slice(),
      starts: raw.starts.slice(),
      parts: raw.parts.slice(),
    };
    return { op: "slantedHold", body: id, raw: packed, slanted };
  }

  slantedRelease(body: PlacementBody): void {
    this.editorEdit({ op: "slantedRelease", body: this.bodyId(body) });
  }

  slantedParts(
    body: PlacementBody,
    parts: Float64Array,
    solids: ReadonlyArray<readonly [number, PartSolid]>,
  ): void {
    for (const [part, solid] of solids) this.sendSolid(part, solid);
    this.editorEdit({
      op: "slantedParts",
      body: this.bodyId(body),
      parts: parts.slice(),
      solids: Int32Array.from(solids, ([part]) => part),
    });
  }

  private slantedPlaced = new Int32Array(16);

  slantedOpen(
    held: PlacementBody,
    placed: ReadonlyArray<PlacementBody>,
  ): ReadonlyArray<SlantedOpening> {
    const heldId = this.bodyId(held);
    if (this.slantedPlaced.length < placed.length)
      this.slantedPlaced = new Int32Array(placed.length * 2);
    const placedIds = this.slantedPlaced;
    let key = `slantedOpen:${heldId}:`;
    for (let k = 0; k < placed.length; k++) {
      const body = placed[k];
      const id = body === undefined ? -1 : this.bodyId(body);
      placedIds[k] = id;
      key += k === 0 ? `${id}` : `,${id}`;
    }
    const count = placed.length;
    const answer = this.editorQuery(key, (ticket) => ({
      op: "slantedOpen",
      ticket,
      held: heldId,
      placed: placedIds.slice(0, count),
    }));
    return answer.op === "slantedOpen" ? answer.openings : [];
  }

  slantedSeat(staged: Float64Array): Float64Array | null {
    const answer = this.editorQuery(`slantedSeat:${staged.join(",")}`, (ticket) => ({
      op: "slantedSeat",
      ticket,
      staged: staged.slice(),
    }));
    return answer.op === "slantedSeat" ? answer.seat : null;
  }

  slantedSettle(staged: Float64Array): Float64Array {
    const answer = this.editorQuery(`slantedSettle:${staged.join(",")}`, (ticket) => ({
      op: "slantedSettle",
      ticket,
      staged: staged.slice(),
    }));
    return answer.op === "slantedSettle" ? answer.settled : new Float64Array(0);
  }

  slantedJoints(body: PlacementBody, pose: KernelPose): Float64Array {
    const id = this.bodyId(body);
    const { x, z, yPlates, rot } = pose;
    const withdrawn = this.withdrawnIds.copy();
    const answer = this.editorQuery(
      `slantedJoints:${id}:${x},${z},${yPlates},${rot}:${withdrawn.join(",")}`,
      (ticket) => ({
        op: "slantedJoints",
        ticket,
        body: id,
        pose: { x, z, yPlates, rot },
        withdrawn,
      }),
    );
    return answer.op === "slantedJoints" ? answer.joints : new Float64Array(0);
  }

  boxSeat(
    model: ModelConnectors,
    rot: number,
    ray: ArrayLike<number>,
    reach: number,
    out: Int32Array,
  ): boolean {
    const id = this.modelId(model);
    const words = this.request();
    words.push(id);
    words.push(rot);
    for (let k = 0; k < 6; k++) words.push(ray[k] ?? 0);
    words.push(reach);
    const answer = this.ask(LAYOUT_ASK.boxSeat);
    const seated = answer.next() === 1;
    const count = answer.next();
    for (let k = 0; k < count; k++) {
      const word = answer.next();
      if (k < out.length) out[k] = word;
    }
    return seated;
  }

  raySeats(
    held: ModelConnectors,
    rot: number,
    targets: ReadonlyArray<ModelConnectors | undefined>,
    poses: ReadonlyArray<LatticePose | undefined>,
    count: number,
    ray: Float64Array,
    frontDepth: Float64Array,
    reach: number,
    tableYPlates: number,
    skippedShapes: ArrayLike<number> | null,
    out: { values: Float64Array },
  ): number {
    const words = this.request();
    words.push(this.modelId(held));
    words.push(rot);
    words.copy(ray, 0, 6);
    words.copy(frontDepth, 0, 1);
    words.push(reach);
    words.push(tableYPlates);
    if (skippedShapes === null) {
      words.push(-1);
    } else {
      let skipped = 0;
      for (let k = 0; k < skippedShapes.length; k++) if (skippedShapes[k] === 1) skipped++;
      words.push(skipped);
      for (let k = 0; k < skippedShapes.length; k++) {
        if (skippedShapes[k] === 1) words.push(k);
      }
    }
    words.push(count);
    for (let k = 0; k < count; k++) {
      const target = targets[k];
      const pose = poses[k];
      if (!target || !pose) throw new RangeError("a connector seat target is missing");
      words.push(this.modelId(target));
      words.push(pose.x);
      words.push(pose.z);
      words.push(pose.yPlates);
      words.push(pose.rot);
    }
    const answer = this.ask(LAYOUT_ASK.raySeats);
    const length = answer.next();
    if (out.values.length < length) out.values = new Float64Array(length);
    for (let k = 0; k < length; k++) out.values[k] = answer.next();
    return length;
  }

  unseatableWarm(held: KernelConnectorModel): void {
    const seen: WarmShapes = new Map();
    this.editorEdit({
      op: "unseatableWarm",
      held: {
        owner: held.owner,
        pose: {
          x: held.pose.x,
          z: held.pose.z,
          yPlates: held.pose.yPlates,
          rot: held.pose.rot,
        },
        shift: [held.shift[0], held.shift[1], held.shift[2]],
        connectors: warmConnectors(held.connectors, seen),
        sites: warmConnectors(held.sites, seen),
      },
    });
  }

  unseatableOwner(
    held: KernelConnectorModel,
    placed: ReadonlyArray<KernelConnectorModel>,
    count: number,
  ): number {
    const key = `unseatable:${connectorKey(held)}|${placed.slice(0, count).map(connectorKey).join("|")}`;
    const answer = this.editorQuery(key, (ticket) => ({
      op: "unseatableOwner",
      ticket,
      held: connectorModelCopy(held),
      placed: placed.slice(0, count).map(connectorModelCopy),
    }));
    return answer.op === "unseatableOwner" ? answer.owner : -1;
  }

  tileAlign(input: TileAlignInput, into: Int32Array): void {
    const head = input.head.slice();
    const neighbours = input.neighbours.slice();
    const count = input.count;
    const answer = this.editorQuery(
      `tileAlign:${count}:${head.join(",")}:${neighbours.join(",")}`,
      (ticket) => ({ op: "tileAlign", ticket, input: { head, neighbours, count } }),
    );
    if (answer.op === "tileAlign") into.set(answer.aligned.subarray(0, into.length));
  }

  tilingFill(input: TilingInput, into: TilingCover): void {
    const tops = input.tops
      ? {
          groups: Array.from(input.tops.groups),
          overhang: input.tops.overhang,
          grid: input.tops.grid,
          existing: Array.from(input.tops.existing),
        }
      : undefined;
    const footing = input.footing ? Float64Array.from(input.footing) : undefined;
    const outlines = input.outlines ? Float64Array.from(input.outlines) : undefined;
    const copy: TilingInput = {
      held: Int32Array.from(input.held),
      regions: Float64Array.from(input.regions),
      blocked: Int32Array.from(input.blocked),
      plates: Int32Array.from(input.plates),
      excluded: Int32Array.from(input.excluded),
      limit: input.limit,
      ...(tops ? { tops } : {}),
      ...(footing ? { footing } : {}),
      ...(outlines ? { outlines } : {}),
    };
    const key = `tiling:${[copy.held, copy.regions, copy.blocked, copy.plates, copy.excluded]
      .map((list) => Array.from(list).join(","))
      .join(
        "|",
      )}:${copy.limit}:${tops ? JSON.stringify(tops) : ""}${footing ? `:${footing.join(",")}` : ""}${outlines ? `:outlines:${outlines.join(",")}` : ""}`;
    const answer = this.editorQuery(key, (ticket) => ({ op: "tilingFill", ticket, input: copy }));
    if (answer.op !== "tilingFill") return;
    into.bare = answer.bare;
    into.tiles = answer.tiles;
    into.existing = answer.existing;
  }

  holdFootprints(words: Uint32Array, floats: Float64Array): void {
    this.editorEdit({ op: "holdFootprints", words: words.slice(), floats: floats.slice() });
  }

  releaseFootprints(): void {
    this.editorEdit({ op: "releaseFootprints" });
  }

  compareFootprints(
    words: Uint32Array,
    floats: Float64Array,
    guideY: number,
    wordCount = words.length,
    floatCount = floats.length,
  ): Extract<EditorAnswer, { op: "compareFootprints" }> {
    const kept = this.footprintsAnswer;
    if (
      kept !== null &&
      this.footprintsEditor === this.editorEpoch &&
      this.footprintsA === this.worldA &&
      this.footprintsB === this.worldB &&
      this.footprintsGuide === guideY &&
      sameNumbers(this.footprintsWords, words, wordCount) &&
      sameNumbers(this.footprintsFloats, floats, floatCount)
    )
      return kept;
    const sentWords = words.slice(0, wordCount);
    const sentFloats = floats.slice(0, floatCount);
    const answer = this.editorQuery(
      `footprints:${sentWords.join(",")}|${sentFloats.join(",")}|${guideY}`,
      (ticket) => ({
        op: "compareFootprints",
        ticket,
        words: sentWords,
        floats: sentFloats,
        guideY,
      }),
    );
    if (answer.op !== "compareFootprints") throw LAYOUT_PENDING;
    this.footprintsWords = sentWords;
    this.footprintsFloats = sentFloats;
    this.footprintsGuide = guideY;
    this.footprintsEditor = this.editorEpoch;
    this.footprintsA = this.worldA;
    this.footprintsB = this.worldB;
    this.footprintsAnswer = answer;
    return answer;
  }

  private footprintsAnswer: Extract<EditorAnswer, { op: "compareFootprints" }> | null = null;
  private footprintsWords: Uint32Array = new Uint32Array(0);
  private footprintsFloats: Float64Array = new Float64Array(0);
  private footprintsGuide = 0;
  private footprintsEditor = -1;
  private footprintsA = -1;
  private footprintsB = -1;

  readonly coverage = new LayoutCoverage({
    sendCoverage: (call) => {
      this.owedReplies++;
      this.engine(call);
    },
    coverageState: () => {
      const state = this.current.state;
      if (state === "absent" || state === "failed") return "missing";
      return state === "loaded" && !this.recovering ? "ready" : "waiting";
    },
    coverageAnswersNow: () => !this.asynchronous && !this.holding,
    trackEngine: () => this.trackEngine(),
  });

  readonly planCoverage = { kernel: null, remote: this.coverage };

  private seamFloats = new Float64Array(64);

  private readonly remoteBoundsMeetSeam = (
    seams: Float64Array,
    bounds: Float64Array,
    offset: number,
  ): boolean => {
    const length = 6 + seams.length;
    if (this.seamFloats.length < length) this.seamFloats = new Float64Array(length * 2);
    const floats = this.seamFloats;
    floats.fill(0, 0, 6);
    floats[0] = bounds[offset] ?? Number.NaN;
    floats[2] = bounds[offset + 2] ?? Number.NaN;
    floats[3] = bounds[offset + 3] ?? Number.NaN;
    floats[5] = bounds[offset + 5] ?? Number.NaN;
    floats.set(seams, 6);
    return this.askSeam(PLAN_ASK_BOUNDS_SEAM, 0, length);
  };

  private askSeam(ask: number, count: number, length: number): boolean {
    if (!this.coverage.installed) throw new Error("the layout module is not loaded");
    const words = this.seamWords;
    words[3] = ask;
    words[4] = count;
    return this.coverage.trackPlan(words, words.length, this.seamFloats, length)[0] === 1;
  }

  private readonly seamWords = new Uint32Array(5);

  private useWorkerSeams(): void {
    useSeamEngine(this.remoteBoundsMeetSeam);
  }

  private readonly runFrameWaits = new Map<
    number,
    {
      readonly settle: (output: Float64Array | null) => void;
      readonly call: EngineCall;
      retried: boolean;
      unsent: boolean;
    }
  >();

  runFrameJudge(input: Float64Array, fit?: true): Promise<Float64Array | null> {
    return this.floatQuery((ticket) => ({
      op: "runFrameJudge",
      ticket,
      input,
      ...(fit ? { fit } : {}),
    }));
  }

  upperParts(input: Float64Array): Promise<Float64Array | null> {
    return this.floatQuery((ticket) => ({ op: "upperParts", ticket, input }));
  }

  crossingCheck(input: Float64Array): Promise<Float64Array | null> {
    return this.floatQuery((ticket) => ({ op: "crossingCheck", ticket, input }));
  }

  playObstacles(query: PlayObstacleQuery): Promise<Float64Array | null> {
    return this.floatQuery((ticket) => ({ op: "playObstacles", ticket, query }));
  }

  private async floatQuery(callFor: (ticket: number) => EngineCall): Promise<Float64Array | null> {
    const status = await this.start();
    if (status.state !== "loaded") return null;
    return new Promise((resolve) => {
      const ticket = this.nextEngineTicket++;
      const call = callFor(ticket);
      this.runFrameWaits.set(ticket, {
        settle: resolve,
        call,
        retried: false,
        unsent: this.recovering,
      });
      this.owedReplies++;
      if (this.recovering) return;
      try {
        this.engine(call);
      } catch {
        this.runFrameWaits.delete(ticket);
        this.owedReplies--;
        resolve(null);
      }
    });
  }

  private readonly verticalGapInputs = new WeakMap<Float64Array, number>();
  private nextVerticalGapInput = 0;

  verticalGaps(input: Float64Array): Float64Array {
    let id = this.verticalGapInputs.get(input);
    if (id === undefined) {
      id = this.nextVerticalGapInput++;
      this.verticalGapInputs.set(input, id);
    }
    const query = `verticalGaps:${id}`;
    const key = this.editorKey(query);
    const answer = this.editorQuery(
      query,
      (ticket) => ({ op: "verticalGaps", ticket, input: input.slice() }),
      key,
    );
    if (answer.op !== "verticalGaps") throw LAYOUT_PENDING;
    this.forgetEditorQuery(key);
    return answer.gaps;
  }

  private editAnswer = new Int32Array(16);

  editCheck(check: WorkerEditCheck, payload: Int32Array, length: number): Int32Array {
    const words = this.request();
    words.push(EDIT_CHECK_CODES[check]);
    words.push(length);
    for (let k = 0; k < length; k++) words.push(payload[k] ?? 0);
    const answer = this.ask(LAYOUT_ASK.editCheck);
    const count = answer.next();
    if (this.editAnswer.length < count) this.editAnswer = new Int32Array(count * 2);
    const out = this.editAnswer;
    for (let k = 0; k < count; k++) out[k] = answer.next();
    this.editAnswered = count;
    return out;
  }

  editAnswered = 0;

  bodyBuild(facts: BodyFacts): Extract<EditorAnswer, { op: "bodyBuild" }> {
    const known = this.bodyBuilds.get(facts);
    if (known) return known;
    const id = this.bodyBuildIds.get(facts) ?? this.nextId++;
    this.bodyBuildIds.set(facts, id);
    const answer = this.buildQuery(`bodyBuild:${id}`, (ticket) => ({
      op: "bodyBuild",
      ticket,
      facts,
    }));
    if (answer.op !== "bodyBuild") throw LAYOUT_PENDING;
    this.bodyBuilds.set(facts, answer);
    return answer;
  }

  modelBuild(staged: StagedModelTable): Uint32Array {
    const answer = this.buildQuery(`modelBuild:${stagedKey(staged)}`, (ticket) => ({
      op: "modelBuild",
      ticket,
      staged,
    }));
    if (answer.op !== "modelBuild") throw LAYOUT_PENDING;
    return answer.out;
  }

  private nextModelTable = 0;

  modelTableLater(staged: StagedModelTable): Promise<Uint32Array> {
    const query = `modelTable:${this.nextModelTable++}`;
    const key = `${ANY_WORLD}${query}`;
    return new Promise((resolve, reject) => {
      const fail = (error: unknown): void => {
        this.forgetEditorQuery(key);
        reject(error);
      };
      const attempt = (): void => {
        try {
          const answer = this.buildQuery(query, (ticket) => ({ op: "modelBuild", ticket, staged }));
          if (answer.op !== "modelBuild") throw LAYOUT_PENDING;
          this.forgetEditorQuery(key);
          resolve(answer.out);
        } catch (error) {
          if (!isLayoutPending(error)) {
            fail(error);
            return;
          }
          this.flush();
          void this.idle().then(attempt, fail);
        }
      };
      attempt();
    });
  }

  private forgetEditorQuery(key: string): void {
    const ticket = this.editorTickets.get(key);
    if (ticket === undefined) return;
    this.editorTickets.delete(key);
    this.editorAnswers.delete(ticket);
    this.editorUsed.delete(ticket);
  }

  guidewayRiding(
    request: Omit<Extract<EngineCall, { op: "guidewayRiding" }>, "op" | "ticket">,
  ): KernelRiding {
    const key = `guidewayRiding:${JSON.stringify(request, (_, value) =>
      ArrayBuffer.isView(value) ? Array.from(value as unknown as ArrayLike<number>) : value,
    )}`;
    const answer = this.editorQuery(key, (ticket) => ({
      op: "guidewayRiding",
      ticket,
      ...request,
    }));
    if (answer.op !== "guidewayRiding") throw LAYOUT_PENDING;
    return answer.riding;
  }

  boundsGrow(bounds: Float64Array): BoundsGrowth {
    const answer = this.editorQuery(`boundsGrow:${bounds.join(",")}`, (ticket) => ({
      op: "boundsGrow",
      ticket,
      bounds: bounds.slice(),
    }));
    if (answer.op !== "boundsGrow") throw LAYOUT_PENDING;
    return answer.growth;
  }

  settledSupport(): Extract<EngineReply, { kind: "support" }> | null {
    if (this.current.state !== "loaded") return null;
    const answer = this.supportAnswer;
    if (answer) {
      this.supportAnswer = null;
      this.supportSettling = false;
      if (this.supportChanged) this.requestSupportSettle();
      return answer;
    }
    if (!this.supportSettling && this.supportChanged) this.requestSupportSettle();
    return this.supportAnswer ? this.settledSupport() : null;
  }

  private requestSupportSettle(): void {
    this.supportSettling = true;
    this.supportChanged = false;
    this.owedReplies++;
    this.engine(SETTLE_SUPPORT);
  }

  get supportOwed(): boolean {
    return this.supportSettling || this.supportAnswer !== null;
  }

  engineAnswer(key: string, call: (ticket: number) => EngineCall): EngineReply {
    const known = this.engineTickets.get(key);
    if (known === undefined) {
      const ticket = this.nextEngineTicket++;
      this.engineTickets.set(key, ticket);
      if (this.engineTickets.size > ENGINE_TICKETS) {
        for (const [oldKey, oldTicket] of this.engineTickets) {
          if (!this.engineAnswers.has(oldTicket)) continue;
          this.engineTickets.delete(oldKey);
          this.engineAnswers.delete(oldTicket);
          break;
        }
      }
      this.owedReplies++;
      this.engine(call(ticket));
      const landed = this.engineAnswers.get(ticket);
      if (landed) return landed;
      throw LAYOUT_PENDING;
    }
    const answer = this.engineAnswers.get(known);
    if (!answer) throw LAYOUT_PENDING;
    return answer;
  }

  onLaidChange(listener: () => void): void {
    this.laidListeners.push(listener);
  }

  private laidJournaled = false;

  syncLaid(members: ReadonlyArray<NetworkMember>, changed: boolean): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (!changed && this.laidJournaled) return;
    if (changed) this.nextEpoch();
    this.post(endpoint, { kind: "laid", members });
    this.laidJournaled = true;
    if (!changed) return;
    for (const listener of this.laidListeners) listener();
  }

  private readonly heldConnectorEpochs = new Map<string, number>();
  private lastConnectorEpoch = 0;

  connectors(call: ConnectorCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (call.op === "hold") {
      const key = `${call.lattice}:${call.words.join(",")}`;
      const known = this.heldConnectorEpochs.get(key);
      if (known !== undefined) {
        this.connectorEpoch = known;
      } else {
        this.connectorEpoch = ++this.lastConnectorEpoch;
        this.heldConnectorEpochs.set(key, this.connectorEpoch);
      }
    } else {
      this.heldConnectorEpochs.clear();
      this.connectorEpoch = ++this.lastConnectorEpoch;
    }
    this.post(endpoint, { kind: "connectors", call });
  }

  get connectorVersion(): number {
    return this.connectorEpoch;
  }

  private generationOf(op: number): number {
    if (STATELESS_ASKS.has(op)) return STATELESS;
    return CONNECTOR_ASKS.has(op) ? this.connectorEpoch : this.worldA;
  }

  private generationBOf(op: number): number {
    return STATELESS_ASKS.has(op) || CONNECTOR_ASKS.has(op) ? NO_LANE : this.worldB;
  }

  private flightAt(flight: number): number {
    return flight % this.flightIds.length;
  }

  private growFlights(): void {
    const { flightIds, flightLanes, flightHovers } = this;
    const room = flightIds.length * 2;
    this.flightIds = new Int32Array(room).fill(NO_FLIGHT);
    this.flightLanes = new Int32Array(room * 2);
    this.flightHovers = Array.from({ length: room });
    for (let at = 0; at < flightIds.length; at++) {
      const flight = flightIds[at] ?? NO_FLIGHT;
      if (flight === NO_FLIGHT) continue;
      const to = this.flightAt(flight);
      this.flightIds[to] = flight;
      this.flightLanes[to * 2] = flightLanes[at * 2] ?? STATELESS;
      this.flightLanes[to * 2 + 1] = flightLanes[at * 2 + 1] ?? NO_LANE;
      this.flightHovers[to] = flightHovers[at];
    }
  }

  private flight(generation: number, generationB: number): number {
    const flight = this.nextFlight;
    this.nextFlight = (flight + 1) & SMALL_INT_MASK;
    if (this.flightIds[this.flightAt(flight)] !== NO_FLIGHT) this.growFlights();
    const at = this.flightAt(flight);
    this.flightIds[at] = flight;
    this.flightLanes[at * 2] = generation;
    this.flightLanes[at * 2 + 1] = generationB;
    return flight;
  }

  private landed(reply: Extract<LayoutReply, { kind: "answer" }>): void {
    const at = this.flightAt(reply.generation);
    if (this.flightIds[at] !== reply.generation) return;
    this.flightIds[at] = NO_FLIGHT;
    const generation = this.flightLanes[at * 2] ?? STATELESS;
    const generationB = this.flightLanes[at * 2 + 1] ?? NO_LANE;
    const { op, args, argCount } = reply;
    const hash = hashOf(op, args, argCount);
    const current = generation === this.generationOf(op) && generationB === this.generationBOf(op);
    const claims = current && op !== LAYOUT_ASK.aim;
    const slot =
      this.find(op, generation, generationB, hash, args, argCount) ??
      (claims ? this.claim(op, generation, generationB, hash, args, argCount) : null);
    if (!slot) return;
    this.keep(slot, reply.answer, reply.answerCount, reply.error);
  }

  private keep(slot: AnswerSlot, answer: Float64Array, count: number, error: unknown): void {
    slot.used = ++this.uses;
    if (!slot.answered || (slot.error !== null && error === null))
      slot.answerWith(answer, count, error);
  }

  private landedHover(reply: Extract<LayoutReply, { kind: "hovered" }>, follow: number): void {
    const at = this.flightAt(reply.generation);
    const followUp = follow === HOVER_FOLLOW.now;
    if (
      followUp ? this.lastHoverFlight !== reply.generation : this.flightIds[at] !== reply.generation
    ) {
      return;
    }
    const generation = followUp ? this.lastHoverLane : (this.flightLanes[at * 2] ?? STATELESS);
    const generationB = followUp ? this.lastHoverLaneB : (this.flightLanes[at * 2 + 1] ?? NO_LANE);
    if (!followUp) {
      this.hoverAimCount = 0;
      this.hoverArenaCount = 0;
      this.liftedOwners.length = 0;
      this.lastHoverFlight = reply.generation;
      this.lastHoverLane = generation;
      this.lastHoverLaneB = generationB;
      const asked = this.flightHovers[at];
      this.flightHovers[at] = this.lastHoverRequest;
      this.lastHoverRequest = asked;
      this.turnFollowUp = follow === HOVER_FOLLOW.later;
    } else {
      this.turnFollowUp = false;
    }
    const words = reply.words;
    const request = this.lastHoverRequest ?? NO_HOVER;
    const answers = words[HOVER_REPLY.answers] ?? 0;
    let cursor = HOVER_REPLY.header;
    for (let a = 0; a < answers; a++) {
      const op = (words[cursor] ?? 0) as LayoutAskOp;
      const shared = words[cursor + 1] ?? 0;
      const tail = words[cursor + 2] ?? 0;
      const argCount = shared + tail;
      const argsAt = this.hoverArenaCount;
      this.reserveHoverArena(argCount);
      const arena = this.hoverArena;
      for (let k = 0; k < shared; k++) arena[argsAt + k] = request[k] ?? 0;
      for (let k = 0; k < tail; k++) arena[argsAt + shared + k] = words[cursor + 3 + k] ?? 0;
      cursor += 3 + tail;
      const answerCount = words[cursor] ?? 0;
      const answerAt = argsAt + argCount;
      this.reserveHoverArena(argCount + answerCount);
      const stored = this.hoverArena;
      for (let k = 0; k < answerCount; k++) stored[answerAt + k] = words[cursor + 1 + k] ?? 0;
      cursor += 1 + answerCount;
      this.hoverArenaCount = answerAt + answerCount;
      const errors = reply.errors;
      const error = errors !== null && a < errors.length ? errors[a] : null;
      const lane = CONNECTOR_ASKS.has(op) ? this.connectorEpoch : generation;
      const laneB = STATELESS_ASKS.has(op) || CONNECTOR_ASKS.has(op) ? NO_LANE : generationB;
      if (op === LAYOUT_ASK.aim) {
        this.keepHoverAim(lane, laneB, argsAt, argCount, answerAt, answerCount, error);
        continue;
      }
      const current = lane === this.generationOf(op) && laneB === this.generationBOf(op);
      if (!current) continue;
      const args = this.hoverArgsView(argsAt, argCount);
      const hash = hashOf(op, args, argCount);
      const slot =
        this.find(op, lane, laneB, hash, args, argCount) ??
        this.claim(op, lane, laneB, hash, args, argCount);
      this.keep(slot, this.hoverArgsView(answerAt, answerCount), answerCount, error);
    }
    const lifted = words[HOVER_REPLY.lifted] ?? 0;
    if (!followUp) {
      for (let k = 0; k < lifted; k++) this.liftedOwners.push(words[cursor + k] ?? 0);
    }
    if (!followUp) this.flightIds[at] = NO_FLIGHT;
    const pending = this.hoverPending;
    if (pending) {
      this.serveHoverAim(pending);
      if (pending.answered) this.hoverPending = null;
    }
  }

  private flightHovers: Array<Float64Array | undefined> = Array.from({
    length: FLIGHTS,
  });
  private hoverArena = new Float64Array(BATCH_WORDS * 4);
  private hoverArenaCount = 0;
  private hoverView = new Float64Array(BATCH_WORDS);
  private readonly hoverAimStore: HoverAim[] = [];
  private hoverAimCount = 0;
  private readonly liftedOwners: number[] = [];
  private lastHoverFlight = NO_FLIGHT;
  private lastHoverLane = STATELESS;
  private lastHoverLaneB = NO_LANE;
  private lastHoverRequest: Float64Array | undefined;
  private turnFollowUp = false;
  private readonly recycleRequest: { readonly kind: "recycle"; words: Float64Array } = {
    kind: "recycle",
    words: new Float64Array(0),
  };

  private rememberHover(flight: number, words: Float64Array, from: number, count: number): void {
    const at = this.flightAt(flight);
    let request = this.flightHovers[at];
    if (request === undefined || request.length < count) {
      request = new Float64Array(Math.max(BATCH_WORDS, count * 2));
      this.flightHovers[at] = request;
    }
    for (let k = 0; k < count; k++) request[k] = words[from + k] ?? 0;
  }

  private reserveHoverArena(count: number): void {
    const needed = this.hoverArenaCount + count;
    if (needed <= this.hoverArena.length) return;
    const grown = new Float64Array(Math.max(needed, this.hoverArena.length * 2));
    grown.set(this.hoverArena);
    this.hoverArena = grown;
  }

  private hoverArgsView(at: number, count: number): Float64Array {
    if (this.hoverView.length < count) this.hoverView = new Float64Array(count * 2);
    const view = this.hoverView;
    for (let k = 0; k < count; k++) view[k] = this.hoverArena[at + k] ?? 0;
    return view;
  }

  private keepHoverAim(
    generation: number,
    generationB: number,
    argsAt: number,
    argCount: number,
    answerAt: number,
    answerCount: number,
    error: unknown,
  ): void {
    let aim = this.hoverAimStore[this.hoverAimCount];
    if (!aim) {
      aim = { generation, generationB, argsAt, argCount, answerAt, answerCount, error };
      this.hoverAimStore.push(aim);
    }
    aim.generation = generation;
    aim.generationB = generationB;
    aim.argsAt = argsAt;
    aim.argCount = argCount;
    aim.answerAt = answerAt;
    aim.answerCount = answerCount;
    aim.error = error;
    this.hoverAimCount++;
  }

  private recycleReply(words: Float64Array): void {
    const endpoint = this.endpoint;
    if (!endpoint || !this.asynchronous || !(words.buffer instanceof ArrayBuffer)) return;
    this.recycleRequest.words = words;
    this.batchTransfer[0] = words.buffer;
    endpoint.post(this.recycleRequest, this.batchTransfer);
  }

  private hoverPending: AnswerSlot | null = null;
  get lifted(): ReadonlyArray<number> {
    return this.liftedOwners;
  }

  private serveHoverAim(slot: AnswerSlot): void {
    const found = this.hoverAimOf(slot);
    if (!found) return;
    slot.answerWith(
      this.hoverArgsView(found.answerAt, found.answerCount),
      found.answerCount,
      found.error,
    );
    slot.used = ++this.uses;
  }

  private hoverAimOf(slot: AnswerSlot): HoverAim | null {
    for (let k = 0; k < this.hoverAimCount; k++) {
      const aim = this.hoverAimStore[k];
      if (!aim) continue;
      const args = this.hoverArgsView(aim.argsAt, aim.argCount);
      const hash = hashOf(LAYOUT_ASK.aim, args, aim.argCount);
      if (slot.holds(LAYOUT_ASK.aim, aim.generation, aim.generationB, hash, args, aim.argCount)) {
        return aim;
      }
    }
    return null;
  }

  private turnAimOf(words: Float64Array): boolean {
    const withdrawn = words[0] ?? 0;
    const laidAt = 1 + withdrawn;
    const prefix = laidAt + 1 + (words[laidAt] ?? 0);
    return words[prefix + 7] === EVERY_TURN && words[prefix + 9] === NEXT_TURN;
  }

  hover(plan: HoverPlan): LayoutCursor {
    const endpoint = this.loaded();
    const words = this.requestWords;
    const generation = this.generationOf(LAYOUT_ASK.aim);
    const generationB = this.generationBOf(LAYOUT_ASK.aim);
    const hash = hashOf(LAYOUT_ASK.aim, words.words, words.count);
    const aimCount = words.count;
    let slot = this.find(LAYOUT_ASK.aim, generation, generationB, hash, words.words, words.count);
    if (slot === null) {
      slot = this.claim(LAYOUT_ASK.aim, generation, generationB, hash, words.words, words.count);
      const known = this.hoverAimOf(slot);
      if (known) {
        slot.answerWith(
          this.hoverArgsView(known.answerAt, known.answerCount),
          known.answerCount,
          known.error,
        );
      } else if (this.turnFollowUp && this.turnAimOf(words.words)) {
        this.hoverPending = slot;
      } else {
        this.flushFacts(endpoint);
        if (this.owedReplies === 0 && !this.passing) this.beginBatch();
        const batch = this.batchWords;
        batch.push(LAYOUT_BATCH.ask);
        batch.push(LAYOUT_ASK.hover);
        batch.push(this.flight(generation, generationB));
        const countAt = batch.count;
        batch.push(aimCount + HOVER_PLAN_WORDS);
        batch.copy(words.words, 0, aimCount);
        batch.push(plan.model);
        batch.push(plan.volumes);
        batch.push(plan.baseTop);
        const resting = this.laterResting;
        this.laterResting = null;
        batch.push(resting ? plan.flags | HOVER_PLAN.resting : plan.flags);
        batch.push(plan.turnWalk);
        batch.push(resting?.[0] ?? 0);
        batch.push(resting?.[1] ?? 0);
        batch.push(resting?.[2] ?? 0);
        const lift = this.roadLiftTemplate;
        const liftCount = lift ? this.keptRoadLiftCount : 0;
        batch.push(liftCount);
        if (lift) batch.copy(lift, 0, liftCount);
        batch.push(this.flatOwnerIds.length);
        for (let k = 0; k < this.flatOwnerIds.length; k++) batch.push(this.flatOwnerIds[k] ?? 0);
        this.flatOwnerIds = NO_OWNERS;
        this.roadLiftTemplate = null;
        batch.words[countAt] = batch.count - countAt - 1;
        this.hoverPending = slot;
        this.rememberHover(
          batch.words[countAt - 1] ?? 0,
          batch.words,
          countAt + 1,
          batch.count - countAt - 1,
        );
        this.turnFollowUp = (plan.flags & HOVER_PLAN.turn) !== 0;
        this.owedReplies++;
        this.flush();
      }
    }
    if (!slot.answered) throw LAYOUT_PENDING;
    if (slot.error !== null) throw slot.error;
    slot.used = ++this.uses;
    return slot.read(this.answerCursor);
  }

  nextEpoch(): void {
    const words = this.epochWords;
    words[0] = this.epoch;
    this.changeWorld(words, words.length);
    words[0] = ++this.epoch;
    this.changeWorld(words, words.length);
  }

  private readonly roadSurfaces = new Map<string, BuiltRoadSurface>();

  roadsParts(parts: RoadParts): BuiltRoadSurface {
    const key = roadKey(parts);
    const known = this.roadSurfaces.get(key);
    if (known) return known;
    const words = this.request();
    words.push(parts.minX);
    words.push(parts.minZ);
    words.push(parts.columns);
    words.push(parts.rows);
    words.push(parts.floats.length);
    for (let k = 0; k < parts.floats.length; k++) words.push(parts.floats[k] ?? 0);
    words.push(parts.words.length);
    for (let k = 0; k < parts.words.length; k++) words.push(parts.words[k] ?? 0);
    const answer = this.ask(LAYOUT_ASK.roadsParts);
    const skippedRoadParts = answer.next();
    if (answer.next() === 0) {
      const empty = { road: null, skippedRoadParts };
      this.roadSurfaces.set(key, empty);
      return empty;
    }
    const cells = parts.columns * parts.rows;
    const topSixteenths = new Int32Array(cells);
    const studSixteenths = new Int32Array(cells);
    const road = new Uint8Array(cells);
    const occupied = new Uint8Array(cells);
    for (let c = 0; c < cells; c++) {
      topSixteenths[c] = answer.next();
      studSixteenths[c] = answer.next();
      road[c] = answer.next();
      occupied[c] = answer.next();
    }
    const patches = new Float64Array(answer.next());
    for (let k = 0; k < patches.length; k++) patches[k] = answer.next();
    const built = {
      road: {
        minX: parts.minX,
        minZ: parts.minZ,
        columns: parts.columns,
        rows: parts.rows,
        topSixteenths,
        studSixteenths,
        road,
        occupied,
        ...(patches.length > 0 ? { patches } : {}),
      },
      skippedRoadParts,
    };
    this.roadSurfaces.set(key, built);
    return built;
  }

  openPins(tables: ReadonlyArray<TableColumns>): Promise<ReadonlyArray<number | null>> {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    this.nextEpoch();
    return new Promise((resolve) => {
      this.settlePins = resolve;
      this.owedReplies++;
      this.post(endpoint, { kind: "pins", tables });
    });
  }

  private trackEngineOf: LayoutTrackEngine | null = null;

  private droppedRecoveries = 0;

  get restarts(): number {
    return this.workerEpoch + this.droppedRecoveries;
  }

  trackEngine(): LayoutTrackEngine {
    this.trackEngineOf ??= new LayoutTrackEngine(this);
    return this.trackEngineOf;
  }

  modelTrack(jobs: ReadonlyArray<ModelJob>): Uint32Array {
    const words = this.request();
    writeValue(words, jobs);
    const answer = this.ask(LAYOUT_ASK.modelTrack);
    const count = answer.next();
    if (this.modelTrackOut.length !== count) this.modelTrackOut = new Uint32Array(count);
    const out = this.modelTrackOut;
    for (let k = 0; k < count; k++) out[k] = answer.next();
    return out;
  }

  private modelTrackOut = new Uint32Array(0);

  trackSeat(
    model: Uint32Array,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    cells: number,
    out: Int32Array,
  ): boolean {
    const words = this.request();
    writeInts(words, model, model.length);
    words.push(x);
    words.push(z);
    words.push(yPlates);
    words.push(rot);
    words.push(cells);
    const answer = this.ask(LAYOUT_ASK.trackSeat);
    const found = answer.next() === 1;
    for (let k = 0; k < out.length; k++) out[k] = answer.next();
    return found;
  }

  editWords(): LayoutWords {
    return this.editWordsBuffer.reset();
  }

  edit(op: LayoutEditOp): void {
    if (!this.recovering) this.flushFacts(this.loaded());
    const words = this.editWordsBuffer;
    const batch = this.batchWords;
    this.editsQueued = true;
    batch.push(LAYOUT_BATCH.edit);
    batch.push(op);
    batch.push(words.count);
    batch.copy(words.words, 0, words.count);
  }

  request(): LayoutWords {
    return this.requestInto(this.requestWords);
  }

  requestInto(into: LayoutWords): LayoutWords {
    const words = into.reset();
    this.withdrawnIds.writeTo(words);
    this.laidIds.writeTo(words);
    return words;
  }

  lastRequest(): LayoutWords {
    return this.requestWords;
  }

  ask(op: LayoutAskOp): LayoutCursor {
    const endpoint = this.loaded();
    const words = this.requestWords;
    const generation = this.generationOf(op);
    const generationB = this.generationBOf(op);
    const previous = this.lastAsked;
    const predicted = previous === null ? null : previous.following;
    let slot =
      predicted !== null &&
      predicted.answered &&
      predicted.holds(op, generation, generationB, predicted.hash, words.words, words.count)
        ? predicted
        : null;
    if (slot === null) {
      const hash = hashOf(op, words.words, words.count);
      slot = this.find(op, generation, generationB, hash, words.words, words.count);
      if (slot === null) {
        this.flushFacts(endpoint);
        if (this.owedReplies === 0 && !this.passing) this.beginBatch();
        slot = this.claim(op, generation, generationB, hash, words.words, words.count);
        const batch = this.batchWords;
        batch.push(LAYOUT_BATCH.ask);
        batch.push(op);
        batch.push(this.flight(generation, generationB));
        batch.push(words.count);
        batch.copy(words.words, 0, words.count);
        this.owedReplies++;
        if (!this.holding) this.flush();
      }
      if (previous !== null) previous.following = slot;
    }
    this.lastAsked = slot;
    if (!slot.answered) throw LAYOUT_PENDING;
    if (slot.error !== null) throw slot.error;
    slot.used = ++this.uses;
    return slot.read(this.answerCursor);
  }

  private find(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): AnswerSlot | null {
    if (op === LAYOUT_ASK.aim) {
      const aim = this.aimSlot;
      return aim.holds(op, generation, generationB, hash, key, count) ? aim : null;
    }
    return this.answers.find(op, generation, generationB, hash, key, count);
  }

  private evictable(slot: AnswerSlot): boolean {
    if (slot.generation !== this.generationOf(slot.op)) return true;
    if (slot.generationB !== this.generationBOf(slot.op)) return true;
    return slot.answered && slot.used <= this.previousBatchStart;
  }

  private beginBatch(): void {
    this.previousBatchStart = this.batchStart;
    this.batchStart = this.uses;
    if (this.editorTickets.size > EDITOR_TICKETS) this.pruneEditorQueries();
  }

  private claim(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): AnswerSlot {
    if (op === LAYOUT_ASK.aim) {
      this.aimAnswers.restart();
      this.aimSlot.ask(op, generation, generationB, hash, key, count);
      this.aimSlot.used = ++this.uses;
      return this.aimSlot;
    }
    const slot = this.answers.claim(op, generation, generationB, hash, key, count);
    slot.used = ++this.uses;
    return slot;
  }

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    if (this.withdrawing) throw new Error("placements are already withdrawn");
    this.withdrawing = true;
    placements.forEach(this.addWithdrawn);
    try {
      return during();
    } finally {
      this.withdrawnIds.top = 0;
      this.withdrawing = false;
    }
  }

  private readonly addWithdrawn = (placement: number): void => {
    this.withdrawnIds.push(placement);
  };

  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T {
    if (pieces.size === 0) return during();
    const mark = this.laidIds.top;
    pieces.forEach(this.addLaid);
    try {
      return during();
    } finally {
      this.laidIds.top = mark;
    }
  }

  private readonly addLaid = (piece: number): void => {
    if (!this.laidIds.includes(piece)) this.laidIds.push(piece);
  };

  get waiting(): boolean {
    return this.recovering || this.owedReplies > 0;
  }

  get owed(): number {
    return this.owedReplies;
  }

  idle(): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = (error?: Error): void => {
        if (error !== undefined) reject(error);
        else if (this.current.state === "failed") reject(new Error(this.current.reason));
        else if (this.owedReplies === 0 && !this.recovering) resolve();
        else this.waiters.push(check);
      };
      check();
    });
  }

  private walkOf(walk: number): WalkAnswer | null {
    const known = this.walks[walk % WALK_RING];
    return known && known.id === walk ? known : null;
  }

  private stopRunning(known: WalkAnswer): void {
    if (!known.running) return;
    known.running = false;
    this.owedReplies--;
  }

  walkCancelled(walk: number): void {
    const known = this.walkOf(walk);
    if (!known) return;
    this.stopRunning(known);
    known.id = NO_WALK;
  }

  walkRunning(walk: number): void {
    const known = this.walkOf(walk);
    if (known && known.count === 0 && !known.running) {
      known.running = true;
      this.owedReplies++;
    }
  }

  reserveWalk(): number {
    const walk = this.nextWalk++;
    const known = this.walks[walk % WALK_RING];
    if (!known) throw new RangeError(`walk ${walk} has no slot`);
    this.stopRunning(known);
    known.id = walk;
    known.count = 0;
    return walk;
  }

  beginWalk(): number {
    const walk = this.nextWalk++;
    this.walkCancelled(walk - 1);
    const known = this.walks[walk % WALK_RING];
    if (!known) throw new RangeError(`walk ${walk} has no slot`);
    this.stopRunning(known);
    known.id = walk;
    known.count = 0;
    return walk;
  }

  get drivesWalks(): boolean {
    return this.drive !== DRIVEN_ELSEWHERE;
  }

  finishDrivenWalk(): void {
    if (!this.drivesWalks || this.owedReplies === 0) return;
    for (const walk of this.walks) {
      if (walk.running) this.walkAnswer(walk.id, Number.POSITIVE_INFINITY);
    }
  }

  walkAnswer(walk: number, deadlineMs: number, budget: number = NO_BUDGET): LayoutCursor | null {
    const known = this.walkOf(walk);
    if (!known) return null;
    if (known.count === 0) {
      this.sending++;
      try {
        this.drive.until(deadlineMs, budget);
      } finally {
        this.sending--;
      }
    }
    return known.count === 0 ? null : this.answerCursor.over(known.answer);
  }
}

const PARKED_DRAGS = 8;
const KIT_HEADINGS = 16;

type Kernel = LayoutKernel;
type Arg<K extends keyof Kernel, N extends number> = Parameters<
  Extract<Kernel[K], (...args: never[]) => unknown>
>[N];
type Out<K extends keyof Kernel> = ReturnType<Extract<Kernel[K], (...args: never[]) => unknown>>;

interface RampCall {
  readonly op: number;
  readonly kit: number;
  readonly clearance: number;
  readonly tops: number;
  readonly startHeading: number;
  readonly finalHeading: number;
  readonly startOwner: number;
  readonly goalOwner: number;
  readonly words: Uint32Array;
  readonly floats: Float64Array;
  readonly wordCount: number;
  readonly floatCount: number;
}

interface ClientDrag {
  step: number;
  answers: number;
  sentAnswers: number;
  parked: boolean;
  pass: number;
  readonly scene: number;
  readonly call: RampCall;
}

function copyRamp(call: RampCall): RampCall {
  return {
    ...call,
    words: call.words.slice(0, call.wordCount),
    floats: call.floats.slice(0, call.floatCount),
  };
}

function sameRamp(a: RampCall, b: RampCall): boolean {
  if (
    a.op !== b.op ||
    a.kit !== b.kit ||
    a.clearance !== b.clearance ||
    a.tops !== b.tops ||
    a.startHeading !== b.startHeading ||
    a.finalHeading !== b.finalHeading ||
    a.startOwner !== b.startOwner ||
    a.goalOwner !== b.goalOwner ||
    a.wordCount !== b.wordCount ||
    a.floatCount !== b.floatCount
  )
    return false;
  for (let k = 0; k < a.wordCount; k++) if (a.words[k] !== b.words[k]) return false;
  for (let k = 0; k < a.floatCount; k++) if (!Object.is(a.floats[k], b.floats[k])) return false;
  return true;
}

function writeSeamPose(words: LayoutWords, pose: Arg<"trackSeamRuns", 1>): void {
  for (let k = 0; k < 8; k++) words.push(Number(pose.position[k] ?? 0));
  words.push(pose.heading);
}

function slimKit(kit: Arg<"trackKitNew", 0>): Arg<"trackKitNew", 0> {
  return {
    maxStepLdu: kit.maxStepLdu,
    minLengthLdu: kit.minLengthLdu,
    basisX: Float64Array.from(kit.basisX),
    basisZ: Float64Array.from(kit.basisZ),
    frames: kit.frames.map((frame) => {
      const entry = frame.move.piece.connectors[frame.move.from];
      const connectors: Array<{
        readonly position: ArrayLike<bigint | number>;
        readonly heading: number;
      }> = [];
      if (entry) connectors[frame.move.from] = { position: entry.position, heading: entry.heading };
      return {
        delta: Float64Array.from(frame.delta),
        turn: frame.turn,
        lengthLdu: frame.lengthLdu,
        boxes: Float64Array.from(frame.boxes),
        outlines: Array.from({ length: KIT_HEADINGS }, (_, heading) =>
          Float64Array.from(frame.outlines[heading] ?? []),
        ),
        move: { from: frame.move.from, piece: { connectors } },
      };
    }),
  } as Arg<"trackKitNew", 0>;
}

export interface TrackEngineAmong {
  networkAmong(ends: ReadonlyArray<Arg<"networkAmong", 0>[number]>): Out<"networkAmong">;
}

const CLEARANCE_TRANSITIONS = 1024;

interface ClearanceTransition {
  readonly id: number;
  readonly index: number;
  readonly outline: Float64Array;
  readonly before: number;
  readonly after: number;
}

export class LayoutTrackEngine {
  private nextId = 1;
  private epoch = -1;
  private readonly kits = new Map<number, Arg<"trackKitNew", 0>>();
  private readonly outlines = new SentOutlines();
  private askedBelow = 0;
  private readonly seamKits = new Map<number, Arg<"trackSeamKitNew", 1>>();
  private seams: Arg<"trackSeamsSet", 0> | null = null;
  private outerLoop: Arg<"trackOuterLoop", 0> | null = null;
  private insertions: readonly [Arg<"trackInsertionsPrepare", 0>, Uint32Array | undefined] | null =
    null;
  private ramps: RampCall[] = [];
  private readonly jobs = new Map<number, ClientDrag>();
  private dragOutput = new Int32Array(64);
  private planFound = new Int32Array(8);
  private planOutlines: Arg<"trackPlanOpen", 0> = [];
  private planOutlineCount = 0;
  private planPieceCount = 0;
  private planRegions: Arg<"trackPlanOpen", 3> = [];
  private planAsk = 0;
  private readonly roomBits = new Uint32Array(2);
  private readonly roomValue = new Float64Array(this.roomBits.buffer);
  trackPlanWords: Uint32Array = new Uint32Array(0);
  trackPlanFloats: Float64Array = new Float64Array(0);
  trackPlanPieceWord = 0;
  trackPlanPieceFloat = 0;
  trackPlanTailWord = 0;
  trackPlanTailFloat = 0;
  among: TrackEngineAmong | null = null;
  readonly drag: TrackDrag;

  constructor(private readonly link: LayoutLink) {
    this.drag = new TrackDrag(this as unknown as LayoutKernel);
  }

  askEach(count: number, ask: (index: number) => void): void {
    this.link.askEach(count, ask);
  }

  sync(): void {
    if (this.epoch === this.link.restarts) return;
    const fresh = this.epoch === -1;
    this.epoch = this.link.restarts;
    if (!fresh) this.sendAll();
  }

  private sendAll(): void {
    this.send(TRACK_ENGINE.reset);
    this.sent();
    for (const [id, kit] of this.kits) {
      const words = this.send(TRACK_ENGINE.kitNew);
      words.push(id);
      writeValue(words, kit);
      this.sent();
    }
    const told = new Set<SharedOutline>();
    for (const [id, { length }] of this.outlines.lists.all) {
      this.send(TRACK_ENGINE.clearanceNew).push(id);
      this.sent();
      this.sendOutlines(id, length, (words, index) => {
        this.outlines.writeAgain(words, id, index, told);
      });
    }
    for (const [id, frames] of this.seamKits) {
      const words = this.send(TRACK_ENGINE.seamKitNew);
      words.push(id);
      writeValue(words, frames);
      this.sent();
    }
    if (this.seams) {
      writeValue(this.send(TRACK_ENGINE.seamsSet), this.seams);
      this.sent();
    }
    if (this.outerLoop) {
      writeValue(this.send(TRACK_ENGINE.outerLoop), this.outerLoop);
      this.sent();
    }
    if (this.insertions) {
      writeValue(this.send(TRACK_ENGINE.insertionsPrepare), this.insertions);
      this.sent();
    }
    for (const ramp of this.ramps) this.sendRamp(ramp);
    this.jobs.clear();
  }

  private sentOp = 0;

  private send(op: number): LayoutWords {
    this.sentOp = op;
    const words = this.link.editWords();
    words.push(op);
    return words;
  }

  private sent(): void {
    const op = this.sentOp;
    this.sendEdit();
    if (op === TRACK_ENGINE.dragDrop || op === TRACK_ENGINE.dragAnswer) return;
    this.forgetClearanceVersions();
    this.newScene();
  }

  private sendEdit(): void {
    this.link.edit(LAYOUT_EDIT.trackEngine);
    this.link.flushFull();
  }

  private scene = 0;
  private lastScene = 0;
  private readonly clearanceTrail: ClearanceTransition[] = [];
  private readonly clearanceTransitions = new Map<number, ClearanceTransition[]>();
  private clearanceTransitionCount = 0;

  private forgetClearanceVersions(): void {
    this.clearanceTrail.length = 0;
    this.clearanceTransitions.clear();
    this.clearanceTransitionCount = 0;
  }

  private newScene(): void {
    this.scene = ++this.lastScene;
  }

  private sendOutlines(
    id: number,
    count: number,
    write: (words: LayoutWords, index: number) => void,
  ): void {
    for (let index = 0; index < count;) {
      const words = this.send(TRACK_ENGINE.clearanceAdd);
      words.push(id);
      const countAt = words.count;
      words.push(0);
      const first = index;
      while (index < count && words.count < MOST_QUEUED_WORDS) write(words, index++);
      words.words[countAt] = index - first;
      this.sendEdit();
    }
  }

  private sentOutlines(id: number, added: number): void {
    if (added > 0) this.clearanceChanged(id);
    if (id >= this.askedBelow) return;
    const outlines = this.outlines.lists.of(id);
    for (let index = outlines.length - added; index < outlines.length; index++) {
      const outline = outlines[index];
      if (outline) this.followAppend(id, index, outline.points);
    }
  }

  private followAppend(id: number, index: number, outline: Float64Array): void {
    let transitions = this.clearanceTransitions.get(this.scene);
    if (transitions) {
      for (let k = 0; k < transitions.length; k++) {
        const transition = transitions[k];
        if (
          transition &&
          transition.id === id &&
          transition.index === index &&
          sameOutline(transition.outline, outline)
        ) {
          this.clearanceTrail.push(transition);
          this.scene = transition.after;
          return;
        }
      }
    }
    if (this.clearanceTransitionCount >= CLEARANCE_TRANSITIONS) {
      this.forgetClearanceVersions();
      transitions = undefined;
    }
    const before = this.scene;
    this.newScene();
    const transition: ClearanceTransition = { id, index, outline, before, after: this.scene };
    if (transitions) transitions.push(transition);
    else this.clearanceTransitions.set(before, [transition]);
    this.clearanceTransitionCount++;
    this.clearanceTrail.push(transition);
  }

  private sentClearanceTruncate(id: number, count: number, removed: number): void {
    this.sendEdit();
    const trail = this.clearanceTrail;
    const first = trail.length - removed;
    let restored = removed > 0 && first >= 0;
    for (let k = 0; restored && k < removed; k++) {
      const transition = trail[first + k];
      restored = transition !== undefined && transition.id === id && transition.index === count + k;
    }
    if (restored) {
      const transition = trail[first];
      if (transition) {
        trail.length = first;
        this.scene = transition.before;
        return;
      }
    }
    this.forgetClearanceVersions();
    this.newScene();
  }

  private mutate(op: number): LayoutWords {
    this.sync();
    return this.send(op);
  }

  private readonly clearanceVersions = new Map<number, number>();
  private lastClearanceVersion = 0;

  clearanceVersion(id: number): number {
    this.askedBelow = this.nextId;
    this.sync();
    return this.clearanceVersions.get(id) ?? 0;
  }

  private clearanceChanged(id: number): void {
    this.clearanceVersions.set(id, ++this.lastClearanceVersion);
  }

  private begin(op: number, revision?: number): LayoutWords {
    this.askedBelow = this.nextId;
    this.sync();
    const words = this.link.request();
    words.push(op);
    words.push(revision ?? this.scene);
    return words;
  }

  private finish(): LayoutCursor {
    return this.link.ask(LAYOUT_ASK.trackEngine);
  }

  private readonly decodedWords: Array<Float64Array | undefined> = [];
  private readonly decodedCounts = new Int32Array(64);
  private readonly decodedValues: unknown[] = [];
  private seamMoves = new Int32Array(16);
  private readonly noSkips = new Int32Array(0);
  private readonly scratchRamp: { -readonly [K in keyof RampCall]: RampCall[K] } = {
    op: 0,
    kit: 0,
    clearance: 0,
    tops: 0,
    startHeading: 0,
    finalHeading: 0,
    startOwner: 0,
    goalOwner: 0,
    words: new Uint32Array(0),
    floats: new Float64Array(0),
    wordCount: 0,
    floatCount: 0,
  };
  private readonly insertionBlueprint = {
    pieces: [] as Arg<"trackInsertions", 0>["pieces"],
    ends: [] as Arg<"trackInsertions", 0>["ends"],
    modelEnds: undefined as Arg<"trackInsertions", 0>["modelEnds"],
  };

  private decoded(op: number, answer: LayoutCursor): unknown {
    const length = valueLength(answer);
    let kept = this.decodedWords[op];
    if (kept !== undefined && this.decodedCounts[op] === length) {
      let same = true;
      for (let k = 0; k < length; k++) {
        if (!Object.is(kept[k], answer.peek(k))) {
          same = false;
          break;
        }
      }
      if (same) {
        answer.at += length;
        return this.decodedValues[op];
      }
    }
    if (kept === undefined || kept.length < length) {
      kept = new Float64Array(Math.max(length, 8) * 2);
      this.decodedWords[op] = kept;
    }
    for (let k = 0; k < length; k++) kept[k] = answer.peek(k);
    this.decodedCounts[op] = length;
    const value = readValue(answer);
    this.decodedValues[op] = value;
    return value;
  }

  networkAmong(ends: Arg<"networkAmong", 0>): Out<"networkAmong"> {
    if (!this.among) throw new Error("the track engine has no network");
    return this.among.networkAmong(ends);
  }

  claimId(): number {
    return this.nextId++;
  }

  ownsDrag(id: number): boolean {
    return this.jobs.has(id);
  }

  clearanceCount(id: number): number {
    return this.outlines.lists.count(id);
  }

  clearanceOutlines(id: number): ReadonlyArray<SharedOutline> {
    return this.outlines.lists.of(id);
  }

  clearanceAdd(id: number, outlines: ReadonlyArray<Float64Array>): number {
    this.sync();
    this.sendOutlines(id, outlines.length, (words, index) => {
      const outline = outlines[index];
      if (outline) this.outlines.write(words, id, outline);
    });
    this.sentOutlines(id, outlines.length);
    return this.clearanceCount(id);
  }

  trackKitNew(kit: Arg<"trackKitNew", 0>): number {
    const id = this.nextId++;
    const slim = slimKit(kit);
    this.kits.set(id, slim);
    const words = this.mutate(TRACK_ENGINE.kitNew);
    words.push(id);
    writeValue(words, slim);
    this.sent();
    return id;
  }

  trackKitDrop(id: number): void {
    if (!this.kits.delete(id)) return;
    this.seamKits.delete(id);
    this.ramps = this.ramps.filter((ramp) => ramp.kit !== id);
    if (this.link.status.state === "failed") return;
    this.mutate(TRACK_ENGINE.kitDrop).push(id);
    this.sent();
  }

  clearanceNew(): number {
    const id = this.nextId++;
    this.mutate(TRACK_ENGINE.clearanceNew).push(id);
    this.sendEdit();
    this.outlines.lists.open(id);
    return id;
  }

  clearanceDrop(id: number): void {
    if (!this.outlines.lists.drop(id)) return;
    this.clearanceVersions.delete(id);
    if (this.link.status.state === "failed") return;
    this.mutate(TRACK_ENGINE.clearanceDrop).push(id);
    this.sendEdit();
  }

  clearanceTruncate(id: number, count: number): number {
    const removed = this.clearanceCount(id) - count;
    if (removed <= 0) return this.clearanceCount(id);
    this.outlines.lists.truncate(id, count);
    this.clearanceChanged(id);
    const words = this.mutate(TRACK_ENGINE.clearanceTruncate);
    words.push(id);
    words.push(count);
    this.sentClearanceTruncate(id, count, removed);
    return count;
  }

  trackClearanceAppend(id: number, outline: Float64Array): void {
    this.clearanceAdd(id, [outline]);
  }

  trackSeamKitNew(kit: number, frames: Arg<"trackSeamKitNew", 1>): number {
    this.seamKits.set(kit, frames);
    const words = this.mutate(TRACK_ENGINE.seamKitNew);
    words.push(kit);
    writeValue(words, frames);
    this.sent();
    return kit;
  }

  trackSeamsSet(seams: Arg<"trackSeamsSet", 0>): void {
    this.seams = seams;
    writeValue(this.mutate(TRACK_ENGINE.seamsSet), seams);
    this.sent();
  }

  trackSeamRuns(
    kit: number,
    start: Arg<"trackSeamRuns", 1>,
    offset: Arg<"trackSeamRuns", 2>,
    goal: Arg<"trackSeamRuns", 3>,
    run: ArrayLike<number>,
    length: number,
  ): number {
    if (this.seamMoves.length < length) this.seamMoves = new Int32Array(length * 2);
    const moves = this.seamMoves;
    for (let k = 0; k < length; k++) moves[k] = run[k] ?? 0;
    const words = this.begin(TRACK_ENGINE.seamRuns);
    words.push(kit);
    writeSeamPose(words, start);
    words.push(offset.xLdu);
    words.push(offset.zLdu);
    if (goal === null) words.push(0);
    else {
      words.push(1);
      writeSeamPose(words, goal);
    }
    writeInts(words, moves, length);
    return this.finish().next();
  }

  trackEndFit(
    model: Arg<"trackEndFit", 0>,
    local: Arg<"trackEndFit", 1>,
    localPlates: number,
    open: Arg<"trackEndFit", 3>,
    openPlates: number,
    out: Arg<"trackEndFit", 5>,
  ): boolean {
    const words = this.begin(TRACK_ENGINE.endFit);
    writeValue(words, model);
    writeValue(words, local);
    words.push(localPlates);
    writeValue(words, open);
    words.push(openPlates);
    const answer = this.finish();
    if (answer.next() !== 1) return false;
    const fit = this.decoded(TRACK_ENGINE.endFit, answer) as Arg<"trackEndFit", 5>;
    out.along = fit.along;
    out.aside = fit.aside;
    out.rise = fit.rise;
    out.turn = fit.turn;
    out.quarter = fit.quarter;
    out.skewed = fit.skewed;
    out.fitted = fit.fitted;
    out.fit.x = fit.fit.x;
    out.fit.z = fit.fit.z;
    out.fit.plates = fit.fit.plates;
    out.fit.rot = fit.fit.rot;
    return true;
  }

  trackBranchEnd(branched: boolean, aim: Arg<"trackBranchEnd", 1>, finished: boolean): boolean {
    const words = this.begin(TRACK_ENGINE.branchEnd, 0);
    words.push(branched ? 1 : 0);
    writeValue(words, aim);
    words.push(finished ? 1 : 0);
    return this.finish().next() === 1;
  }

  private strokeLinesVersion = 0;
  private strokeLinesGeneration = -1;
  private strokeLinesPlacements = -1;
  private strokeLinesEpoch = -1;
  private readonly strokeLinesUpdate = new LayoutWords();

  trackStrokeLines(asked: Arg<"trackStrokeLines", 0>): Out<"trackStrokeLines"> {
    const words = this.begin(TRACK_ENGINE.strokeLines, 0);
    const revisionAt = words.count - 1;
    writeValue(words, asked);
    const previous = this.strokeLinesUpdate;
    if (
      this.strokeLinesGeneration !== asked.generation ||
      this.strokeLinesPlacements !== asked.placements ||
      this.strokeLinesEpoch !== this.epoch
    ) {
      this.strokeLinesGeneration = asked.generation;
      this.strokeLinesPlacements = asked.placements;
      this.strokeLinesEpoch = this.epoch;
      this.strokeLinesVersion++;
      previous.reset();
    }
    if (asked.pieceCount !== 0 || asked.reachability.length !== 0) {
      const from = revisionAt + 1;
      const count = words.count - from;
      let same = previous.count === count;
      for (let k = 0; same && k < count; k++) {
        same = Object.is(previous.words[k], words.words[from + k]);
      }
      if (!same) {
        this.strokeLinesVersion++;
        previous.reset();
        previous.copy(words.words, from, count);
      }
    }
    words.words[revisionAt] = this.strokeLinesVersion;
    return this.decoded(TRACK_ENGINE.strokeLines, this.finish()) as Out<"trackStrokeLines">;
  }

  trackBranchSide(side: Arg<"trackBranchSide", 0>): Out<"trackBranchSide"> {
    writeValue(this.begin(TRACK_ENGINE.branchSide), side);
    return this.decoded(TRACK_ENGINE.branchSide, this.finish()) as Out<"trackBranchSide">;
  }

  trackStraightRun(runs: Arg<"trackStraightRun", 0>, placement: number): Out<"trackStraightRun"> {
    const words = this.begin(TRACK_ENGINE.straightRun);
    writeValue(words, runs);
    words.push(placement);
    return this.decoded(TRACK_ENGINE.straightRun, this.finish()) as Out<"trackStraightRun">;
  }

  trackBeside(beside: Arg<"trackBeside", 0>): Out<"trackBeside"> {
    writeValue(this.begin(TRACK_ENGINE.beside), beside);
    return this.decoded(TRACK_ENGINE.beside, this.finish()) as Out<"trackBeside">;
  }

  private readonly outerLoopWords = new LayoutWords();
  private readonly nextOuterLoopWords = new LayoutWords();

  trackOuterLoop(loop: Arg<"trackOuterLoop", 0>): Out<"trackOuterLoop"> {
    const next = this.nextOuterLoopWords.reset();
    writeValue(next, loop);
    const previous = this.outerLoopWords;
    let same = this.outerLoop !== null && previous.count === next.count;
    for (let k = 0; same && k < next.count; k++) {
      same = Object.is(previous.words[k], next.words[k]);
    }
    this.outerLoop = loop;
    if (!same) {
      const words = this.mutate(TRACK_ENGINE.outerLoop);
      words.copy(next.words, 0, next.count);
      this.sent();
      previous.reset().copy(next.words, 0, next.count);
    }
    this.begin(TRACK_ENGINE.outerLoop).copy(next.words, 0, next.count);
    return this.decoded(TRACK_ENGINE.outerLoop, this.finish()) as Out<"trackOuterLoop">;
  }

  trackOuterLoopAt(x: number, z: number): number {
    const words = this.begin(TRACK_ENGINE.outerLoopAt);
    words.push(x);
    words.push(z);
    return this.finish().next();
  }

  trackJoinTargets(
    ends: Arg<"trackJoinTargets", 0>,
    curve: Arg<"trackJoinTargets", 1>,
    from: Arg<"trackJoinTargets", 2>,
  ): Out<"trackJoinTargets"> {
    writeValue(this.begin(TRACK_ENGINE.joinTargets), [ends, curve, from]);
    return this.decoded(TRACK_ENGINE.joinTargets, this.finish()) as Out<"trackJoinTargets">;
  }

  everyTurn(x: number, z: number): Out<"everyTurn"> {
    const words = this.begin(TRACK_ENGINE.everyTurn, 0);
    words.push(x);
    words.push(z);
    return this.decoded(TRACK_ENGINE.everyTurn, this.finish()) as Out<"everyTurn">;
  }

  trackSwap(swap: Arg<"trackSwap", 0>): Out<"trackSwap"> {
    writeValue(this.begin(TRACK_ENGINE.swap), swap);
    return this.decoded(TRACK_ENGINE.swap, this.finish()) as Out<"trackSwap">;
  }

  trackRailMeetings(rails: Arg<"trackRailMeetings", 0>): Out<"trackRailMeetings"> {
    writeValue(this.begin(TRACK_ENGINE.railMeetings), rails);
    return this.decoded(TRACK_ENGINE.railMeetings, this.finish()) as Out<"trackRailMeetings">;
  }

  trackInsertionsPrepare(
    laid: Arg<"trackInsertionsPrepare", 0>,
    fitOf?: Arg<"trackInsertionsPrepare", 1>,
  ): void {
    let fits: Uint32Array | undefined;
    if (fitOf) {
      let count = 0;
      for (const placement of laid) count += placement.ends.length;
      const words = new Uint32Array(count * 2);
      let at = 0;
      laid.forEach((placement, p) => {
        for (let k = 0; k < placement.ends.length; k++) {
          fitOf(p, placement.connectors?.[k] ?? k, words.subarray(at, at + 2));
          at += 2;
        }
      });
      fits = words;
    }
    this.insertions = [laid, fits];
    writeValue(this.mutate(TRACK_ENGINE.insertionsPrepare), this.insertions);
    this.sent();
  }

  trackInsertions(
    held: Arg<"trackInsertions", 0>,
    liftable: number,
    through: number,
  ): Out<"trackInsertions"> {
    const blueprint = this.insertionBlueprint;
    blueprint.pieces = held.pieces;
    blueprint.ends = held.ends;
    blueprint.modelEnds = held.modelEnds;
    const words = this.begin(TRACK_ENGINE.insertions);
    writeValue(words, blueprint);
    words.push(liftable);
    words.push(through);
    return this.decoded(TRACK_ENGINE.insertions, this.finish()) as Out<"trackInsertions">;
  }

  trackStraightThrough(liftable: number, through: number): Out<"trackStraightThrough"> {
    const words = this.begin(TRACK_ENGINE.straightThrough);
    words.push(liftable);
    words.push(through);
    return this.decoded(TRACK_ENGINE.straightThrough, this.finish()) as Out<"trackStraightThrough">;
  }

  trackPlanOpen(
    outlines: Arg<"trackPlanOpen", 0>,
    outlineCount: number,
    pieceCount: number,
    regions: Arg<"trackPlanOpen", 3>,
    ask: number,
    extraWords = 0,
    extraFloats = 0,
  ): void {
    this.planOutlines = outlines;
    this.planOutlineCount = outlineCount;
    this.planPieceCount = pieceCount;
    this.planRegions = regions;
    this.planAsk = ask;
    const wordCount = pieceCount * PLAN_PIECE_WORDS + extraWords;
    const floatCount = pieceCount * PLAN_PIECE_FLOATS + extraFloats;
    this.trackPlanTailWord = pieceCount * PLAN_PIECE_WORDS;
    this.trackPlanTailFloat = pieceCount * PLAN_PIECE_FLOATS;
    if (ask === PLAN_ASK_TABLES || ask === PLAN_ASK_MARKS) this.planShapeLength = -1;
    if (this.trackPlanWords.length !== wordCount) this.trackPlanWords = new Uint32Array(wordCount);
    if (this.trackPlanFloats.length !== floatCount)
      this.trackPlanFloats = new Float64Array(floatCount);
    this.trackPlanPieceWord = 0;
    this.trackPlanPieceFloat = 0;
  }

  private readonly planShape = new LayoutWords();
  private planShapeOutlines: unknown = null;
  private planShapeRegions: unknown = null;
  private planShapeLength = -1;
  private planRegionAt = 0;
  private readonly planShapeCursor = new LayoutCursor();
  private readonly planShapeSeen: unknown[] = [];

  private samePlanShape(): boolean {
    const outlines = this.planOutlines;
    const regions = this.planRegions;
    const seen = this.planShapeSeen;
    if (
      this.planShapeOutlines !== outlines ||
      this.planShapeRegions !== regions ||
      this.planShapeLength !== outlines.length ||
      seen.length !== outlines.length + regions.length
    )
      return false;
    for (let k = 0; k < outlines.length; k++) if (seen[k] !== outlines[k]) return false;
    for (let k = 0; k < regions.length; k++)
      if (seen[outlines.length + k] !== regions[k]) return false;
    return true;
  }

  private writePlan(words: LayoutWords): void {
    const shape = this.planShape;
    if (!this.samePlanShape()) {
      shape.reset();
      writeValue(shape, this.planOutlines);
      writeValue(shape, this.planRegions);
      this.planShapeOutlines = this.planOutlines;
      this.planShapeRegions = this.planRegions;
      this.planShapeLength = this.planOutlines.length;
      const seen = this.planShapeSeen;
      seen.length = 0;
      for (let k = 0; k < this.planOutlines.length; k++) seen.push(this.planOutlines[k]);
      for (let k = 0; k < this.planRegions.length; k++) seen.push(this.planRegions[k]);
      this.planRegionAt = valueLength(this.planShapeCursor.over(shape.words, 0));
    }
    words.copy(shape.words, 0, this.planRegionAt);
    words.push(this.planOutlineCount);
    words.push(this.planPieceCount);
    words.copy(shape.words, this.planRegionAt, shape.count - this.planRegionAt);
    words.push(this.planAsk);
    writeInts(words, this.trackPlanWords, this.trackPlanWords.length);
    writeFloats(words, this.trackPlanFloats, this.trackPlanFloats.length);
  }

  private readPlan(answer: LayoutCursor): Int32Array {
    const count = answer.next();
    if (this.planFound.length < count) this.planFound = new Int32Array(count);
    const found = this.planFound;
    answer.copyInto(found, count);
    return found;
  }

  trackPlanRun(): Int32Array {
    this.writePlan(this.begin(TRACK_ENGINE.planRun));
    return this.readPlan(this.finish());
  }

  private readonly roomCache: { input: Float64Array; revisionAt: number; output: Int32Array }[] =
    [];

  trackRoomRun(turnable: boolean): Int32Array {
    const words = this.begin(TRACK_ENGINE.roomRun);
    const revisionAt = words.count - 1;
    this.writePlan(words);
    words.push(turnable ? 1 : 0);
    const input = words.words;
    const cache = this.link.status.state === "loaded" ? this.roomCache : [];
    for (const cached of cache) {
      if (cached.input.length !== words.count || cached.revisionAt !== revisionAt) continue;
      let same = true;
      for (let k = words.count - 1; k >= 0; k--) {
        if (k !== revisionAt && !Object.is(cached.input[k], input[k])) {
          same = false;
          break;
        }
      }
      if (same) {
        if (this.planFound.length < cached.output.length)
          this.planFound = new Int32Array(cached.output.length);
        this.planFound.set(cached.output);
        return this.planFound;
      }
    }
    const answer = this.finish();
    const count = answer.peek(0);
    const found = this.readPlan(answer);
    if (this.roomCache.length >= 4) this.roomCache.shift();
    this.roomCache.push({
      input: words.words.slice(0, words.count),
      revisionAt,
      output: found.slice(0, count),
    });
    return found;
  }

  trackPlanRoom(pieces: number, sizes: Float64Array): void {
    const words = this.planFound;
    const bits = this.roomBits;
    for (let k = 0; k < PLAN_ROOM_FLOATS; k++) {
      const at = pieces + 2 + k * 2;
      bits[0] = (words[at] ?? 0) >>> 0;
      bits[1] = (words[at + 1] ?? 0) >>> 0;
      sizes[k] = this.roomValue[0] ?? Number.NaN;
    }
  }

  private readDrag(answer: LayoutCursor): number {
    const status = answer.next();
    const count = answer.next();
    if (this.dragOutput.length < count) this.dragOutput = new Int32Array(count);
    answer.copyInto(this.dragOutput, count);
    return status;
  }

  private writeRamp(words: LayoutWords, ramp: RampCall): void {
    words.push(ramp.op);
    words.push(ramp.kit);
    words.push(ramp.clearance);
    words.push(ramp.tops);
    words.push(ramp.startHeading);
    words.push(ramp.finalHeading);
    words.push(ramp.startOwner);
    words.push(ramp.goalOwner);
    writeInts(words, ramp.words, ramp.wordCount);
    writeFloats(words, ramp.floats, ramp.floatCount);
  }

  private sendRamp(ramp: RampCall): void {
    const words = this.link.editWords();
    words.push(TRACK_ENGINE.dragCall);
    this.writeRamp(words, ramp);
    this.forgetClearanceVersions();
    this.sendEdit();
    this.newScene();
  }

  trackDrag(
    op: number,
    kit: number,
    clearance: number,
    studlessTops: number,
    startHeading: number,
    finalHeading: number,
    startOwner: number,
    goalOwner: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    this.askedBelow = this.nextId;
    const kept =
      op === TRACK_DRAG_RAMP_KIT || op === TRACK_DRAG_RAMP_BAND || op === TRACK_DRAG_RAMP_DRAG;
    const call: RampCall = kept
      ? {
          op,
          kit,
          clearance,
          tops: studlessTops,
          startHeading,
          finalHeading,
          startOwner,
          goalOwner,
          words: words.slice(0, wordCount),
          floats: floats.slice(0, floatCount),
          wordCount,
          floatCount,
        }
      : this.scratchRamp;
    if (!kept) {
      const scratch = this.scratchRamp;
      scratch.op = op;
      scratch.kit = kit;
      scratch.clearance = clearance;
      scratch.tops = studlessTops;
      scratch.startHeading = startHeading;
      scratch.finalHeading = finalHeading;
      scratch.startOwner = startOwner;
      scratch.goalOwner = goalOwner;
      scratch.words = words;
      scratch.floats = floats;
      scratch.wordCount = wordCount;
      scratch.floatCount = floatCount;
    }
    this.sync();
    if (keepsDragJob(op)) {
      if (this.passRound !== this.link.answerRounds) {
        this.passRound = this.link.answerRounds;
        this.pass++;
      }
      const parked = this.reuseParked(call);
      if (parked !== 0) return parked;
      if (this.parkedJobs.length >= PARKED_DRAGS) this.releaseParked();
      const id = this.nextId++;
      const job: ClientDrag = {
        step: 0,
        answers: 0,
        sentAnswers: 0,
        parked: false,
        pass: this.pass,
        scene: this.scene,
        call: copyRamp(call),
      };
      this.jobs.set(id, job);
      const edit = this.link.editWords();
      edit.push(TRACK_ENGINE.dragBegin);
      edit.push(id);
      this.writeRamp(edit, call);
      this.sendEdit();
      return id;
    }
    if (op === TRACK_DRAG_RAMP_KIT || op === TRACK_DRAG_RAMP_BAND || op === TRACK_DRAG_RAMP_DRAG) {
      if (op === TRACK_DRAG_RAMP_KIT) this.ramps = [];
      this.ramps.push(call);
      this.sendRamp(call);
      return 0;
    }
    this.writeRamp(this.begin(TRACK_ENGINE.dragCall), call);
    return this.readDrag(this.finish());
  }

  trackDragStep(id: number): number {
    const job = this.jobs.get(id);
    if (!job) throw new RangeError(`track drag job ${id} isn't running`);
    const index = job.step + 1;
    const words = this.begin(TRACK_ENGINE.dragStep, this.link.restarts);
    words.push(id);
    words.push(index);
    const status = this.readDrag(this.finish());
    job.step = index;
    return status;
  }

  closureAnswer(
    id: number,
    supported: boolean,
    skips?: { readonly ids: Int32Array; readonly length: number },
  ): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.answers++;
    if (job.answers <= job.sentAnswers) return;
    job.sentAnswers = job.answers;
    const words = this.mutate(TRACK_ENGINE.dragAnswer);
    words.push(id);
    words.push(job.answers);
    words.push(supported ? 1 : 0);
    if (skips) writeInts(words, skips.ids, skips.length);
    else writeInts(words, this.noSkips, 0);
    this.sent();
  }

  closureDrop(id: number): void {
    const job = this.jobs.get(id);
    if (!job || job.parked) return;
    job.parked = true;
    this.parkedJobs.push(id);
  }

  private readonly parkedJobs: number[] = [];
  private pass = 0;
  private passRound = 0;

  private reuseParked(call: RampCall): number {
    const parked = this.parkedJobs;
    for (let k = 0; k < parked.length; k++) {
      const id = parked[k] ?? 0;
      const job = this.jobs.get(id);
      if (!job || !job.parked || job.scene !== this.scene || !sameRamp(job.call, call)) continue;
      job.parked = false;
      job.pass = this.pass;
      job.step = 0;
      job.answers = 0;
      parked[k] = parked[parked.length - 1] ?? 0;
      parked.pop();
      return id;
    }
    return 0;
  }

  private releaseParked(): void {
    const parked = this.parkedJobs;
    let kept = 0;
    for (let k = 0; k < parked.length; k++) {
      const id = parked[k] ?? 0;
      const job = this.jobs.get(id);
      if (!job) continue;
      if (this.link.deferred && job.pass >= this.pass - 1) {
        parked[kept++] = id;
        continue;
      }
      this.jobs.delete(id);
      this.mutate(TRACK_ENGINE.dragDrop).push(id);
      this.sent();
    }
    parked.length = kept;
  }

  private blockerBatching = false;
  private blockerMissing = false;
  private readonly blockerInput = new LayoutWords();
  private blockerStarts = new Int32Array(FEWEST_BLOCKERS);
  private blockerHashes = new Int32Array(FEWEST_BLOCKERS);
  private blockerNext = new Int32Array(FEWEST_BLOCKERS);
  private blockerHeads = new Int32Array(FEWEST_BLOCKERS).fill(NO_BLOCKER_LISTED);
  private blockerCount = 0;
  private blockerAnswers = new Int32Array(64);
  private blockerAnswered = 0;
  private blockerCursor = 0;
  private readonly blockerContext = new LayoutWords();
  private readonly blockerContextNow = new LayoutWords();
  private readonly blockerHashValue = new Float64Array(1);
  private readonly blockerHashBits = new Uint32Array(this.blockerHashValue.buffer);

  withBatchedBlockers<T>(run: () => T): T {
    if (this.blockerBatching) return run();
    this.sync();
    this.blockerBatching = true;
    const scene = this.scene;
    const generation = this.link.generation;
    const generationB = this.link.generationB;
    this.keepBlockersFor(scene, generation, generationB);
    try {
      for (;;) {
        this.blockerMissing = false;
        this.blockerCursor = 0;
        let result: T | undefined;
        let pending = false;
        try {
          result = run();
        } catch (error) {
          if (!isLayoutPending(error)) throw error;
          pending = true;
        }
        if (
          scene !== this.scene ||
          generation !== this.link.generation ||
          generationB !== this.link.generationB
        ) {
          this.blockerBatching = false;
          return run();
        }
        if (!this.blockerMissing) {
          if (pending) throw LAYOUT_PENDING;
          return result as T;
        }
        this.fetchBlockers();
      }
    } finally {
      this.blockerBatching = false;
    }
  }

  private keepBlockersFor(revision: number, generation: number, generationB: number): void {
    const now = this.link.requestInto(this.blockerContextNow);
    now.push(revision);
    now.push(generation);
    now.push(generationB);
    const kept = this.blockerContext;
    const reusable =
      this.link.status.state === "loaded" &&
      this.blockerAnswered === this.blockerCount &&
      this.blockerCount <= MOST_KEPT_BLOCKERS &&
      kept.count === now.count;
    if (reusable) {
      let k = 0;
      while (k < now.count && Object.is(kept.words[k], now.words[k])) k++;
      if (k === now.count) return;
    }
    kept.reset().copy(now.words, 0, now.count);
    this.blockerInput.reset();
    this.blockerCount = 0;
    this.blockerHeads.fill(NO_BLOCKER_LISTED);
    this.blockerAnswered = 0;
  }

  private fetchBlockers(): void {
    const out = this.begin(TRACK_ENGINE.dragBlockers);
    const known = this.blockerAnswered;
    const count = this.blockerCount;
    const from = this.blockerStarts[known] ?? 0;
    out.push(count - known);
    out.copy(this.blockerInput.words, from, this.blockerInput.count - from);
    const answer = this.finish();
    const answered = answer.next();
    if (answered !== count - known) {
      throw new RangeError(
        `the layout worker answered ${answered} of ${count - known} track queries`,
      );
    }
    if (this.blockerAnswers.length < count) {
      const answers = new Int32Array(count * 2);
      answers.set(this.blockerAnswers);
      this.blockerAnswers = answers;
    }
    for (let k = known; k < count; k++) this.blockerAnswers[k] = answer.next();
    this.blockerAnswered = count;
  }

  private sameBlocker(index: number, start: number, end: number): boolean {
    const starts = this.blockerStarts;
    const from = starts[index] ?? 0;
    const to = index + 1 < this.blockerCount ? (starts[index + 1] ?? 0) : start;
    if (to - from !== end - start) return false;
    const data = this.blockerInput.words;
    for (let k = 0; k < end - start; k++) {
      if (!Object.is(data[from + k], data[start + k])) return false;
    }
    return true;
  }

  private listedBlocker(hash: number, start: number, end: number): number {
    let index = this.blockerHeads[hash & (this.blockerHeads.length - 1)] ?? NO_BLOCKER_LISTED;
    while (index !== NO_BLOCKER_LISTED) {
      if (this.blockerHashes[index] === hash && this.sameBlocker(index, start, end)) return index;
      index = this.blockerNext[index] ?? NO_BLOCKER_LISTED;
    }
    return NO_BLOCKER_LISTED;
  }

  private listBlocker(hash: number, start: number): number {
    if (this.blockerCount === this.blockerStarts.length) this.growBlockers();
    const index = this.blockerCount++;
    this.blockerStarts[index] = start;
    this.blockerHashes[index] = hash;
    this.chainBlocker(index, hash);
    return index;
  }

  private chainBlocker(index: number, hash: number): void {
    const slot = hash & (this.blockerHeads.length - 1);
    this.blockerNext[index] = this.blockerHeads[slot] ?? NO_BLOCKER_LISTED;
    this.blockerHeads[slot] = index;
  }

  private growBlockers(): void {
    const room = this.blockerStarts.length * 2;
    const starts = new Int32Array(room);
    const hashes = new Int32Array(room);
    starts.set(this.blockerStarts);
    hashes.set(this.blockerHashes);
    this.blockerStarts = starts;
    this.blockerHashes = hashes;
    this.blockerNext = new Int32Array(room);
    this.blockerHeads = new Int32Array(room).fill(NO_BLOCKER_LISTED);
    for (let index = 0; index < this.blockerCount; index++) {
      this.chainBlocker(index, hashes[index] ?? 0);
    }
  }

  private batchedBlocker(
    clearance: number,
    joinedIn: number,
    heading: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    this.sync();
    const input = this.blockerInput;
    const start = input.count;
    input.push(clearance);
    input.push(joinedIn);
    input.push(heading);
    writeInts(input, words, wordCount);
    writeFloats(input, floats, floatCount);
    const end = input.count;
    const cursor = this.blockerCursor;
    let found = NO_BLOCKER_LISTED;
    if (cursor < this.blockerCount && this.sameBlocker(cursor, start, end)) {
      found = cursor;
    } else {
      let hash = 2166136261;
      const data = input.words;
      for (let k = start; k < end; k++) {
        this.blockerHashValue[0] = data[k] ?? 0;
        hash = Math.imul(hash ^ (this.blockerHashBits[0] ?? 0), 16777619);
        hash = Math.imul(hash ^ (this.blockerHashBits[1] ?? 0), 16777619);
      }
      hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
      found = this.listedBlocker(hash, start, end);
      if (found === NO_BLOCKER_LISTED) found = this.listBlocker(hash, start);
    }
    if (this.blockerStarts[found] !== start) input.count = start;
    this.blockerCursor = found + 1;
    if (found < this.blockerAnswered) return this.blockerAnswers[found] ?? -1;
    this.blockerMissing = true;
    return -1;
  }

  trackDragBlocker(
    clearance: number,
    joinedIn: number,
    heading: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    if (this.blockerBatching) {
      this.askedBelow = this.nextId;
      return this.batchedBlocker(
        clearance,
        joinedIn,
        heading,
        words,
        wordCount,
        floats,
        floatCount,
      );
    }
    const out = this.begin(TRACK_ENGINE.dragBlocker);
    out.push(clearance);
    out.push(joinedIn);
    out.push(heading);
    writeInts(out, words, wordCount);
    writeFloats(out, floats, floatCount);
    return this.readDrag(this.finish());
  }

  trackDragQuery(
    op: number,
    clearance: number,
    studlessTops: number,
    floatA: number,
    floatB: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    const independent = op === TRACK_DRAG_PROJECT || op === TRACK_DRAG_SHORT_CROSSING_APPROACH;
    const out = independent
      ? this.begin(TRACK_ENGINE.dragQuery, 0)
      : this.begin(TRACK_ENGINE.dragQuery);
    out.push(op);
    out.push(clearance);
    out.push(studlessTops);
    out.push(floatA);
    out.push(floatB);
    writeFloats(out, floats, floatCount);
    return this.readDrag(this.finish());
  }

  trackDragInts(): Int32Array {
    return this.dragOutput;
  }

  trackDragStart(): number {
    return 0;
  }

  trackDescent(descent: Arg<"trackDescent", 0>): Out<"trackDescent"> {
    writeValue(this.begin(TRACK_ENGINE.descent), descent);
    return this.decoded(TRACK_ENGINE.descent, this.finish()) as Out<"trackDescent">;
  }
}
