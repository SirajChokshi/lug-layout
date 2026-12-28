import { isLatticePose, isPlacementPose, type Pose16 } from "@brr/math";
import type { NoteChange } from "./notes/note-state.ts";
import type { TrackFrame } from "./track/end-gaps.ts";
import type {
  EventRecordV2,
  LeftOutPieceV2,
  PlacementRecordV2,
  SignalRecordV1,
  StationRecordV1,
  StationRouteV1,
  TrackRecordV2,
} from "@brr/schema/world";
import {
  GroupTable,
  type GroupAction,
  type GroupChange,
  type GroupRetag,
  type GroupTableChange,
} from "./groups/group-table.ts";
import { LayerTable, type LayerAction, type LayerChange } from "./layers/layer-table.ts";
import type { PlanState } from "./plan/plan-region.ts";
import {
  ConsistLayout,
  consistPoseProblem,
  type ConsistHandle,
  onlyRenamed,
  type ConsistPose,
} from "./rail/consist-layout.ts";
import { INT8_MAX, INT8_MIN } from "./track/track-layout.ts";
import {
  checkLabels,
  isGroupTag,
  isLayerId,
  type PlacementHandle,
  type PlacementLabels,
  type World,
} from "./world.ts";

const QUARTER_TURNS = 4;

export type EditKind =
  | "place"
  | "take-out"
  | "put-back"
  | "fill"
  | "replace"
  | "rotate"
  | "move"
  | "remove"
  | "lay-track"
  | "throw-switch"
  | "swap-switch"
  | "plan"
  | "note"
  | "open-plan"
  | "event"
  | "station"
  | "layer"
  | "group"
  | "label"
  | "move-to-layer"
  | "ruler";
export type HistoryStep = "do" | "undo" | "redo";

export interface TrackPieceAt {
  readonly index: number;
  readonly piece: number;
  readonly pose: Pose16;
  readonly yPlates: number;
  readonly rise: number;
  readonly layer: number;
  readonly group: number | null;
  readonly color: number | null;
  readonly frame?: TrackFrame;
  readonly owner?: number;
}

export interface LayerLocks {
  isLocked(layer: number): boolean;
}

const NOTHING_LOCKED: LayerLocks = { isLocked: () => false };

export interface TrackChange {
  readonly lift: ReadonlyArray<TrackPieceAt>;
  readonly lay: ReadonlyArray<TrackPieceAt>;
  readonly ridesAlong?: ReadonlySet<number>;
}

export const NO_TRACK_CHANGE: TrackChange = { lift: [], lay: [] };

export interface PlanChange {
  readonly before: PlanState;
  readonly after: PlanState;
}

export interface UnloadedRecords {
  readonly placements: ReadonlyArray<PlacementRecordV2>;
  readonly track: ReadonlyArray<TrackRecordV2>;
}

export interface DocumentChange {
  readonly notes: NoteChange | null;
  readonly layers: LayerChange | null;
  readonly event: EventChange | null;
  readonly unloaded?: UnloadedRecords;
}

export interface EventChange {
  readonly before: EventRecordV2 | null;
  readonly after: EventRecordV2 | null;
}

export interface LeftOutChange {
  readonly before: ReadonlyArray<LeftOutPieceV2>;
  readonly after: ReadonlyArray<LeftOutPieceV2>;
}

export interface StationsChange {
  readonly before: ReadonlyArray<StationRecordV1>;
  readonly after: ReadonlyArray<StationRecordV1>;
  readonly routesBefore: ReadonlyArray<StationRouteV1>;
  readonly routesAfter: ReadonlyArray<StationRouteV1>;
  readonly signalsBefore?: ReadonlyArray<SignalRecordV1>;
  readonly signalsAfter?: ReadonlyArray<SignalRecordV1>;
}

export interface Ruler {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
}

export interface RulerChange {
  readonly before: ReadonlyArray<Ruler>;
  readonly after: ReadonlyArray<Ruler>;
}

export type EditSummary =
  | {
      readonly kind:
        | "place"
        | "take-out"
        | "put-back"
        | "rotate"
        | "move"
        | "remove"
        | "plan"
        | "note"
        | "event"
        | "station";
    }
  | { readonly kind: "label"; readonly trainRename: boolean }
  | {
      readonly kind: "throw-switch" | "swap-switch";
      readonly switches: ReadonlyArray<number>;
    }
  | { readonly kind: "fill"; readonly placements: number }
  | { readonly kind: "replace"; readonly placements: number; readonly pieces: number }
  | { readonly kind: "lay-track"; readonly pieces: number; readonly lifted: number }
  | {
      readonly kind: "open-plan";
      readonly plan: string;
      readonly placements: number;
      readonly pieces: number;
    }
  | { readonly kind: "layer"; readonly action: LayerAction; readonly name: string }
  | { readonly kind: "move-to-layer"; readonly members: number }
  | { readonly kind: "ruler"; readonly removed: number }
  | {
      readonly kind: "group";
      readonly action: GroupAction;
      readonly names: ReadonlyArray<string>;
      readonly members: number;
    };

export interface PlacementPose {
  readonly refId: number;
  readonly colorId: number;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

interface PlacementTags extends PlacementLabels {
  readonly layer: number;
  readonly group: number | null;
}

export interface TaggedPose extends PlacementPose, PlacementTags {}

export interface PlacementRef {
  readonly handle: PlacementHandle | null;
}

export interface PoseChange {
  readonly before: PlacementPose | null;
  readonly after: PlacementPose | null;
}

export interface PlacementFollower {
  follow(changes: ReadonlyArray<PoseChange>): NoteChange | null;
}

const NOTHING_FOLLOWS: PlacementFollower = { follow: () => null };

export interface PlacementRequest {
  readonly placement: PlacementRef | null;
  readonly to: TaggedPose | null;
  readonly ridesAlong?: true;
}

interface AppliedChange {
  readonly placement: PlacementRef;
  readonly from: TaggedPose | null;
  readonly to: TaggedPose | null;
  readonly removed: PlacementHandle | null;
  readonly added: PlacementHandle | null;
  readonly ridesAlong?: true;
}

export interface ConsistRef {
  readonly handle: ConsistHandle | null;
}

export interface ConsistRequest {
  readonly consist: ConsistRef | null;
  readonly to: ConsistPose | null;
  readonly ridesAlong?: boolean;
}

export interface AppliedConsistChange {
  readonly consist: ConsistRef;
  readonly from: ConsistPose | null;
  readonly to: ConsistPose | null;
  readonly removed: ConsistHandle | null;
  readonly added: ConsistHandle | null;
  readonly ridesAlong: boolean;
}

export interface AppliedEdit {
  readonly kind: EditKind;
  readonly step: HistoryStep;
  readonly changes: ReadonlyArray<AppliedChange>;
  readonly consists: ReadonlyArray<AppliedConsistChange>;
  readonly track: TrackChange;
  readonly plan: PlanChange | null;
  readonly notes: NoteChange | null;
  readonly event: EventChange | null;
  readonly layers: LayerChange | null;
  readonly groups: AppliedGroupChange | null;
  readonly leftOut?: LeftOutChange;
  readonly unloaded?: UnloadedRecords;
  readonly stations?: StationsChange;
  readonly rulers?: RulerChange;
}

export type AppliedGroupChange = GroupChange<PlacementRef>;

class Ref implements PlacementRef {
  handle: PlacementHandle | null = null;

  constructor(readonly history: EditHistory) {}
}

class TrainRef implements ConsistRef {
  handle: ConsistHandle | null = null;
  stoodAt: number | undefined;

  constructor(readonly history: EditHistory) {}
}

interface Change {
  readonly ref: Ref;
  readonly before: TaggedPose | null;
  readonly after: TaggedPose | null;
  readonly ridesAlong?: true;
}

interface ConsistChange {
  readonly ref: TrainRef;
  readonly before: ConsistPose | null;
  readonly after: ConsistPose | null;
  readonly ridesAlong: boolean;
}

interface Edit {
  readonly kind: EditKind;
  readonly changes: ReadonlyArray<Change>;
  readonly consists: ReadonlyArray<ConsistChange>;
  readonly track: TrackChange;
  readonly plan: PlanChange | null;
  readonly notes: NoteChange | null;
  readonly event: EventChange | null;
  readonly layers: LayerChange | null;
  readonly groups: GroupChange<Ref> | null;
  readonly leftOut?: LeftOutChange;
  readonly unloaded?: UnloadedRecords;
  readonly stations?: StationsChange;
  readonly rulers?: RulerChange;
}

export function labelsOf(
  handle: Pick<PlacementHandle, "owner" | "name" | "offGrid">,
): PlacementLabels {
  const { owner, name, offGrid } = handle;
  return {
    ...(owner === null ? {} : { owner }),
    ...(name === null ? {} : { name }),
    ...(offGrid === null || offGrid === undefined ? {} : { offGrid }),
  };
}

function poseOf(handle: PlacementHandle): TaggedPose {
  return {
    refId: handle.refId,
    colorId: handle.colorId,
    x: handle.x,
    z: handle.z,
    yPlates: handle.yPlates,
    rot: handle.rot,
    layer: handle.layer,
    group: handle.group,
    ...labelsOf(handle),
  };
}

function checkTags(tags: PlacementTags): void {
  const { layer, group } = tags;
  if (!isLayerId(layer)) throw new RangeError(`layer ${layer} is not a layer id`);
  if (!isGroupTag(group)) throw new RangeError(`group ${String(group)} is not a group id`);
  checkLabels(tags);
}

function checkPose(pose: TaggedPose): void {
  if (!isPlacementPose(pose.x, pose.z, pose.yPlates, pose.rot)) {
    throw new RangeError(
      `placement (${pose.x}, ${pose.yPlates}, ${pose.z}) turned ${pose.rot} is not a placement pose: x and z whole LDU within int32, yPlates within int16, a quarter turn 0-3`,
    );
  }
  checkTags(pose);
}

function checkTrackPieces(pieces: ReadonlyArray<TrackPieceAt>, role: keyof TrackChange): void {
  let previous = -1;
  for (const at of pieces) {
    const { index, piece, yPlates, rise } = at;
    if (!Number.isInteger(index) || index <= previous) {
      throw new RangeError(`track ${role} indices must be ascending non-negative integers`);
    }
    if (!Number.isInteger(piece) || piece < 0) {
      throw new RangeError(`track piece ${piece} is not a catalog index`);
    }
    checkTags(at);
    if (!isLatticePose(0, 0, yPlates)) {
      throw new RangeError(`track height ${yPlates} plates is not an int16`);
    }
    if (!Number.isInteger(rise) || rise < INT8_MIN || rise > INT8_MAX) {
      throw new RangeError(`track rise ${rise} plates is not an int8`);
    }
    if (!isLatticePose(0, 0, yPlates + rise)) {
      throw new RangeError(`track end height ${yPlates + rise} plates is not an int16`);
    }
    previous = index;
  }
}

function summary(edit: Edit): EditSummary {
  switch (edit.kind) {
    case "place":
    case "take-out":
    case "put-back":
    case "rotate":
    case "move":
    case "remove":
    case "plan":
    case "note":
    case "event":
    case "station":
      return { kind: edit.kind };
    case "label":
      return { kind: edit.kind, trainRename: edit.consists.length > 0 };
    case "throw-switch":
    case "swap-switch":
      return { kind: edit.kind, switches: edit.track.lay.map((piece) => piece.index) };
    case "fill":
      return { kind: edit.kind, placements: edit.changes.length };
    case "replace":
      return { kind: edit.kind, placements: edit.changes.length, pieces: edit.track.lay.length };
    case "lay-track":
      return { kind: edit.kind, pieces: edit.track.lay.length, lifted: edit.track.lift.length };
    case "open-plan": {
      const opened = edit.plan?.after;
      const plan = opened?.regions.find(({ id }) => id === opened.activePlanId)?.name ?? "";
      return {
        kind: edit.kind,
        plan,
        placements: edit.changes.length,
        pieces: edit.track.lay.length,
      };
    }
    case "layer": {
      const change = edit.layers;
      if (!change) throw new Error("a layer edit carries no layer change");
      const layer = change.after.layer(change.layer) ?? change.before.layer(change.layer);
      return { kind: edit.kind, action: change.action, name: layer?.name ?? "" };
    }
    case "move-to-layer":
      return { kind: edit.kind, members: edit.changes.length + edit.track.lay.length };
    case "group": {
      const change = edit.groups;
      if (!change) throw new Error("a group edit carries no group change");
      const named = change.action === "ungroup" ? change.before : change.after;
      return {
        kind: edit.kind,
        action: change.action,
        names: change.groups.map((id) => named.group(id)?.name ?? ""),
        members: change.placements.length + change.pieces.length,
      };
    }
    case "ruler": {
      const change = edit.rulers;
      if (!change) throw new Error("a ruler edit carries no ruler change");
      return { kind: edit.kind, removed: Math.max(change.before.length - change.after.length, 0) };
    }
    default: {
      const unhandled: never = edit.kind;
      throw new Error(`unhandled edit ${String(unhandled)}`);
    }
  }
}

function lockedLayerOf(
  locks: LayerLocks,
  changes: ReadonlyArray<Change>,
  track: TrackChange,
): number | null {
  for (const { before, after } of changes) {
    if (before && locks.isLocked(before.layer)) return before.layer;
    if (after && locks.isLocked(after.layer)) return after.layer;
  }
  for (const piece of track.lift) if (locks.isLocked(piece.layer)) return piece.layer;
  for (const piece of track.lay) if (locks.isLocked(piece.layer)) return piece.layer;
  return null;
}

function lockedRetagLayer<P>(locks: LayerLocks, change: GroupChange<P>): number | null {
  const retags: ReadonlyArray<GroupRetag<unknown>> = [...change.placements, ...change.pieces];
  for (const { layer } of retags) if (locks.isLocked(layer)) return layer;
  return null;
}

function reversed<M>(retag: GroupRetag<M>): GroupRetag<M> {
  return { ...retag, from: retag.to, to: retag.from };
}

function checkRetags(retags: ReadonlyArray<GroupRetag<unknown>>): void {
  for (const retag of retags) {
    checkTags({ layer: retag.layer, group: retag.from });
    checkTags({ layer: retag.layer, group: retag.to });
  }
}

export function layOnLayer(change: TrackChange, layer: number): TrackChange {
  return { lift: change.lift, lay: change.lay.map((piece) => ({ ...piece, layer, group: null })) };
}

export interface HistoryNames {
  refName(refId: number): string | null;
  refId(name: string, colorId: number): number | null;
  pieceName(piece: number): string | null;
  pieceIndex(name: string): number | null;
}

export interface HistoryBinding {
  placementRef(handle: PlacementHandle): PlacementRef | null;
  consists(): ReadonlyArray<ConsistHandle>;
  consistRef(handle: ConsistHandle): ConsistRef | null;
}

type Named<T extends { readonly refId: number }> = Omit<T, "refId"> & { readonly ref: string };

type NamedTrackPiece = Omit<TrackPieceAt, "piece"> & { readonly piece: string };

interface StoredTrack {
  readonly lift: ReadonlyArray<NamedTrackPiece>;
  readonly lay: ReadonlyArray<NamedTrackPiece>;
}

interface StoredEdit {
  readonly kind: EditKind;
  readonly serial: number;
  readonly changes: ReadonlyArray<{
    readonly ref: number;
    readonly before: Named<TaggedPose> | null;
    readonly after: Named<TaggedPose> | null;
  }>;
  readonly consists: ReadonlyArray<{
    readonly ref: number;
    readonly before: NamedConsist | null;
    readonly after: NamedConsist | null;
    readonly ridesAlong: boolean;
  }>;
  readonly track: StoredTrack;
  readonly plan: PlanChange | null;
  readonly notes: NoteChange | null;
  readonly event: EventChange | null;
  readonly layers: {
    readonly action: LayerAction;
    readonly layer: number;
    readonly before: LayerTable["layers"];
    readonly after: LayerTable["layers"];
  } | null;
  readonly groups: {
    readonly action: GroupAction;
    readonly groups: ReadonlyArray<number>;
    readonly before: GroupTable["groups"];
    readonly after: GroupTable["groups"];
    readonly placements: ReadonlyArray<GroupRetag<number>>;
    readonly pieces: ReadonlyArray<GroupRetag<number>>;
  } | null;
  readonly leftOut: LeftOutChange | null;
  readonly unloaded?: UnloadedRecords;
  readonly stations: StationsChange | null;
}

export interface StoredHistory {
  readonly version: 1;
  readonly recorded: number;
  readonly placements: ReadonlyArray<string | null>;
  readonly consists: ReadonlyArray<string | null>;
  readonly done: ReadonlyArray<StoredEdit>;
  readonly undone: ReadonlyArray<StoredEdit>;
}

const HISTORY_VERSION = 1;
export const KEPT_HISTORY_STEPS = 200;

function newestSteps<T>(
  done: ReadonlyArray<T>,
  undone: ReadonlyArray<T>,
): { readonly done: ReadonlyArray<T>; readonly undone: ReadonlyArray<T> } {
  const keptUndone = undone.slice(Math.max(0, undone.length - KEPT_HISTORY_STEPS));
  const room = KEPT_HISTORY_STEPS - keptUndone.length;
  return { done: done.slice(Math.max(0, done.length - room)), undone: keptUndone };
}

function isKept({ kind }: { readonly kind: EditKind }): boolean {
  return kind !== "ruler";
}

function poseKey(pose: unknown): string {
  try {
    return JSON.stringify(pose);
  } catch {
    return JSON.stringify(pose, (_key, value: unknown) =>
      typeof value === "bigint" ? `${value}n` : value,
    );
  }
}

function keyed<H>(handles: ReadonlyArray<H>, keyOf: (handle: H) => string): Map<H, string> {
  const seen = new Map<string, number>();
  const keys = new Map<H, string>();
  for (const handle of handles) {
    const key = keyOf(handle);
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    keys.set(handle, `${key}#${count}`);
  }
  return keys;
}

function byKey<H>(keys: ReadonlyMap<H, string>): Map<string, H> {
  const found = new Map<string, H>();
  for (const [handle, key] of keys) found.set(key, handle);
  return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isStoredHistory(value: unknown): value is StoredHistory {
  return (
    isRecord(value) &&
    value["version"] === HISTORY_VERSION &&
    typeof value["recorded"] === "number" &&
    Array.isArray(value["placements"]) &&
    Array.isArray(value["consists"]) &&
    Array.isArray(value["done"]) &&
    Array.isArray(value["undone"])
  );
}

export class EditHistory {
  private readonly done: Edit[] = [];
  private changes = 0;
  private applied = 0;
  private readonly undone: Edit[] = [];
  private readonly serials = new WeakMap<Edit, number>();
  private recorded = 0;
  private signalFollower: ((changes: ReadonlyArray<PoseChange>) => StationsChange | null) | null =
    null;

  followSignals(follower: (changes: ReadonlyArray<PoseChange>) => StationsChange | null): void {
    this.signalFollower = follower;
  }

  private beforeFirstChange: (() => void) | null = null;
  private earlier: {
    readonly placements: ReadonlyMap<string, Ref>;
    readonly consists: ReadonlyMap<string, TrainRef>;
  } | null = null;

  watchFirstChange(callback: (() => void) | null): void {
    this.beforeFirstChange = callback;
    if (callback !== null) this.earlier = null;
  }

  private changing(): void {
    const callback = this.beforeFirstChange;
    this.beforeFirstChange = null;
    callback?.();
  }

  rememberEarlier(
    names: HistoryNames,
    binding: HistoryBinding,
    placements: Iterable<PlacementRef>,
  ): void {
    this.beforeFirstChange = null;
    const refs = new Map<string, Ref>();
    for (const placement of placements) {
      const handle = placement.handle;
      if (handle?.live) {
        try {
          refs.set(this.placementKey(handle, names), this.own(placement));
        } catch {
          continue;
        }
      }
    }
    const trains = new Map<string, TrainRef>();
    const keys = keyed(binding.consists(), (handle) =>
      consistKey(namedConsist(handle.pose, names)),
    );
    for (const [handle, key] of keys) {
      const ref = binding.consistRef(handle);
      if (ref !== null) trains.set(key, this.ownConsist(ref));
    }
    this.earlier = { placements: refs, consists: trains };
  }

  forgetEarlier(): void {
    this.beforeFirstChange = null;
    this.earlier = null;
  }

  constructor(
    private readonly world: World,
    private readonly trains: ConsistLayout = new ConsistLayout(),
    private readonly follower: PlacementFollower = NOTHING_FOLLOWS,
    private readonly locks: LayerLocks = NOTHING_LOCKED,
  ) {}

  get undoDepth(): number {
    return this.done.length;
  }

  get redoDepth(): number {
    return this.undone.length;
  }

  nextUndo(): EditSummary | null {
    const edit = this.done.at(-1);
    return edit ? summary(edit) : null;
  }

  nextRedo(): EditSummary | null {
    const edit = this.undone.at(-1);
    return edit ? summary(edit) : null;
  }

  nextUndoSerial(): number | null {
    const edit = this.done.at(-1);
    return edit ? (this.serials.get(edit) ?? null) : null;
  }

  serialBefore(step: HistoryStep): number {
    const edit = step === "undo" ? this.undone.at(-1) : this.done.at(-2);
    return edit ? (this.serials.get(edit) ?? 0) : 0;
  }

  nextRedoSerial(): number | null {
    const edit = this.undone.at(-1);
    return edit ? (this.serials.get(edit) ?? null) : null;
  }

  adopt(handle: PlacementHandle): PlacementRef {
    if (!handle.live) throw new Error("only a placement in the world can be adopted");
    const ref = new Ref(this);
    ref.handle = handle;
    return ref;
  }

  adoptConsist(handle: ConsistHandle): ConsistRef {
    if (!handle.live) throw new Error("only a consist on the layout can be adopted");
    const ref = new TrainRef(this);
    ref.handle = handle;
    return ref;
  }

  place(pose: TaggedPose): AppliedEdit {
    return this.commit("place", [{ placement: null, to: pose }]);
  }

  placeConsist(pose: ConsistPose): AppliedEdit {
    return this.commitConsist("place", { consist: null, to: pose });
  }

  replaceConsist(
    consist: ConsistRef,
    pose: ConsistPose,
    kind: "place" | "move" = "place",
  ): AppliedEdit {
    return this.commitConsist(kind, { consist, to: pose });
  }

  removeConsist(consist: ConsistRef): AppliedEdit {
    return this.commitConsist("remove", { consist, to: null });
  }

  private commitConsist(kind: EditKind, request: ConsistRequest): AppliedEdit {
    return this.commit(kind, [], NO_TRACK_CHANGE, null, null, null, [request]);
  }

  layerEdit(change: LayerChange): AppliedEdit {
    return this.record({
      kind: "layer",
      changes: [],
      consists: [],
      track: NO_TRACK_CHANGE,
      plan: null,
      notes: null,
      event: null,
      layers: change,
      groups: null,
    });
  }

  regroup(change: GroupChange<PlacementRef>): AppliedEdit {
    checkRetags(change.placements);
    checkRetags(change.pieces);
    const seen = new Set<Ref>();
    const placements = change.placements.map((retag) => {
      const ref = this.own(retag.member);
      if (seen.has(ref)) throw new Error("a group edit names the same placement twice");
      seen.add(ref);
      const handle = this.liveHandle(ref);
      if (handle.group !== retag.from || handle.layer !== retag.layer) {
        throw new Error("a group edit's placement isn't tagged as the edit says");
      }
      return { ...retag, member: ref };
    });
    const owned: GroupChange<Ref> = { ...change, placements };
    const locked = lockedRetagLayer(this.locks, owned);
    if (locked !== null) throw new Error(`layer ${locked} is locked, so an edit can't touch it`);
    return this.record({
      kind: "group",
      changes: [],
      consists: [],
      track: NO_TRACK_CHANGE,
      plan: null,
      notes: null,
      event: null,
      layers: null,
      groups: owned,
    });
  }

  rotate(placement: PlacementRef): AppliedEdit {
    const handle = this.liveHandle(placement);
    return this.commit("rotate", [
      { placement, to: { ...poseOf(handle), rot: (handle.rot + 1) % QUARTER_TURNS } },
    ]);
  }

  remove(placement: PlacementRef): AppliedEdit {
    return this.commit("remove", [{ placement, to: null }]);
  }

  moveToLayer(
    placements: ReadonlyArray<PlacementRef>,
    pieces: ReadonlyArray<TrackPieceAt>,
    layer: number,
  ): AppliedEdit | null {
    const requests = placements.flatMap((placement): PlacementRequest[] => {
      const pose = poseOf(this.liveHandle(placement));
      return pose.layer === layer ? [] : [{ placement, to: { ...pose, layer } }];
    });
    const lift = pieces.filter((piece) => piece.layer !== layer);
    if (requests.length + lift.length === 0) return null;
    return this.commit("move-to-layer", requests, {
      lift,
      lay: lift.map((piece) => ({ ...piece, layer })),
    });
  }

  relabel(
    requests: ReadonlyArray<{ readonly placement: PlacementRef; readonly labels: PlacementLabels }>,
    track: TrackChange = NO_TRACK_CHANGE,
    groups: GroupTableChange | null = null,
  ): AppliedEdit {
    return this.commit(
      "label",
      requests.map(({ placement, labels }) => {
        const {
          owner: _owner,
          name: _name,
          offGrid: _offGrid,
          ...unlabelled
        } = poseOf(this.liveHandle(placement));
        return { placement, to: { ...unlabelled, ...labels } };
      }),
      track,
      null,
      groups,
    );
  }

  commit(
    kind: EditKind,
    requests: ReadonlyArray<PlacementRequest>,
    track: TrackChange = NO_TRACK_CHANGE,
    plan: PlanChange | null = null,
    groups: GroupTableChange | null = null,
    leftOut: LeftOutChange | null = null,
    consists: ReadonlyArray<ConsistRequest> = [],
    document: DocumentChange | null = null,
  ): AppliedEdit {
    checkTrackPieces(track.lift, "lift");
    checkTrackPieces(track.lay, "lay");
    const seen = new Set<Ref>();
    const changes: Change[] = [];
    for (const request of requests) {
      if (request.to) checkPose(request.to);
      if (request.placement === null) {
        if (!request.to) throw new Error("a new placement needs a pose");
        changes.push({ ref: new Ref(this), before: null, after: request.to });
        continue;
      }
      const ref = this.own(request.placement);
      if (seen.has(ref)) throw new Error("an edit names the same placement twice");
      seen.add(ref);
      const { to, ridesAlong } = request;
      const before = poseOf(this.liveHandle(ref));
      changes.push({ ref, before, after: to, ...(ridesAlong && { ridesAlong }) });
    }
    const locked = lockedLayerOf(this.locks, changes, track);
    if (locked !== null) throw new Error(`layer ${locked} is locked, so an edit can't touch it`);
    return this.record({
      kind,
      changes,
      consists: this.consistChanges(consists),
      track,
      plan,
      notes: document?.notes ?? this.follower.follow(changes),
      event: document?.event ?? null,
      layers: document?.layers ?? null,
      groups: groups && { ...groups, placements: [], pieces: [] },
      ...(leftOut ? { leftOut } : {}),
      ...(document?.unloaded ? { unloaded: document.unloaded } : {}),
    });
  }

  annotate(notes: NoteChange): AppliedEdit {
    return this.record({
      kind: "note",
      changes: [],
      consists: [],
      track: NO_TRACK_CHANGE,
      plan: null,
      notes,
      event: null,
      layers: null,
      groups: null,
    });
  }

  editEvent(change: EventChange): AppliedEdit {
    return this.record({
      kind: "event",
      changes: [],
      consists: [],
      track: NO_TRACK_CHANGE,
      plan: null,
      notes: null,
      event: change,
      layers: null,
      groups: null,
    });
  }

  editStations(change: StationsChange): AppliedEdit {
    return this.record({
      kind: "station",
      changes: [],
      consists: [],
      track: NO_TRACK_CHANGE,
      plan: null,
      notes: null,
      event: null,
      layers: null,
      groups: null,
      stations: change,
    });
  }

  measure(rulers: RulerChange): AppliedEdit {
    return this.record({
      kind: "ruler",
      changes: [],
      consists: [],
      track: NO_TRACK_CHANGE,
      plan: null,
      notes: null,
      event: null,
      layers: null,
      groups: null,
      rulers,
    });
  }

  get revision(): number {
    return this.changes;
  }

  get appliedEdits(): number {
    return this.applied;
  }

  private record(edit: Edit): AppliedEdit {
    this.changing();
    if (edit.changes.length > 0 && !edit.stations && this.signalFollower) {
      const stations = this.signalFollower(edit.changes);
      if (stations) edit = { ...edit, stations };
    }
    const applied = this.apply(edit, "do");
    if (isKept(edit) || this.undone.some(isKept)) this.changes += 1;
    if (isKept(edit)) this.applied += 1;
    this.recorded += 1;
    this.serials.set(edit, this.recorded);
    this.done.push(edit);
    this.undone.length = 0;
    return applied;
  }

  stored(names: HistoryNames, binding: HistoryBinding): StoredHistory | null {
    const consistKeys = keyed(binding.consists(), (handle) =>
      consistKey(namedConsist(handle.pose, names)),
    );
    const refs = new Map<Ref, number>();
    const placements: Array<string | null> = [];
    const trains = new Map<TrainRef, number>();
    const consists: Array<string | null> = [];
    const refIndex = (ref: Ref): number => {
      const known = refs.get(ref);
      if (known !== undefined) return known;
      const handle = ref.handle;
      const index = placements.length;
      placements.push(handle?.live ? this.placementKey(handle, names) : null);
      refs.set(ref, index);
      return index;
    };
    const trainIndex = (ref: TrainRef): number => {
      const known = trains.get(ref);
      if (known !== undefined) return known;
      const handle = ref.handle;
      const index = consists.length;
      consists.push(handle?.live ? (consistKeys.get(handle) ?? null) : null);
      trains.set(ref, index);
      return index;
    };
    try {
      const encode = (edit: Edit): StoredEdit => ({
        kind: edit.kind,
        serial: this.serials.get(edit) ?? 0,
        changes: edit.changes.map((change) => ({
          ref: refIndex(change.ref),
          before: change.before && namedPose(change.before, names),
          after: change.after && namedPose(change.after, names),
        })),
        consists: edit.consists.map((change) => ({
          ref: trainIndex(change.ref),
          before: change.before && namedConsist(change.before, names),
          after: change.after && namedConsist(change.after, names),
          ridesAlong: change.ridesAlong,
        })),
        track: {
          lift: edit.track.lift.map((piece) => namedPiece(piece, names)),
          lay: edit.track.lay.map((piece) => namedPiece(piece, names)),
        },
        plan: edit.plan,
        notes: edit.notes,
        event: edit.event,
        layers: edit.layers && {
          action: edit.layers.action,
          layer: edit.layers.layer,
          before: edit.layers.before.layers,
          after: edit.layers.after.layers,
        },
        groups: edit.groups && {
          action: edit.groups.action,
          groups: edit.groups.groups,
          before: edit.groups.before.groups,
          after: edit.groups.after.groups,
          placements: edit.groups.placements.map((retag) => ({
            ...retag,
            member: refIndex(retag.member),
          })),
          pieces: edit.groups.pieces,
        },
        leftOut: edit.leftOut ?? null,
        ...(edit.unloaded ? { unloaded: edit.unloaded } : {}),
        stations: edit.stations ?? null,
      });
      const kept = newestSteps(this.done.filter(isKept), this.undone.filter(isKept));
      const done = kept.done.map(encode);
      const undone = kept.undone.map(encode);
      for (const [ref, index] of refs) {
        if (ref.handle?.live && placements[index] === null) return null;
      }
      for (const [ref, index] of trains) {
        if (ref.handle?.live && consists[index] === null) return null;
      }
      return {
        version: HISTORY_VERSION,
        recorded: this.recorded,
        placements,
        consists,
        done,
        undone,
      };
    } catch {
      return null;
    }
  }

  restoreStored(
    stored: StoredHistory,
    names: HistoryNames,
    binding: HistoryBinding,
    merge = false,
  ): boolean {
    const earlier = merge ? this.earlier : null;
    if (merge && earlier === null) return false;
    if (!merge && (this.done.some(isKept) || this.undone.some(isKept))) return false;
    try {
      const consistHandles = byKey(
        keyed(binding.consists(), (handle) => consistKey(namedConsist(handle.pose, names))),
      );
      const refs = stored.placements.map((key) => {
        if (key === null) return new Ref(this);
        if (earlier !== null) {
          const ref = earlier.placements.get(key);
          if (!ref) throw new Error("a kept placement is gone");
          return ref;
        }
        const handle = this.handleOfKey(key, names);
        if (!handle) throw new Error("a kept placement is gone");
        const adopted = binding.placementRef(handle);
        if (adopted) return this.own(adopted);
        throw new Error("a kept placement is not shown");
      });
      const trains = stored.consists.map((key) => {
        if (key === null) return new TrainRef(this);
        if (earlier !== null) {
          const ref = earlier.consists.get(storedConsistKey(key));
          if (!ref) throw new Error("a kept train is gone");
          return ref;
        }
        const handle = consistHandles.get(storedConsistKey(key));
        if (!handle) throw new Error("a kept train is gone");
        const adopted = binding.consistRef(handle);
        return this.ownConsist(adopted ?? this.adoptConsist(handle));
      });
      const refAt = (index: number): Ref => {
        const ref = refs[index];
        if (!ref) throw new Error("a kept edit names no placement");
        return ref;
      };
      const trainAt = (index: number): TrainRef => {
        const ref = trains[index];
        if (!ref) throw new Error("a kept edit names no train");
        return ref;
      };
      const serials = new Map<Edit, number>();
      const decode = (kept: StoredEdit): Edit => {
        const layers = kept.layers && {
          action: kept.layers.action,
          layer: kept.layers.layer,
          before: tableOf(LayerTable.of(kept.layers.before, "layers")),
          after: tableOf(LayerTable.of(kept.layers.after, "layers")),
        };
        const groups = kept.groups && {
          action: kept.groups.action,
          groups: kept.groups.groups,
          before: keptGroups(kept.groups.before),
          after: keptGroups(kept.groups.after),
          placements: kept.groups.placements.map((retag) => ({
            ...retag,
            member: refAt(retag.member),
          })),
          pieces: kept.groups.pieces,
        };
        const edit: Edit = {
          kind: kept.kind,
          changes: kept.changes.map((change) => ({
            ref: refAt(change.ref),
            before: change.before && numberedPose(change.before, names),
            after: change.after && numberedPose(change.after, names),
          })),
          consists: kept.consists.map((change) => ({
            ref: trainAt(change.ref),
            before: change.before && numberedConsist(change.before, names),
            after: change.after && numberedConsist(change.after, names),
            ridesAlong: change.ridesAlong,
          })),
          track: {
            lift: kept.track.lift.map((piece) => numberedPiece(piece, names)),
            lay: kept.track.lay.map((piece) => numberedPiece(piece, names)),
          },
          plan: kept.plan,
          notes: kept.notes,
          event: kept.event,
          layers,
          groups,
          ...(kept.leftOut ? { leftOut: kept.leftOut } : {}),
          ...(kept.unloaded ? { unloaded: kept.unloaded } : {}),
          ...(kept.stations ? { stations: kept.stations } : {}),
        };
        serials.set(edit, kept.serial);
        return edit;
      };
      const changed = this.done.length > 0 || this.undone.length > 0;
      const kept = newestSteps(stored.done, changed ? [] : stored.undone);
      const done = kept.done.map(decode);
      const undone = kept.undone.map(decode);
      if (changed) {
        for (const edit of [...this.done, ...this.undone]) {
          this.serials.set(edit, (this.serials.get(edit) ?? 0) + stored.recorded);
        }
      }
      for (const [edit, serial] of serials) this.serials.set(edit, serial);
      this.recorded = stored.recorded + (changed ? this.recorded : 0);
      this.changes += 1;
      this.done.unshift(...done);
      if (!changed) this.undone.push(...undone);
      return true;
    } catch {
      return false;
    }
  }

  private placementKey(handle: PlacementHandle, names: HistoryNames): string {
    const key = poseKey(namedPose(poseOf(handle), names));
    let occurrence = 0;
    for (const other of this.world.handlesAt(handle.x, handle.z)) {
      if (other.slot >= handle.slot) break;
      if (poseKey(namedPose(poseOf(other), names)) === key) occurrence += 1;
    }
    return `${key}#${occurrence}`;
  }

  private handleOfKey(key: string, names: HistoryNames): PlacementHandle | null {
    const split = key.lastIndexOf("#");
    const pose = JSON.parse(key.slice(0, split), (_key, value: unknown) =>
      typeof value === "string" && /^-?\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value,
    ) as Named<TaggedPose>;
    const occurrence = Number(key.slice(split + 1));
    const wanted = key.slice(0, split);
    let seen = 0;
    for (const handle of this.world.handlesAt(pose.x, pose.z)) {
      if (poseKey(namedPose(poseOf(handle), names)) !== wanted) continue;
      if (seen === occurrence) return handle;
      seen += 1;
    }
    return null;
  }

  namedRefs(): ReadonlySet<number> {
    const refs = new Set<number>();
    for (const edit of [...this.done, ...this.undone]) {
      for (const change of edit.changes) {
        if (change.before) refs.add(change.before.refId);
        if (change.after) refs.add(change.after.refId);
      }
      for (const change of edit.consists) {
        for (const pose of [change.before, change.after]) {
          if (!pose) continue;
          refs.add(pose.refId);
          for (const vehicle of pose.coupled) refs.add(vehicle.refId);
          if (pose.anchor.track.kind === "carried") refs.add(pose.anchor.track.carrier.refId);
        }
      }
    }
    return refs;
  }

  undo(): AppliedEdit | null {
    if (this.done.length > 0) this.changing();
    const edit = this.done.pop();
    if (!edit) return null;
    if (isKept(edit)) this.changes += 1;
    if (isKept(edit)) this.applied += 1;
    this.undone.push(edit);
    return this.apply(edit, "undo");
  }

  redo(): AppliedEdit | null {
    if (this.undone.length > 0) this.changing();
    const edit = this.undone.pop();
    if (!edit) return null;
    if (isKept(edit)) this.changes += 1;
    if (isKept(edit)) this.applied += 1;
    this.done.push(edit);
    return this.apply(edit, "redo");
  }

  private own(placement: PlacementRef): Ref {
    if (!(placement instanceof Ref) || placement.history !== this) {
      throw new Error("placement belongs to another edit history");
    }
    return placement;
  }

  private consistChanges(requests: ReadonlyArray<ConsistRequest>): ConsistChange[] {
    const seen = new Set<TrainRef>();
    return requests.map(({ consist, to, ridesAlong = false }) => {
      if (to) {
        const problem = consistPoseProblem(to);
        if (problem) throw new RangeError(`a consist can't stand there: ${problem}`);
      }
      if (consist === null) {
        if (!to) throw new Error("a new consist needs a pose");
        return { ref: new TrainRef(this), before: null, after: to, ridesAlong };
      }
      const ref = this.ownConsist(consist);
      if (seen.has(ref)) throw new Error("an edit names the same consist twice");
      seen.add(ref);
      if (!ref.handle?.live) throw new Error("consist is not on the layout");
      return { ref, before: ref.handle.pose, after: to, ridesAlong };
    });
  }

  private ownConsist(consist: ConsistRef): TrainRef {
    if (!(consist instanceof TrainRef) || consist.history !== this) {
      throw new Error("consist belongs to another edit history");
    }
    return consist;
  }

  private liveHandle(placement: PlacementRef): PlacementHandle {
    const handle = this.own(placement).handle;
    if (!handle?.live) throw new Error("placement is not in the world");
    return handle;
  }

  private apply(edit: Edit, step: HistoryStep): AppliedEdit {
    const backwards = step === "undo";
    const removed: Array<PlacementHandle | null> = [];
    for (const change of edit.changes) {
      const from = backwards ? change.after : change.before;
      if (from === null) {
        removed.push(null);
        continue;
      }
      const handle = change.ref.handle;
      if (handle === null) throw new Error("edit history is out of step with the world");
      this.world.remove(handle);
      change.ref.handle = null;
      removed.push(handle);
    }
    const changes: AppliedChange[] = [];
    for (const [index, change] of edit.changes.entries()) {
      const from = backwards ? change.after : change.before;
      const to = backwards ? change.before : change.after;
      const added = to
        ? this.world.add(
            to.refId,
            to.colorId,
            to.x,
            to.z,
            to.yPlates,
            to.rot,
            to.layer,
            to.group,
            to,
          )
        : null;
      if (added) change.ref.handle = added;
      const { ref: placement, ridesAlong } = change;
      changes.push({
        placement,
        from,
        to,
        removed: removed[index] ?? null,
        added,
        ...(ridesAlong && { ridesAlong }),
      });
    }
    const track = backwards
      ? { ...edit.track, lift: edit.track.lay, lay: edit.track.lift }
      : edit.track;
    const plan =
      backwards && edit.plan ? { before: edit.plan.after, after: edit.plan.before } : edit.plan;
    const notes =
      backwards && edit.notes ? { before: edit.notes.after, after: edit.notes.before } : edit.notes;
    const event =
      backwards && edit.event ? { before: edit.event.after, after: edit.event.before } : edit.event;
    const layers =
      backwards && edit.layers
        ? { ...edit.layers, before: edit.layers.after, after: edit.layers.before }
        : edit.layers;
    const leftOut =
      backwards && edit.leftOut
        ? { before: edit.leftOut.after, after: edit.leftOut.before }
        : edit.leftOut;
    const stations =
      backwards && edit.stations
        ? {
            before: edit.stations.after,
            after: edit.stations.before,
            routesBefore: edit.stations.routesAfter,
            routesAfter: edit.stations.routesBefore,
            ...(edit.stations.signalsBefore !== undefined &&
            edit.stations.signalsAfter !== undefined
              ? {
                  signalsBefore: edit.stations.signalsAfter,
                  signalsAfter: edit.stations.signalsBefore,
                }
              : {}),
          }
        : edit.stations;
    const rulers =
      backwards && edit.rulers
        ? { before: edit.rulers.after, after: edit.rulers.before }
        : edit.rulers;
    return {
      kind: edit.kind,
      step,
      changes,
      consists: this.applyConsists(edit, step),
      track,
      plan,
      notes,
      event,
      layers,
      groups: this.applyGroups(edit, step),
      ...(leftOut ? { leftOut } : {}),
      ...(edit.unloaded ? { unloaded: edit.unloaded } : {}),
      ...(stations ? { stations } : {}),
      ...(rulers ? { rulers } : {}),
    };
  }

  private applyGroups(edit: Edit, step: HistoryStep): AppliedGroupChange | null {
    const change = edit.groups;
    if (!change) return null;
    const backwards = step === "undo";
    const placements = change.placements.map((retag) => {
      const handle = retag.member.handle;
      if (!handle?.live) throw new Error("edit history is out of step with the world");
      const turned = backwards ? reversed(retag) : retag;
      this.world.regroup(handle, turned.to);
      return turned;
    });
    if (!backwards) return { ...change, placements };
    return {
      ...change,
      before: change.after,
      after: change.before,
      placements,
      pieces: change.pieces.map(reversed),
    };
  }

  private applyConsists(edit: Edit, step: HistoryStep): AppliedConsistChange[] {
    const backwards = step === "undo";
    const applied: AppliedConsistChange[] = [];
    for (const change of backwards ? edit.consists.toReversed() : edit.consists) {
      const from = backwards ? change.after : change.before;
      const to = backwards ? change.before : change.after;
      const kept = change.ref.handle;
      if (from !== null && to !== null && kept !== null && onlyRenamed(from, to)) {
        kept.pose = to;
        applied.push({
          consist: change.ref,
          from,
          to,
          removed: null,
          added: null,
          ridesAlong: change.ridesAlong,
        });
        continue;
      }
      const removed = from === null ? null : change.ref.handle;
      if (from !== null) {
        if (removed === null) throw new Error("edit history is out of step with the layout");
        change.ref.stoodAt = this.trains.remove(removed);
        change.ref.handle = null;
      }
      const added = to === null ? null : this.trains.add(to, change.ref.stoodAt);
      if (added) change.ref.handle = added;
      applied.push({
        consist: change.ref,
        from,
        to,
        removed,
        added,
        ridesAlong: change.ridesAlong,
      });
    }
    return backwards ? applied.toReversed() : applied;
  }
}

function tableOf<T>(decoded: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!decoded.ok) throw new Error("a kept table can't be read");
  return decoded.value;
}

function keptGroups(groups: GroupTable["groups"]): GroupTable {
  return groups.length === 0 ? GroupTable.empty : tableOf(GroupTable.of(groups, "groups"));
}

function refName(refId: number, names: HistoryNames): string {
  const name = names.refName(refId);
  if (name === null) throw new Error(`no name for ref ${refId}`);
  return name;
}

function refNumber(ref: string, colorId: number, names: HistoryNames): number {
  const refId = names.refId(ref, colorId);
  if (refId === null) throw new Error(`${ref} is not in the catalog`);
  return refId;
}

function namedPose(pose: TaggedPose, names: HistoryNames): Named<TaggedPose> {
  const { refId, ...rest } = pose;
  return { ...rest, ref: refName(refId, names) };
}

function numberedPose(pose: Named<TaggedPose>, names: HistoryNames): TaggedPose {
  const { ref, ...rest } = pose;
  return { ...rest, refId: refNumber(ref, rest.colorId, names) };
}

type CarrierOf = Extract<ConsistPose["anchor"]["track"], { kind: "carried" }>["carrier"];
type VehicleOf = ConsistPose["coupled"][number];

interface NamedConsist extends Omit<ConsistPose, "refId" | "anchor" | "coupled"> {
  readonly ref: string;
  readonly anchor: Omit<ConsistPose["anchor"], "track"> & {
    readonly track:
      | Extract<ConsistPose["anchor"]["track"], { kind: "laid" }>
      | (Omit<Extract<ConsistPose["anchor"]["track"], { kind: "carried" }>, "carrier"> & {
          readonly carrier: Named<CarrierOf>;
        });
  };
  readonly coupled: ReadonlyArray<Named<VehicleOf>>;
}

function namedConsist(pose: ConsistPose, names: HistoryNames): NamedConsist {
  const { refId, anchor, coupled, ...rest } = pose;
  const track = anchor.track;
  return {
    ...rest,
    ref: refName(refId, names),
    anchor: {
      ...anchor,
      track:
        track.kind === "carried"
          ? { ...track, carrier: namedCarrier(track.carrier, names) }
          : track,
    },
    coupled: coupled.map((vehicle) => namedVehicle(vehicle, names)),
  };
}

function consistKey(pose: unknown): string {
  return JSON.stringify(pose, (_key, value: unknown) => {
    if (typeof value === "bigint") return `${value}n`;
    if (!isRecord(value) || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
  });
}

function storedConsistKey(key: string): string {
  const split = key.lastIndexOf("#");
  return `${consistKey(JSON.parse(key.slice(0, split)))}${key.slice(split)}`;
}

function numberedConsist(pose: NamedConsist, names: HistoryNames): ConsistPose {
  const { ref, anchor, coupled, ...rest } = pose;
  const track = anchor.track;
  return {
    ...rest,
    refId: refNumber(ref, rest.colorId, names),
    anchor: {
      ...anchor,
      track:
        track.kind === "carried"
          ? { ...track, carrier: numberedCarrier(track.carrier, names) }
          : track,
    },
    coupled: coupled.map((vehicle) => numberedVehicle(vehicle, names)),
  };
}

function namedCarrier(carrier: CarrierOf, names: HistoryNames): Named<CarrierOf> {
  const { refId, ...rest } = carrier;
  return { ...rest, ref: refName(refId, names) };
}

function numberedCarrier(carrier: Named<CarrierOf>, names: HistoryNames): CarrierOf {
  const { ref, ...rest } = carrier;
  return { ...rest, refId: refNumber(ref, rest.colorId, names) };
}

function namedVehicle(vehicle: VehicleOf, names: HistoryNames): Named<VehicleOf> {
  const { refId, ...rest } = vehicle;
  return { ...rest, ref: refName(refId, names) };
}

function numberedVehicle(vehicle: Named<VehicleOf>, names: HistoryNames): VehicleOf {
  const { ref, ...rest } = vehicle;
  return { ...rest, refId: refNumber(ref, rest.colorId, names) };
}

function namedPiece(piece: TrackPieceAt, names: HistoryNames): NamedTrackPiece {
  const name = names.pieceName(piece.piece);
  if (name === null) throw new Error(`no name for track piece ${piece.piece}`);
  return { ...piece, piece: name };
}

function numberedPiece(piece: NamedTrackPiece, names: HistoryNames): TrackPieceAt {
  const index = names.pieceIndex(piece.piece);
  if (index === null) throw new Error(`${piece.piece} is not a track piece`);
  return { ...piece, piece: index };
}
