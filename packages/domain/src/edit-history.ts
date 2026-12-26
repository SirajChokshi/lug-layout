import { isLatticePose, isPlacementPose, type Pose16 } from "@brr/math";
import type { NoteChange } from "./notes/note-state.ts";
import type { TrackFrame } from "./track/end-gaps.ts";
import type {
  EventRecordV2,
  LeftOutPieceV2,
  StationRecordV1,
  StationRouteV1,
} from "@brr/schema/world";
import type {
  GroupAction,
  GroupChange,
  GroupRetag,
  GroupTableChange,
} from "./groups/group-table.ts";
import type { LayerAction, LayerChange } from "./layers/layer-table.ts";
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
  | "fill"
  | "replace"
  | "rotate"
  | "move"
  | "remove"
  | "lay-track"
  | "throw-switch"
  | "plan"
  | "note"
  | "open-plan"
  | "event"
  | "station"
  | "layer"
  | "group"
  | "label"
  | "move-to-layer";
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
}

export interface LayerLocks {
  isLocked(layer: number): boolean;
}

const NOTHING_LOCKED: LayerLocks = { isLocked: () => false };

export interface TrackChange {
  readonly lift: ReadonlyArray<TrackPieceAt>;
  readonly lay: ReadonlyArray<TrackPieceAt>;
}

export const NO_TRACK_CHANGE: TrackChange = { lift: [], lay: [] };

export interface PlanChange {
  readonly before: PlanState;
  readonly after: PlanState;
}

export interface DocumentChange {
  readonly notes: NoteChange | null;
  readonly layers: LayerChange | null;
  readonly event: EventChange | null;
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
}

export type EditSummary =
  | {
      readonly kind:
        | "place"
        | "take-out"
        | "rotate"
        | "move"
        | "remove"
        | "plan"
        | "note"
        | "event"
        | "station";
    }
  | { readonly kind: "label"; readonly trainRename: boolean }
  | { readonly kind: "throw-switch"; readonly switches: ReadonlyArray<number> }
  | { readonly kind: "fill"; readonly placements: number }
  | { readonly kind: "replace"; readonly placements: number; readonly pieces: number }
  | { readonly kind: "lay-track"; readonly pieces: number; readonly lifted: number }
  | { readonly kind: "open-plan"; readonly placements: number; readonly pieces: number }
  | { readonly kind: "layer"; readonly action: LayerAction; readonly name: string }
  | { readonly kind: "move-to-layer"; readonly members: number }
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
}

interface AppliedChange {
  readonly placement: PlacementRef;
  readonly from: TaggedPose | null;
  readonly to: TaggedPose | null;
  readonly removed: PlacementHandle | null;
  readonly added: PlacementHandle | null;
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
  readonly stations?: StationsChange;
}

export type AppliedGroupChange = GroupChange<PlacementRef>;

class Ref implements PlacementRef {
  handle: PlacementHandle | null = null;

  constructor(readonly history: EditHistory) {}
}

class TrainRef implements ConsistRef {
  handle: ConsistHandle | null = null;

  constructor(readonly history: EditHistory) {}
}

interface Change {
  readonly ref: Ref;
  readonly before: TaggedPose | null;
  readonly after: TaggedPose | null;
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
  readonly stations?: StationsChange;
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
      return { kind: edit.kind, switches: edit.track.lay.map((piece) => piece.index) };
    case "fill":
      return { kind: edit.kind, placements: edit.changes.length };
    case "replace":
      return { kind: edit.kind, placements: edit.changes.length, pieces: edit.track.lay.length };
    case "lay-track":
      return { kind: edit.kind, pieces: edit.track.lay.length, lifted: edit.track.lift.length };
    case "open-plan":
      return { kind: edit.kind, placements: edit.changes.length, pieces: edit.track.lay.length };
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

export class EditHistory {
  private readonly done: Edit[] = [];
  private readonly undone: Edit[] = [];
  private readonly serials = new WeakMap<Edit, number>();
  private recorded = 0;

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
      changes.push({ ref, before: poseOf(this.liveHandle(ref)), after: request.to });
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

  private record(edit: Edit): AppliedEdit {
    const applied = this.apply(edit, "do");
    this.recorded += 1;
    this.serials.set(edit, this.recorded);
    this.done.push(edit);
    this.undone.length = 0;
    return applied;
  }

  undo(): AppliedEdit | null {
    const edit = this.done.pop();
    if (!edit) return null;
    this.undone.push(edit);
    return this.apply(edit, "undo");
  }

  redo(): AppliedEdit | null {
    const edit = this.undone.pop();
    if (!edit) return null;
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
      changes.push({ placement: change.ref, from, to, removed: removed[index] ?? null, added });
    }
    const track = backwards ? { lift: edit.track.lay, lay: edit.track.lift } : edit.track;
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
          }
        : edit.stations;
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
      ...(stations ? { stations } : {}),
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
    for (const change of edit.consists) {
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
        this.trains.remove(removed);
        change.ref.handle = null;
      }
      const added = to === null ? null : this.trains.add(to);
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
    return applied;
  }
}
