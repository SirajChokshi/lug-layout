import {
  COVER_LOAD_SEAMS,
  COVER_SEAM_MOVES,
  COVER_SEAMS,
  UNKNOWN_COVER_SET,
  type KernelPlanOutline,
  type KernelPlanRegion,
  type LayoutKernel,
} from "./layout-kernel.ts";

const LOAD = 0;
const PIECES = 1;
const OVERHANGS = 2;
const FITS_EXACTLY = 3;
const HELD = 4;
const HELD_FOOTING = 5;
const REPORT = 6;
const REPORT_UNGROWN = 7;
const EACH = 8;
const BOXES = 9;
const BOX_FLOATS = 6;
const RECT_FLOATS = 4;
const ROOM_FLOATS = 8;

export const HELD_UNSETTLED = 1;
export const HELD_OFF = 2;
export const HELD_OVER = 3;

export interface CoverAnswer {
  status: number;
  pending?: boolean;
}

export interface RequiredTrackPlan {
  readonly trackPlanWords: Uint32Array;
  readonly trackPlanFloats: Float64Array;
  readonly trackPlanPieceWord: number;
  readonly trackPlanPieceFloat: number;
  readonly trackPlanTailWord: number;
  readonly trackPlanTailFloat: number;
  trackPlanOpen(
    outlines: ReadonlyArray<KernelPlanOutline | undefined>,
    outlineCount: number,
    pieceCount: number,
    regions: ReadonlyArray<KernelPlanRegion>,
    ask: number,
    extraWords?: number,
    extraFloats?: number,
  ): void;
  trackPlanRun(): Int32Array;
}

export interface CoverageRemote {
  readonly trackEngine?: RequiredTrackPlan;
  readonly installed: boolean;
  cover(
    set: number,
    edges: Float64Array,
    op: number,
    count: number,
    by: number,
    subjects: Float64Array,
    length: number,
    out: Float64Array,
    answer: CoverAnswer,
  ): Float64Array;
  trackPlan(
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): Int32Array;
  readonly unsettled: boolean;
  readonly unanswered: number;
  readonly answersIn: number;
  stillWaits(): void;
  readonly revision: number;
  aside: boolean;
  settle(): void;
  onSettled(listener: () => void): void;
}

export interface CoverageKernel {
  readonly kernel: LayoutKernel | null;
  readonly remote?: CoverageRemote;
}

export function coverageRemoteOf(holder: CoverageKernel): CoverageRemote | null {
  return holder.remote ?? null;
}

export const NO_COVERAGE_KERNEL: CoverageKernel = { kernel: null };

export interface CoverSet {
  readonly surfaceEdges: Float64Array;
}

interface AttachedCover {
  readonly holder: CoverageKernel;
  bound: BoundCover | undefined;
  remoteBound: RemoteBound | undefined;
}

interface RemoteBound {
  readonly remote: CoverageRemote;
  readonly staging: RemoteStaging;
  readonly id: number;
}

interface RemoteStaging {
  floats: Float64Array<ArrayBuffer>;
  bytes: Uint8Array;
  readonly ids: WeakMap<Float64Array, number>;
  readonly known: Array<{ readonly edges: Float64Array; readonly id: number }>;
  next: number;
  readonly answer: CoverAnswer;
}

const remoteStagings = new WeakMap<CoverageRemote, RemoteStaging>();

function remoteStagingOf(remote: CoverageRemote): RemoteStaging {
  const known = remoteStagings.get(remote);
  if (known !== undefined) return known;
  const floats = new Float64Array(64);
  const made: RemoteStaging = {
    floats,
    bytes: new Uint8Array(floats.buffer),
    ids: new WeakMap(),
    known: [],
    next: 1,
    answer: { status: 0 },
  };
  remoteStagings.set(remote, made);
  return made;
}

function remoteOf(set: CoverSet): RemoteBound | null {
  const held = attached.get(set);
  const remote = held?.holder.remote;
  if (held === undefined || remote === undefined || held.holder.kernel !== null) return null;
  if (held.remoteBound !== undefined) return held.remoteBound;
  const staging = remoteStagingOf(remote);
  let id = staging.ids.get(set.surfaceEdges);
  if (id === undefined) {
    const edges = set.surfaceEdges;
    for (const known of staging.known) {
      if (known.edges.length !== edges.length) continue;
      let same = true;
      for (let i = 0; i < edges.length; i++) {
        if (!Object.is(known.edges[i], edges[i])) {
          same = false;
          break;
        }
      }
      if (same) {
        id = known.id;
        break;
      }
    }
    if (id === undefined) {
      id = staging.next++;
      staging.known.push({ edges: edges.slice(), id });
    }
    staging.ids.set(edges, id);
  }
  held.remoteBound = { remote, staging, id };
  return held.remoteBound;
}

function reserveRemote(staging: RemoteStaging, length: number): void {
  if (staging.floats.length >= length) return;
  const floats = new Float64Array(Math.max(length, staging.floats.length * 2));
  floats.set(staging.floats);
  staging.floats = floats;
  staging.bytes = new Uint8Array(floats.buffer);
}

function remoteCall(
  bound: RemoteBound,
  set: CoverSet,
  op: number,
  count: number,
  by: number,
  length = count * (op === BOXES ? BOX_FLOATS : RECT_FLOATS),
): number {
  const { remote, staging, id } = bound;
  if (!remote.installed) throw new CoverageEngineMissing();
  reserveRemote(staging, Math.max(length, ROOM_FLOATS));
  const out = remote.cover(
    id,
    set.surfaceEdges,
    op,
    count,
    by,
    staging.floats,
    length,
    staging.floats,
    staging.answer,
  );
  if (out !== staging.floats) {
    reserveRemote(staging, out.length);
    staging.floats.set(out);
  }
  return staging.answer.status;
}

const attached = new WeakMap<CoverSet, AttachedCover>();

export function attachCoverage<Set extends CoverSet>(set: Set, holder: CoverageKernel): Set {
  attached.set(set, { holder, bound: undefined, remoteBound: undefined });
  return set;
}

export function coverSet(surfaceEdges: Float64Array, holder: CoverageKernel): CoverSet {
  return attachCoverage({ surfaceEdges }, holder);
}

export function coverageKernelOf(set: CoverSet): CoverageKernel {
  return attached.get(set)?.holder ?? NO_COVERAGE_KERNEL;
}

interface BoundCover {
  readonly kernel: LayoutKernel;
  readonly state: CoverKernelState;
  readonly id: number;
}

interface CoverKernelState {
  readonly ids: WeakMap<Float64Array, number>;
  readonly loaded: Set<number>;
  next: number;
  saved: Float64Array<ArrayBuffer>;
}

const states = new WeakMap<LayoutKernel, CoverKernelState>();
const LOADED_LIMIT = 8;

export class CoverageEngineMissing extends Error {
  constructor() {
    super("the layout engine isn't installed, so nothing can be checked against the tables");
    this.name = "CoverageEngineMissing";
  }
}

function kernelOf(set: CoverSet): LayoutKernel {
  const kernel = coverageKernelOf(set).kernel;
  if (kernel === null) throw new CoverageEngineMissing();
  return kernel;
}

function stateOf(kernel: LayoutKernel): CoverKernelState {
  const known = states.get(kernel);
  if (known !== undefined) return known;
  const made = {
    ids: new WeakMap<Float64Array, number>(),
    loaded: new Set<number>(),
    next: 1,
    saved: new Float64Array(64),
  };
  states.set(kernel, made);
  return made;
}

function setOf(state: CoverKernelState, set: CoverSet): number {
  const known = state.ids.get(set.surfaceEdges);
  if (known !== undefined) return known;
  const id = state.next++;
  state.ids.set(set.surfaceEdges, id);
  return id;
}

function boundOf(set: CoverSet): BoundCover {
  const held = attached.get(set);
  if (held === undefined) throw new CoverageEngineMissing();
  const bound = held.bound;
  if (bound !== undefined && bound.kernel === held.holder.kernel) return bound;
  const kernel = kernelOf(set);
  const state = stateOf(kernel);
  const made = { kernel, state, id: setOf(state, set) };
  held.bound = made;
  return made;
}

function load(
  kernel: LayoutKernel,
  state: CoverKernelState,
  set: CoverSet,
  id: number,
  op = LOAD,
): void {
  const edges = set.surfaceEdges;
  const at = kernel.coverStage(edges.length);
  const floats = kernel.coverFloats();
  for (let i = 0; i < edges.length; i++) floats[at + i] = edges[i] ?? Number.NaN;
  kernel.cover(op, id, edges.length / RECT_FLOATS, 0, true);
  if (state.loaded.size >= LOADED_LIMIT) state.loaded.clear();
  state.loaded.add(id);
}

function stage(kernel: LayoutKernel, count: number): number {
  return kernel.coverStage(Math.max(count * RECT_FLOATS, ROOM_FLOATS));
}

export function stageSubjects(set: CoverSet, count: number): number {
  const remote = remoteOf(set);
  if (remote !== null) {
    if (!remote.remote.installed) throw new CoverageEngineMissing();
    reserveRemote(remote.staging, Math.max(count * RECT_FLOATS, ROOM_FLOATS));
    return 0;
  }
  const { kernel, state, id } = boundOf(set);
  if (!state.loaded.has(id)) load(kernel, state, set, id);
  return stage(kernel, count);
}

export function coverFloats(set: CoverSet): Float64Array {
  const remote = remoteOf(set);
  return remote !== null ? remote.staging.floats : boundOf(set).kernel.coverFloats();
}

export function coverBytes(set: CoverSet): Uint8Array {
  const remote = remoteOf(set);
  return remote !== null ? remote.staging.bytes : boundOf(set).kernel.coverBytes();
}

export function stagedByteAt(set: CoverSet): number {
  return remoteOf(set) !== null
    ? 0
    : boundOf(set).kernel.coverAt() * Float64Array.BYTES_PER_ELEMENT;
}

export function stagedAt(set: CoverSet): number {
  return remoteOf(set) !== null ? 0 : boundOf(set).kernel.coverAt();
}

function call(set: CoverSet, op: number, count: number, by: number, regrow: boolean): number {
  const remote = remoteOf(set);
  if (remote !== null) return remoteCall(remote, set, op, count, by);
  const { kernel, state, id } = boundOf(set);
  const status = kernel.cover(op, id, count, by, regrow);
  if (status !== UNKNOWN_COVER_SET) return status;
  const length = count * (op === BOXES ? BOX_FLOATS : RECT_FLOATS);
  if (state.saved.length < length) state.saved = new Float64Array(length * 2);
  const saved = state.saved;
  const before = kernel.coverFloats();
  const was = kernel.coverAt();
  for (let i = 0; i < length; i++) saved[i] = before[was + i] ?? Number.NaN;
  state.loaded.clear();
  load(kernel, state, set, id);
  const at = kernel.coverStage(Math.max(length, ROOM_FLOATS));
  const after = kernel.coverFloats();
  for (let i = 0; i < length; i++) after[at + i] = saved[i] ?? Number.NaN;
  const retried = kernel.cover(op, id, count, by, regrow);
  if (retried === UNKNOWN_COVER_SET) {
    throw new Error("the layout engine lost the tables it was asked to cover with");
  }
  return retried;
}

export function coverPieces(set: CoverSet, by: number): number {
  const pieces = call(set, PIECES, 1, by, false);
  if (pieces > 0 && remoteOf(set) === null) boundOf(set).kernel.coverStage(0);
  return pieces;
}

export function coverOverhangs(set: CoverSet, count: number, by: number): boolean {
  const remote = remoteOf(set);
  if (remote !== null) return remoteCall(remote, set, OVERHANGS, count, by) === 1;
  return call(set, OVERHANGS, count, by, false) === 1;
}

export function coverFitsExactly(set: CoverSet, by: number): boolean | undefined {
  const remote = remoteOf(set);
  if (remote !== null) {
    const status = remoteCall(remote, set, FITS_EXACTLY, 1, by);
    return remote.staging.answer.pending === true ? undefined : status === 1;
  }
  return call(set, FITS_EXACTLY, 1, by, false) === 1;
}

export function coverHeld(set: CoverSet, count: number, by: number, footing: boolean): number {
  return call(set, footing ? HELD_FOOTING : HELD, count, by, false);
}

export function coverBoxes(set: CoverSet, boxes: Float64Array, count: number, by: number): void {
  const remote = remoteOf(set);
  if (remote !== null) {
    const length = count * BOX_FLOATS;
    reserveRemote(remote.staging, Math.max(length, ROOM_FLOATS));
    const floats = remote.staging.floats;
    if (length === boxes.length) floats.set(boxes, 0);
    else for (let i = 0; i < length; i++) floats[i] = boxes[i] ?? Number.NaN;
    remoteCall(remote, set, BOXES, count, by);
    return;
  }
  const { kernel, state, id } = boundOf(set);
  if (!state.loaded.has(id)) load(kernel, state, set, id);
  const length = count * BOX_FLOATS;
  const at = kernel.coverStage(Math.max(length, ROOM_FLOATS));
  const floats = kernel.coverFloats();
  if (length === boxes.length) floats.set(boxes, at);
  else for (let i = 0; i < length; i++) floats[at + i] = boxes[i] ?? Number.NaN;
  call(set, BOXES, count, by, false);
}

export function coverEach(set: CoverSet, count: number, by: number): void {
  call(set, EACH, count, by, false);
}

export function coverReport(
  set: CoverSet,
  count: number,
  by: number,
  growAllowed: boolean,
): boolean {
  return call(set, growAllowed ? REPORT : REPORT_UNGROWN, count, by, false) === 1;
}

function askSeams(
  seams: CoverSet,
  op: number,
  head: ArrayLike<number>,
  rects: Float64Array,
  count: number,
  slackLdu: number,
): number {
  const length = head.length + count * RECT_FLOATS;
  const remote = remoteOf(seams);
  if (remote !== null) {
    reserveRemote(remote.staging, Math.max(length, ROOM_FLOATS));
    stageSeams(remote.staging.floats, 0, head, rects, length);
    return remoteCall(remote, seams, op, count, slackLdu, length);
  }
  const { kernel, state, id } = boundOf(seams);
  if (!state.loaded.has(id)) load(kernel, state, seams, id, COVER_LOAD_SEAMS);
  let at = kernel.coverStage(Math.max(length, ROOM_FLOATS));
  stageSeams(kernel.coverFloats(), at, head, rects, length);
  let status = kernel.cover(op, id, count, slackLdu, false);
  if (status === UNKNOWN_COVER_SET) {
    load(kernel, state, seams, id, COVER_LOAD_SEAMS);
    at = kernel.coverStage(Math.max(length, ROOM_FLOATS));
    stageSeams(kernel.coverFloats(), at, head, rects, length);
    status = kernel.cover(op, id, count, slackLdu, false);
  }
  return status;
}

function stageSeams(
  floats: Float64Array,
  at: number,
  head: ArrayLike<number>,
  rects: Float64Array,
  length: number,
): void {
  for (let i = 0; i < head.length; i++) floats[at + i] = head[i] ?? Number.NaN;
  for (let i = head.length; i < length; i++) floats[at + i] = rects[i - head.length] ?? Number.NaN;
}

const NO_HEAD: ArrayLike<number> = [];

export function coverSeams(
  seams: CoverSet,
  rects: Float64Array,
  count: number,
  slackLdu: number,
): number {
  return askSeams(seams, COVER_SEAMS, NO_HEAD, rects, count, slackLdu);
}

export function coverSeamMoves(
  seams: CoverSet,
  axis: number,
  steps: ReadonlyArray<number>,
  rects: Float64Array,
  count: number,
  slackLdu: number,
): void {
  askSeams(seams, COVER_SEAM_MOVES, [axis, steps.length, ...steps], rects, count, slackLdu);
}

interface EditWrites {
  readonly writeCount: number;
  readonly box: Float64Array;
  readonly labelA: Float64Array;
  readonly labelB: Float64Array;
  readonly shape: ReadonlyArray<{ readonly footing: Float64Array } | null>;
  readonly outline: ReadonlyArray<{
    readonly minX: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxZ: number;
  } | null>;
  readonly carried: ReadonlyArray<unknown>;
}

interface EditFits {
  deltaFits: Uint8Array;
}

export function prefetchDeltaFits(
  coverage: CoverSet & { readonly surfacesFinite: boolean; readonly reachLdu: number },
  room: {
    readonly minX: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxZ: number;
  },
  delta: EditWrites,
  scratch: EditFits,
  base: number,
): boolean {
  const count = delta.writeCount;
  if (!coverage.surfacesFinite || coverage.surfaceEdges.length === 0) return false;
  let inside = 0;
  for (let e = 0; e < count && inside < 2; e++) {
    const at = e * BOX_FLOATS;
    const box = delta.box;
    if (
      room.minX < (box[at + 3] ?? Number.NaN) &&
      (box[at] ?? Number.NaN) < room.maxX &&
      room.minZ < (box[at + 5] ?? Number.NaN) &&
      (box[at + 2] ?? Number.NaN) < room.maxZ
    ) {
      inside++;
    }
  }
  if (inside < 2) return false;
  if (scratch.deltaFits.length < base + count) {
    const grown = new Uint8Array((base + count) * 2);
    grown.set(scratch.deltaFits);
    scratch.deltaFits = grown;
  }
  const fits = scratch.deltaFits;
  coverBoxes(coverage, delta.box, count, coverage.reachLdu);
  let answers = coverBytes(coverage);
  let from = stagedByteAt(coverage);
  let footings = 0;
  for (let e = 0; e < count; e++) {
    const shape = delta.shape[e] ?? null;
    const outline = delta.outline[e] ?? null;
    const carried = delta.carried[e] ?? null;
    if (outline === null && shape !== null && shape.footing.length > 0)
      footings += shape.footing.length / RECT_FLOATS;
    fits[base + e] =
      outline !== null || carried !== null || (shape !== null && shape.footing.length > 0)
        ? 0
        : answers[from + e] === 1
          ? 2
          : 1;
  }
  if (footings > 0) {
    let into = stageSubjects(coverage, footings);
    const floats = coverFloats(coverage);
    for (let e = 0; e < count; e++) {
      const shape = delta.shape[e] ?? null;
      if (
        shape === null ||
        (delta.outline[e] ?? null) !== null ||
        (delta.carried[e] ?? null) !== null
      ) {
        continue;
      }
      const footing = shape.footing;
      const ax = delta.labelA[e] ?? Number.NaN;
      const az = delta.labelB[e] ?? Number.NaN;
      for (let i = 0; i < footing.length; i += RECT_FLOATS) {
        floats[into++] = (footing[i] ?? Number.NaN) + ax;
        floats[into++] = (footing[i + 1] ?? Number.NaN) + az;
        floats[into++] = (footing[i + 2] ?? Number.NaN) + ax;
        floats[into++] = (footing[i + 3] ?? Number.NaN) + az;
      }
    }
    coverEach(coverage, footings, coverage.reachLdu);
    answers = coverBytes(coverage);
    from = stagedByteAt(coverage);
    for (let e = 0; e < count; e++) {
      const shape = delta.shape[e] ?? null;
      if (
        shape === null ||
        (delta.outline[e] ?? null) !== null ||
        (delta.carried[e] ?? null) !== null
      ) {
        continue;
      }
      const span = shape.footing.length / RECT_FLOATS;
      if (span === 0) continue;
      fits[base + e] = 1;
      for (let i = 0; i < span; i++) if (answers[from + i] === 1) fits[base + e] = 2;
      from += span;
    }
  }
  return true;
}
