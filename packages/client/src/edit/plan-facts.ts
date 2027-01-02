import { isLayoutPending, LAYOUT_PENDING, type LayoutLink } from "../layout/layout-link.ts";
import type { IPlacementSearch, TableStanding } from "../layout/layout-placement-search.ts";
import { isCustomPartId } from "@brr/schema/bundle";
import {
  type BomLine,
  type CatalogSystem,
  type Crosswalk,
  FACT_CONNECTIONS,
  FACT_CUSTOM_PARTS,
  FACT_FLAGS,
  FACT_NEVER_PRODUCED,
  FACT_OVERLAP_SEGMENT,
  FACT_OVERLAP_SOURCE,
  FACT_ROAD_JOINED,
  FACT_ROAD_MISMATCHED,
  FACT_STRIDE,
  FACT_UNMAPPED_BRICKLINK,
  FACT_UNMAPPED_REBRICKABLE,
  FACT_UNVERIFIABLE_ELEMENTS,
  FACT_EXPLAINED_NEVER_PRODUCED,
  FACT_SET_DRAWN_NEVER_PRODUCED,
  FLAG_HOLD_UNKNOWN,
  FLAG_ROAD_PART_SKIPPED,
  FLAG_UNMEASURED,
  flushSide,
  MEETING_AXIS,
  MEETING_FLOATS,
  MEETING_FROM,
  MEETING_JOINED,
  MEETING_LINE,
  MEETING_TO,
  meetingStretches,
  MODEL_SEGMENT,
  NO_MEETINGS,
  NOTHING_BESIDE,
  NO_OVERLAP_PARTNER,
  toCatalog,
  PLACEMENT_CELL_INTS,
  PLACEMENT_JOINED,
  PLACEMENT_MISMATCHED,
  type PlacementKey,
  REGION_FLOATS,
  REGION_MAX_X,
  REGION_MAX_Y,
  REGION_MAX_Z,
  REGION_MIN_X,
  REGION_MIN_Y,
  REGION_MIN_Z,
  SUPPORT_HELD_BY_UNHELD,
  SUPPORT_NOT_HELD,
  type RoadJoinReport,
  sameMeetings,
  type TableCover,
  TRACK_SEGMENT,
} from "@brr/domain";
import { IDENTIFICATION_ACCEPTED_DEVIATION_LDU, SIXTEENTHS_PER_LDU } from "@brr/math";
import type { WorldBox } from "@brr/render";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { Placeable } from "./placeable.ts";
import { placeableLines } from "./placeable-lines.ts";
import type { PlacedChunks, PlacedModel } from "./placed-chunks.ts";
import type { ElementCounts } from "../plan/real-elements-text.ts";
import type { TrackBridges } from "./track-bridges.ts";

const NOT_PLACED = -1;
const STUD_BOX_LOW_Y = 1;
const STUD_BOX_HIGH_Y = 4;

export type ElementsCheck = (placeable: Placeable) => ElementCounts | null;

export type TrackOverlap =
  | { readonly kind: "laid"; readonly piece: number }
  | { readonly kind: "carried"; readonly carrier: PlacedModel };

export interface PlanTrackFacts {
  overlapOf(model: PlacedModel, mated: ReadonlySet<PlacedModel>): TrackOverlap | null;
  tableCovered(model: PlacedModel): TableCover | null;
}

function trackSegment(overlap: TrackOverlap): number {
  switch (overlap.kind) {
    case "laid":
      return TRACK_SEGMENT;
    case "carried":
      return MODEL_SEGMENT;
    default: {
      const unhandled: never = overlap;
      throw new Error(`unhandled track overlap ${String(unhandled)}`);
    }
  }
}

function trackSource(overlap: TrackOverlap): number {
  switch (overlap.kind) {
    case "laid":
      return overlap.piece;
    case "carried":
      return overlap.carrier.id;
    default: {
      const unhandled: never = overlap;
      throw new Error(`unhandled track overlap ${String(unhandled)}`);
    }
  }
}

export interface SearchedModels {
  idOf(model: PlacedModel): number | undefined;
  modelAt(id: number): PlacedModel | undefined;
  recheckNeighbours(id: number): Int32Array;
}

interface UnmappedParts {
  readonly rebrickable: number;
  readonly bricklink: number;
}

export function boxesTouch(a: WorldBox, b: WorldBox): boolean {
  return (
    a.minX <= b.maxX &&
    b.minX <= a.maxX &&
    a.minZ <= b.maxZ &&
    b.minZ <= a.maxZ &&
    a.minY <= b.maxY &&
    b.minY <= a.maxY
  );
}

function modelPartner(facts: Int32Array): number {
  if (facts[FACT_OVERLAP_SEGMENT] !== MODEL_SEGMENT) return NOT_PLACED;
  return facts[FACT_OVERLAP_SOURCE] ?? NOT_PLACED;
}

function sortedMeetings(met: ReadonlyArray<number>): number[] {
  const starts = Array.from({ length: met.length / MEETING_FLOATS }, (_, k) => k * MEETING_FLOATS);
  return starts
    .toSorted(
      (a, b) =>
        (met[a + MEETING_AXIS] ?? 0) - (met[b + MEETING_AXIS] ?? 0) ||
        (met[a + MEETING_LINE] ?? 0) - (met[b + MEETING_LINE] ?? 0) ||
        (met[a + MEETING_FROM] ?? 0) - (met[b + MEETING_FROM] ?? 0) ||
        (met[a + MEETING_TO] ?? 0) - (met[b + MEETING_TO] ?? 0),
    )
    .flatMap((at) => met.slice(at, at + MEETING_FLOATS));
}

function unmappedIn(
  lines: ReadonlyArray<BomLine>,
  crosswalk: Crosswalk,
  system: CatalogSystem,
): number {
  let parts = 0;
  for (const line of toCatalog(lines, crosswalk, system).unmapped) parts += line.quantity;
  return parts;
}

function mark(ids: Set<number>, id: number, member: boolean): void {
  if (member) ids.add(id);
  else ids.delete(id);
}

function carry(ids: Set<number>, from: number, to: number): void {
  if (ids.delete(from)) ids.add(to);
}

type OwedFacts = "all" | "partner" | "track" | "beside" | "meetings";

export class PlanFacts {
  private readonly dirty = new Set<PlacedModel>();
  private readonly nearby = new Set<PlacedModel>();
  private readonly metByTrack = new Set<PlacedModel>();
  private readonly partnerOwed = new Set<PlacedModel>();
  private readonly meetingsStale = new Set<PlacedModel>();
  private readonly removedIds = new Set<number>();
  private readonly walked = new Set<number>();
  private readonly fresh = new Set<PlacedModel>();
  private readonly rewritten = new Set<PlacedModel>();
  private readonly unsupportedIds = new Set<number>();
  private readonly heldByUnheldIds = new Set<number>();
  private readonly supportNodes = new Map<number, number>();
  private readonly reheld = new Set<PlacedModel>();
  private asked = new Int32Array(16);
  private answered = new Int32Array(8);
  private readonly heldConnections = new Map<number, number>();
  private heldAt = -1;
  private readonly queuedHeld: PlacedModel[] = [];
  private readonly onTrack = new Set<PlacedModel>();
  private readonly overTrack = new Set<PlacedModel>();
  private readonly standingOut: TableStanding = { stands: false, coveredSeen: false };
  private readonly near: PlacedModel[] = [];
  private readonly studReach = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  private readonly before = new Int32Array(FACT_STRIDE);
  private readonly attempted = new Int32Array(FACT_STRIDE);
  private readonly owed = new Map<PlacedModel, OwedFacts>();
  private holdOwed = false;
  private deferred = false;
  private readonly uncheckedNeighbours = new Set<PlacedModel>();
  private readonly standing = new Map<number, boolean>();
  private readonly lastStood = new WeakMap<PlacedModel, boolean>();
  private readonly standingChanged: PlacedModel[] = [];
  private standingA = 0;
  private standingB = 0;
  private readonly region = new Float64Array(REGION_FLOATS);
  private readonly matedPairs = new Map<number, Map<number, boolean>>();
  private readonly pairedIds = new Map<number, number>();
  private readonly meetingsCurrent = new WeakSet<PlacedModel>();
  private readonly partners = new Set<number>();
  private readonly met: number[] = [];
  private readonly stretches: number[] = [];
  private unmapped = new WeakMap<Placeable, UnmappedParts>();
  private readonly customParts = new WeakMap<Placeable, number>();
  private crosswalk: Crosswalk | null = null;
  private elements: ElementsCheck | null = null;

  constructor(
    private readonly placed: PlacedChunks,
    private readonly search: IPlacementSearch,
    private readonly searched: SearchedModels,
    private readonly catalog: IPlaceableCatalog,
    private readonly tableYPlates: number,
    private readonly track: PlanTrackFacts,
    private readonly trackBridges: TrackBridges,
    private readonly layout: LayoutLink,
  ) {}

  get unsupported(): ReadonlySet<number> {
    return this.unsupportedIds;
  }

  get heldByUnheld(): ReadonlySet<number> {
    return this.heldByUnheldIds;
  }

  keepsConnections(key: PlacementKey, dxLdu: number, dzLdu: number): boolean {
    const model = this.placed
      .models()
      .find(({ handle }) => handle.chunkKey === key.chunkKey && handle.slot === key.slot);
    const id = model === undefined ? NOT_PLACED : this.placedIdOf(model);
    return id === NOT_PLACED || this.search.keepsConnectionsMoved(id, dxLdu, dzLdu);
  }

  mapWith(crosswalk: Crosswalk): void {
    this.heldConnections.clear();
    this.crosswalk = crosswalk;
    this.unmapped = new WeakMap();
    for (const model of this.placed.models()) this.dirty.add(model);
  }

  checkElementsWith(elements: ElementsCheck): void {
    this.heldConnections.clear();
    this.elements = elements;
    for (const model of this.placed.models()) this.dirty.add(model);
  }

  noteAdded(models: ReadonlyArray<PlacedModel>): void {
    this.heldConnections.clear();
    for (const model of models) {
      this.fresh.add(model);
      this.dirty.add(model);
      this.nearbyOf(model);
    }
  }

  noteWorld(models: ReadonlyArray<PlacedModel>): void {
    this.forgetStanding();
    this.onTrack.clear();
    this.overTrack.clear();
    this.dirty.clear();
    this.nearby.clear();
    this.metByTrack.clear();
    this.partnerOwed.clear();
    this.meetingsStale.clear();
    this.removedIds.clear();
    this.walked.clear();
    this.fresh.clear();
    this.rewritten.clear();
    this.uncheckedNeighbours.clear();
    this.standingChanged.length = 0;
    this.unsupportedIds.clear();
    this.heldByUnheldIds.clear();
    this.supportNodes.clear();
    this.reheld.clear();
    this.layout.supportEdit({ op: "supportClear" });
    this.matedPairs.clear();
    this.pairedIds.clear();
    for (const model of models) {
      this.fresh.add(model);
      this.dirty.add(model);
      this.meetingsCurrent.delete(model);
    }
  }

  noteSupportChanged(box: WorldBox): void {
    this.heldConnections.clear();
    this.placed.touching(this.withStudRise(box), this.near);
    for (const other of this.near) this.dirty.add(other);
  }

  noteTouching(box: WorldBox): void {
    this.placed.touching(box, this.near);
    for (const other of this.near) {
      this.meetingsStale.add(other);
      this.meetingsCurrent.delete(other);
    }
  }

  noteRemoved(models: ReadonlyArray<PlacedModel>): void {
    this.forgetStanding();
    for (const model of models) {
      this.forgetSupport(model);
      this.onTrack.delete(model);
      this.overTrack.delete(model);
      this.walked.delete(model.id);
      this.removedIds.add(model.id);
      this.forgetPairs(model);
      this.nearbyOf(model);
    }
  }

  noteChanged(removed: ReadonlyArray<PlacedModel>, added: ReadonlyArray<PlacedModel>): void {
    if (removed.length > 0 && added.length > 0) {
      const previous = new Map<PlacedModel["placement"], PlacedModel>();
      for (const model of removed) {
        if (this.unsupportedIds.has(model.id) || this.heldByUnheldIds.has(model.id))
          previous.set(model.placement, model);
      }
      for (const model of added) {
        const from = previous.get(model.placement);
        if (from === undefined || from.placeable !== model.placeable) continue;
        carry(this.unsupportedIds, from.id, model.id);
        carry(this.heldByUnheldIds, from.id, model.id);
        previous.delete(model.placement);
      }
    }
    this.noteRemoved(removed);
    this.noteAdded(added);
  }

  noteTrackLaid(box: WorldBox): void {
    this.forgetStanding();
    this.placed.touching(box, this.near);
    for (const other of this.near) {
      this.nearby.add(other);
      this.metByTrack.add(other);
    }
  }

  noteTrackChanged(): void {
    this.forgetStanding();
    for (const model of this.onTrack) this.dirty.add(model);
    for (const model of this.overTrack) {
      this.dirty.add(model);
      this.nearbyOf(model);
    }
  }

  noteShapesArrived(): void {
    for (const model of this.placed.models()) {
      if (model.facts[FACT_OVERLAP_SEGMENT] === MODEL_SEGMENT) this.dirty.add(model);
    }
  }

  noteReplaced(removed: ReadonlyArray<PlacedModel>, added: ReadonlyArray<PlacedModel>): void {
    this.heldConnections.clear();
    for (let i = 0; i < added.length; i++) {
      const from = removed[i];
      const to = added[i];
      if (!from || !to) continue;
      this.uncheckedNeighbours.delete(from);
      this.rereadSupport(from, to);
      this.forgetPairs(from);
      to.facts.set(from.facts);
      to.meetings = from.meetings;
      to.beside = from.beside;
      const stood = this.lastStood.get(from);
      if (stood !== undefined) this.lastStood.set(to, stood);
      if (this.onTrack.delete(from)) this.onTrack.add(to);
      if (this.overTrack.delete(from)) this.overTrack.add(to);
      this.dirty.add(to);
      this.meetingsCurrent.delete(to);
      this.nearbyOf(to);
      this.recheckNeighboursOf(to);
    }
  }

  private recheckNeighboursOf(model: PlacedModel): void {
    const id = this.placedIdOf(model);
    if (id === NOT_PLACED) {
      this.uncheckedNeighbours.delete(model);
      return;
    }
    let neighbours: Int32Array;
    try {
      neighbours = this.searched.recheckNeighbours(id);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.uncheckedNeighbours.add(model);
      return;
    }
    this.uncheckedNeighbours.delete(model);
    for (const neighbour of neighbours) {
      const other = this.searched.modelAt(neighbour);
      if (!other) continue;
      this.dirty.add(other);
      this.heldConnections.delete(neighbour);
      this.meetingsCurrent.delete(other);
      this.forgetPairs(other);
    }
  }

  noteRoads(report: RoadJoinReport, roadModels: ReadonlyArray<PlacedModel>): void {
    const cells = report.placementCells;
    for (let p = 0; p < roadModels.length; p++) {
      const model = roadModels[p];
      if (!model) continue;
      const at = p * PLACEMENT_CELL_INTS;
      const joined = cells[at + PLACEMENT_JOINED] ?? 0;
      const mismatched = cells[at + PLACEMENT_MISMATCHED] ?? 0;
      const facts = model.facts;
      if (facts[FACT_ROAD_JOINED] === joined && facts[FACT_ROAD_MISMATCHED] === mismatched)
        continue;
      facts[FACT_ROAD_JOINED] = joined;
      facts[FACT_ROAD_MISMATCHED] = mismatched;
      this.rewritten.add(model);
    }
  }

  defer(): void {
    this.deferred = true;
  }

  get isDeferred(): boolean {
    return this.deferred;
  }

  flush(out: PlacedModel[]): number {
    this.deferred = false;
    out.length = 0;
    this.keepStanding();
    this.trackBridges.forget();
    for (const model of this.uncheckedNeighbours) {
      if (this.placed.contains(model)) this.recheckNeighboursOf(model);
      else this.uncheckedNeighbours.delete(model);
    }
    if (this.heldAt !== this.layout.editorVersion) this.heldConnections.clear();
    for (const [model, owed] of this.owed) this.oweAgain(model, owed);
    this.owed.clear();
    this.holdOwed = false;
    try {
      this.holdAll();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.holdOwed = true;
      return 0;
    }
    for (const model of this.dirty) {
      if (!this.placed.contains(model)) continue;
      if (this.settled(model, "all", () => this.measure(model))) this.rewritten.add(model);
    }
    const rewalk = this.addedMayOverlap();
    for (const model of this.nearby) {
      if (this.dirty.has(model) || !this.placed.contains(model)) continue;
      const owed = this.besideFacts(model, rewalk);
      if (this.settled(model, owed, () => this.remeasureBeside(model, owed))) {
        this.rewritten.add(model);
      }
    }
    for (const model of this.meetingsStale) {
      if (this.dirty.has(model) || this.nearby.has(model) || !this.placed.contains(model)) continue;
      if (this.settled(model, "meetings", () => this.remeasureMeetings(model))) {
        this.rewritten.add(model);
      }
    }
    for (const model of this.rewritten) {
      if (!this.fresh.has(model) && this.placed.contains(model)) out.push(model);
    }
    this.settleSupport();
    this.dirty.clear();
    this.nearby.clear();
    this.metByTrack.clear();
    this.partnerOwed.clear();
    this.meetingsStale.clear();
    this.removedIds.clear();
    this.fresh.clear();
    this.rewritten.clear();
    if (this.owed.size === 0) this.forgetStanding();
    return out.length;
  }

  private forgetStanding(): void {
    this.standing.clear();
    this.heldConnections.clear();
  }

  private keepStanding(): void {
    const { generation, generationB } = this.layout;
    if (generation === this.standingA && generationB === this.standingB) return;
    this.forgetStanding();
    this.standingA = generation;
    this.standingB = generationB;
  }

  get owes(): boolean {
    return (
      this.deferred ||
      this.holdOwed ||
      this.owed.size > 0 ||
      this.uncheckedNeighbours.size > 0 ||
      this.reheld.size > 0 ||
      this.layout.supportOwed
    );
  }

  private oweAgain(model: PlacedModel, owed: OwedFacts): void {
    switch (owed) {
      case "all":
        this.dirty.add(model);
        return;
      case "partner":
        this.nearby.add(model);
        this.partnerOwed.add(model);
        return;
      case "track":
        this.nearby.add(model);
        this.metByTrack.add(model);
        return;
      case "beside":
        this.nearby.add(model);
        return;
      case "meetings":
        this.meetingsStale.add(model);
        return;
      default: {
        const unhandled: never = owed;
        throw new Error(`unhandled owed facts ${String(unhandled)}`);
      }
    }
  }

  private settled(model: PlacedModel, owed: OwedFacts, measure: () => boolean): boolean {
    this.attempted.set(model.facts);
    const { meetings, beside } = model;
    try {
      return measure();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      model.facts.set(this.attempted);
      model.meetings = meetings;
      model.beside = beside;
      this.owed.set(model, owed);
      return false;
    }
  }

  private withStudRise(box: WorldBox): WorldBox {
    const reach = this.studReach;
    const rise = this.tallestStudRise();
    reach.minX = box.minX;
    reach.maxX = box.maxX;
    reach.minZ = box.minZ;
    reach.maxZ = box.maxZ;
    reach.minY = box.minY - rise;
    reach.maxY = box.maxY + rise;
    return reach;
  }

  private tallestStudRise(): number {
    let rise = 0;
    for (const stud of this.catalog.studPrimitiveBoxes()) {
      const span = (stud[STUD_BOX_HIGH_Y] ?? 0) - (stud[STUD_BOX_LOW_Y] ?? 0);
      if (Number.isFinite(span) && span > rise) rise = span;
    }
    return Math.ceil(rise);
  }

  private nearbyOf(model: PlacedModel): void {
    this.placed.touching(this.withStudRise(model.box), this.near);
    for (const other of this.near) {
      this.nearby.add(other);
      this.meetingsCurrent.delete(other);
    }
  }

  private addedMayOverlap(): boolean {
    for (const model of this.fresh) {
      if (!this.walked.has(model.id)) return true;
      if (model.facts[FACT_OVERLAP_SEGMENT] !== NO_OVERLAP_PARTNER) return true;
    }
    return false;
  }

  private besideFacts(model: PlacedModel, rewalk: boolean): OwedFacts {
    if (rewalk || this.partnerOwed.has(model) || this.partnerRemoved(model.facts)) {
      return "partner";
    }
    return this.metByTrack.has(model) ? "track" : "beside";
  }

  private remeasureBeside(model: PlacedModel, owed: OwedFacts): boolean {
    if (!this.walked.has(model.id)) return this.measure(model);
    const id = this.measurableIdOf(model);
    if (id === NOT_PLACED) return this.measure(model);
    const changed =
      owed === "partner"
        ? this.writePartner(model, id)
        : owed === "track" && this.writeOverlap(model, id, modelPartner(model.facts));
    this.writeHeld(model, id);
    const reconnected = this.writeConnections(model, id);
    const met = this.refreshMeetings(model, id);
    return changed || reconnected || met;
  }

  private remeasureMeetings(model: PlacedModel): boolean {
    const id = this.measurableIdOf(model);
    if (!this.walked.has(model.id) || id === NOT_PLACED) return this.measure(model);
    return this.writeMeetings(model, id);
  }

  private writeConnections(model: PlacedModel, id: number): boolean {
    const facts = model.facts;
    const connections =
      model.carried === null ? 0 : (this.heldConnections.get(id) ?? this.search.connections(id));
    if (facts[FACT_CONNECTIONS] === connections) return false;
    facts[FACT_CONNECTIONS] = connections;
    return true;
  }

  private refreshMeetings(model: PlacedModel, id: number): boolean {
    if (this.meetingsCurrent.has(model)) return false;
    const met = this.writeMeetings(model, id);
    this.meetingsCurrent.add(model);
    return met;
  }

  private writeMeetings(model: PlacedModel, id: number): boolean {
    const { beside } = model;
    const meetings = this.meetingsOf(model, id);
    const stayed = sameMeetings(beside, model.beside);
    if (sameMeetings(model.meetings, meetings)) return !stayed;
    model.meetings = meetings;
    return true;
  }

  private meetingsOf(model: PlacedModel, id: number): Float64Array {
    model.beside = NOTHING_BESIDE;
    const footing = model.shape?.footing;
    if (!footing || footing.length === 0 || !this.stands(model, id)) return NO_MEETINGS;
    const met = this.met;
    const stretches = this.stretches;
    met.length = 0;
    const flush: [number, number][] = [];
    this.placed.touching(model.box, this.near);
    let waits = false;
    for (const other of this.near) {
      const theirs = other.shape?.footing;
      if (other === model || !theirs || theirs.length === 0) continue;
      stretches.length = 0;
      const [here, there] = [model.handle, other.handle];
      meetingStretches(footing, here.x, here.z, theirs, there.x, there.z, stretches);
      const ahead = stretches.length;
      meetingStretches(theirs, there.x, there.z, footing, here.x, here.z, stretches);
      const otherId = this.placedIdOf(other);
      if (stretches.length === 0 || otherId === NOT_PLACED) continue;
      let joined = 0;
      try {
        if (!this.stands(other, otherId)) continue;
        if (ahead > 0) joined = this.joined(model, id, other, otherId, this.near) ? 1 : 0;
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        waits = true;
        continue;
      }
      let sides = 0;
      for (let k = 0; k < stretches.length; k += MEETING_FLOATS) {
        sides |= flushSide(stretches[k + MEETING_AXIS] ?? 0, k < ahead ? 1 : -1);
      }
      flush.push([other.id, sides]);
      for (let k = 0; k < ahead; k += MEETING_FLOATS) {
        stretches[k + MEETING_JOINED] = joined;
        for (let f = 0; f < MEETING_FLOATS; f++) met.push(stretches[k + f] ?? 0);
      }
    }
    if (waits) throw LAYOUT_PENDING;
    if (flush.length > 0) {
      model.beside = Float64Array.from(flush.toSorted(([a], [b]) => a - b).flat());
    }
    return met.length === 0 ? NO_MEETINGS : Float64Array.from(sortedMeetings(met));
  }

  private joined(
    model: PlacedModel,
    id: number,
    other: PlacedModel,
    otherId: number,
    touchingModel: ReadonlyArray<PlacedModel>,
  ): boolean {
    if (this.mated(model, id, other, otherId)) return true;
    for (const bridge of touchingModel) {
      if (bridge === model || bridge === other || !boxesTouch(bridge.box, other.box)) continue;
      const bridgeId = this.placedIdOf(bridge);
      if (bridgeId === NOT_PLACED) continue;
      if (this.mated(bridge, bridgeId, model, id) && this.mated(bridge, bridgeId, other, otherId)) {
        return true;
      }
    }
    return this.trackBridges.bridge(id, model, otherId, other);
  }

  private mated(a: PlacedModel, aId: number, b: PlacedModel, bId: number): boolean {
    const cached = this.matedPairs.get(aId)?.get(bId);
    if (cached !== undefined) return cached;
    const mated = this.matedWhereBoxesMeet(a, aId, b, bId);
    this.pairsOf(a, aId).set(bId, mated);
    this.pairsOf(b, bId).set(aId, mated);
    return mated;
  }

  private pairsOf(model: PlacedModel, id: number): Map<number, boolean> {
    const known = this.matedPairs.get(id);
    if (known) return known;
    const pairs = new Map<number, boolean>();
    this.matedPairs.set(id, pairs);
    this.pairedIds.set(model.id, id);
    return pairs;
  }

  private forgetPairs(model: PlacedModel): void {
    const id = this.pairedIds.get(model.id);
    if (id === undefined) return;
    this.pairedIds.delete(model.id);
    for (const other of this.matedPairs.get(id)?.keys() ?? []) {
      this.matedPairs.get(other)?.delete(id);
    }
    this.matedPairs.delete(id);
  }

  private matedWhereBoxesMeet(a: PlacedModel, aId: number, b: PlacedModel, bId: number): boolean {
    const region = this.region;
    const pad = IDENTIFICATION_ACCEPTED_DEVIATION_LDU;
    region[REGION_MIN_X] = (Math.max(a.box.minX, b.box.minX) - pad) * SIXTEENTHS_PER_LDU;
    region[REGION_MIN_Y] = (Math.max(a.box.minY, b.box.minY) - pad) * SIXTEENTHS_PER_LDU;
    region[REGION_MIN_Z] = (Math.max(a.box.minZ, b.box.minZ) - pad) * SIXTEENTHS_PER_LDU;
    region[REGION_MAX_X] = (Math.min(a.box.maxX, b.box.maxX) + pad) * SIXTEENTHS_PER_LDU;
    region[REGION_MAX_Y] = (Math.min(a.box.maxY, b.box.maxY) + pad) * SIXTEENTHS_PER_LDU;
    region[REGION_MAX_Z] = (Math.min(a.box.maxZ, b.box.maxZ) + pad) * SIXTEENTHS_PER_LDU;
    const fromA = this.search.connectorCount(aId) <= this.search.connectorCount(bId);
    this.search.partnersReaching(fromA ? aId : bId, region, this.partners);
    return this.partners.has(fromA ? bId : aId);
  }

  private stands(model: PlacedModel, id: number): boolean {
    const known = this.standing.get(id);
    if (known !== undefined) return known;
    const standing = this.standingOut;
    const stands = this.search.standsOnTable(
      id,
      this.tableYPlates,
      this.track.tableCovered(model),
      standing,
    );
    if (standing.coveredSeen) this.overTrack.add(model);
    else this.overTrack.delete(model);
    this.standing.set(id, stands);
    const before = this.lastStood.get(model);
    if (before !== stands) this.lastStood.set(model, stands);
    if (before === !stands) this.standingChanged.push(model);
    return stands;
  }

  private partnerRemoved(facts: Int32Array): boolean {
    return (
      facts[FACT_OVERLAP_SEGMENT] === MODEL_SEGMENT &&
      this.removedIds.has(facts[FACT_OVERLAP_SOURCE] ?? NO_OVERLAP_PARTNER)
    );
  }

  private writePartner(model: PlacedModel, id: number): boolean {
    return this.writeOverlap(model, id, this.partnerOf(id));
  }

  private writeOverlap(model: PlacedModel, id: number, partner: number): boolean {
    const facts = model.facts;
    const onTrack = partner === NOT_PLACED ? this.trackOverlapOf(model, id) : null;
    if (onTrack === null) this.onTrack.delete(model);
    else this.onTrack.add(model);
    const segment =
      partner !== NOT_PLACED ? MODEL_SEGMENT : onTrack ? trackSegment(onTrack) : NO_OVERLAP_PARTNER;
    const source =
      partner !== NOT_PLACED ? partner : onTrack ? trackSource(onTrack) : NO_OVERLAP_PARTNER;
    if (facts[FACT_OVERLAP_SEGMENT] === segment && facts[FACT_OVERLAP_SOURCE] === source) {
      return false;
    }
    facts[FACT_OVERLAP_SEGMENT] = segment;
    facts[FACT_OVERLAP_SOURCE] = source;
    return true;
  }

  private holdAll(): void {
    this.queuedHeld.length = 0;
    for (const model of this.dirty) {
      if (this.placed.contains(model)) this.queuedHeld.push(model);
    }
    for (const model of this.nearby) {
      if (this.dirty.has(model) || !this.placed.contains(model)) continue;
      this.queuedHeld.push(model);
    }
    this.writeHeldAll();
    for (const model of this.standingChanged) this.noteTouching(model.box);
    this.standingChanged.length = 0;
  }

  private writeHeldAll(): void {
    let count = 0;
    if (this.asked.length < this.queuedHeld.length * 2) {
      this.asked = new Int32Array(this.queuedHeld.length * 4);
      this.answered = new Int32Array(this.queuedHeld.length * 2);
    }
    let pending = 0;
    for (let q = 0; q < this.queuedHeld.length; q++) {
      const model = this.queuedHeld[q];
      if (model === undefined) continue;
      try {
        const id = this.measurableIdOf(model);
        if (id === NOT_PLACED || this.heldConnections.has(id)) continue;
        const stands = this.stands(model, id);
        this.asked[count * 2] = id;
        this.asked[count * 2 + 1] = stands ? 1 : 0;
        this.supportNodes.set(model.id, id);
        count++;
      } catch (error) {
        if (!isLayoutPending(error) || ++pending >= 128) throw error;
      }
    }
    if (pending > 0) throw LAYOUT_PENDING;
    if (count === 0) return;
    if (this.layout.status.state !== "loaded") return;
    this.search.heldBy(this.asked, count, this.answered);
    this.heldAt = this.layout.editorVersion;
    for (let k = 0; k < count; k++) {
      this.heldConnections.set(this.asked[k * 2] ?? NOT_PLACED, this.answered[k] ?? 0);
    }
  }

  private writeHeld(model: PlacedModel, id: number): void {
    if (this.heldConnections.has(id)) return;
    this.queuedHeld.length = 0;
    this.queuedHeld.push(model);
    this.writeHeldAll();
  }

  private forgetSupport(model: PlacedModel): void {
    this.unsupportedIds.delete(model.id);
    this.heldByUnheldIds.delete(model.id);
    const node = this.supportNodes.get(model.id);
    if (node === undefined) return;
    this.supportNodes.delete(model.id);
    this.layout.supportEdit({ op: "supportRemove", node });
  }

  private rereadSupport(from: PlacedModel, to: PlacedModel): void {
    const node = this.supportNodes.get(from.id);
    if (node === undefined) return;
    this.supportNodes.delete(from.id);
    this.supportNodes.set(to.id, node);
    carry(this.unsupportedIds, from.id, to.id);
    carry(this.heldByUnheldIds, from.id, to.id);
    this.reheld.add(to);
    this.layout.supportEdit({ op: "supportReplace", node });
  }

  private settleSupport(): void {
    const settled = this.layout.settledSupport();
    if (settled) {
      for (const node of settled.reheld) {
        const model = this.searched.modelAt(node);
        if (model) this.reheld.add(model);
      }
      for (let n = 0; n < settled.settled.length; n += 2) {
        this.noteSupport(settled.settled[n] ?? 0, settled.settled[n + 1] ?? 0);
      }
    }
    if (this.reheld.size > 0) {
      this.queuedHeld.length = 0;
      for (const model of this.reheld) {
        if (this.placed.contains(model)) this.queuedHeld.push(model);
      }
      try {
        this.writeHeldAll();
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        return;
      }
      this.reheld.clear();
    }
    this.layout.settledSupport();
  }

  private readonly noteSupport = (node: number, support: number): void => {
    const model = this.searched.modelAt(node);
    if (!model) return;
    mark(this.unsupportedIds, model.id, support === SUPPORT_NOT_HELD);
    mark(this.heldByUnheldIds, model.id, support === SUPPORT_HELD_BY_UNHELD);
  };

  private measure(model: PlacedModel): boolean {
    const facts = model.facts;
    const before = this.before;
    before.set(facts);
    const id = this.measurableIdOf(model);
    const searchable = id !== NOT_PLACED;
    const unmapped = this.unmappedOf(model.placeable);
    const elements = this.elements?.(model.placeable) ?? null;
    const unmeasured = searchable && unmapped !== null && elements !== null ? 0 : FLAG_UNMEASURED;
    const skipped = model.placeable.skippedRoadParts > 0 ? FLAG_ROAD_PART_SKIPPED : 0;
    const holdUnknown =
      searchable && this.search.connectorCount(id) === 0 && !this.stands(model, id)
        ? FLAG_HOLD_UNKNOWN
        : 0;
    facts[FACT_FLAGS] = unmeasured | skipped | holdUnknown;
    let meetingsChanged = false;
    if (searchable) {
      this.walked.add(model.id);
      this.writePartner(model, id);
      this.writeHeld(model, id);
      this.writeConnections(model, id);
      meetingsChanged = this.refreshMeetings(model, id);
    } else {
      this.walked.delete(model.id);
      facts[FACT_OVERLAP_SEGMENT] = NO_OVERLAP_PARTNER;
      facts[FACT_OVERLAP_SOURCE] = NO_OVERLAP_PARTNER;
      facts[FACT_CONNECTIONS] = 0;
      this.forgetSupport(model);
      this.onTrack.delete(model);
      this.overTrack.delete(model);
      this.meetingsCurrent.delete(model);
      meetingsChanged = model.meetings !== NO_MEETINGS || model.beside !== NOTHING_BESIDE;
      model.meetings = NO_MEETINGS;
      model.beside = NOTHING_BESIDE;
    }
    facts[FACT_UNMAPPED_REBRICKABLE] = unmapped?.rebrickable ?? 0;
    facts[FACT_UNMAPPED_BRICKLINK] = unmapped?.bricklink ?? 0;
    facts[FACT_CUSTOM_PARTS] = this.customPartsOf(model.placeable);
    facts[FACT_NEVER_PRODUCED] = elements?.neverProduced ?? 0;
    facts[FACT_SET_DRAWN_NEVER_PRODUCED] = elements?.setDrawn ?? 0;
    facts[FACT_EXPLAINED_NEVER_PRODUCED] = elements?.explained ?? 0;
    facts[FACT_UNVERIFIABLE_ELEMENTS] = elements?.unverifiable ?? 0;
    for (let k = 0; k < FACT_STRIDE; k++) {
      if (facts[k] !== before[k]) return true;
    }
    return meetingsChanged;
  }

  private partnerOf(id: number): number {
    const owner = this.search.overlapOf(id);
    if (owner === NOT_PLACED) return NOT_PLACED;
    const partner = this.searched.modelAt(owner);
    if (!partner) throw new RangeError(`search owner ${owner} names no placed model`);
    return partner.id;
  }

  private trackOverlapOf(model: PlacedModel, id: number): TrackOverlap | null {
    const mated = new Set<PlacedModel>();
    let overlap = this.track.overlapOf(model, mated);
    while (overlap?.kind === "carried" && this.matesWith(model, id, overlap.carrier)) {
      mated.add(overlap.carrier);
      overlap = this.track.overlapOf(model, mated);
    }
    return overlap;
  }

  private matesWith(model: PlacedModel, id: number, other: PlacedModel): boolean {
    const otherId = this.placedIdOf(other);
    return otherId !== NOT_PLACED && this.mated(model, id, other, otherId);
  }

  private measurableIdOf(model: PlacedModel): number {
    const id = this.placedIdOf(model);
    if (id === NOT_PLACED) return NOT_PLACED;
    this.placed.touching(model.box, this.near);
    for (const other of this.near) {
      if (this.placedIdOf(other) === NOT_PLACED) return NOT_PLACED;
    }
    return id;
  }

  private placedIdOf(model: PlacedModel): number {
    const id = this.searched.idOf(model);
    return id !== undefined && this.search.has(id) ? id : NOT_PLACED;
  }

  private unmappedOf(placeable: Placeable): UnmappedParts | null {
    const crosswalk = this.crosswalk;
    if (!crosswalk) return null;
    const known = this.unmapped.get(placeable);
    if (known) return known;
    const lines = this.linesOf(placeable);
    const counted = {
      rebrickable: unmappedIn(lines, crosswalk, "rebrickable"),
      bricklink: unmappedIn(lines, crosswalk, "bricklink"),
    };
    this.unmapped.set(placeable, counted);
    return counted;
  }

  private customPartsOf(placeable: Placeable): number {
    const known = this.customParts.get(placeable);
    if (known !== undefined) return known;
    const assets = this.catalog.parts();
    const { parts } = placeable;
    let custom = 0;
    for (let i = 0; i < parts.count; i++) {
      const part = assets[parts.partIndex[i] ?? 0]?.id;
      if (part !== undefined && isCustomPartId(part)) custom++;
    }
    this.customParts.set(placeable, custom);
    return custom;
  }

  private linesOf(placeable: Placeable): BomLine[] {
    return placeableLines(placeable, this.catalog.parts(), this.catalog.colors());
  }
}
