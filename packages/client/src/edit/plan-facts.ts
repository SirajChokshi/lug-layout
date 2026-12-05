import { isCustomPartId } from "@brr/schema/bundle";
import {
  FACT_CONNECTIONS,
  FACT_CUSTOM_PARTS,
  FACT_FLAGS,
  FACT_OVERLAP_SEGMENT,
  FACT_OVERLAP_SOURCE,
  FACT_ROAD_JOINED,
  FACT_ROAD_MISMATCHED,
  FACT_STRIDE,
  FACT_UNMAPPED_BRICKLINK,
  FACT_UNMAPPED_REBRICKABLE,
  FLAG_UNMEASURED,
  MEETING_AXIS,
  MEETING_FLOATS,
  MEETING_FROM,
  MEETING_JOINED,
  MEETING_LINE,
  MEETING_TO,
  MODEL_SEGMENT,
  NO_MEETINGS,
  REGION_FLOATS,
  REGION_MAX_X,
  REGION_MAX_Y,
  REGION_MAX_Z,
  REGION_MIN_X,
  REGION_MIN_Y,
  REGION_MIN_Z,
  NO_OVERLAP_PARTNER,
  NO_PARTNER,
  PLACEMENT_CELL_INTS,
  PLACEMENT_JOINED,
  PLACEMENT_MISMATCHED,
  TRACK_SEGMENT,
  meetingStretches,
  sameMeetings,
  toCatalog,
  type BomLine,
  type CatalogSystem,
  type Crosswalk,
  type PlacementKey,
  type RoadJoinReport,
} from "@brr/domain";
import { IDENTIFICATION_ACCEPTED_DEVIATION_LDU, SIXTEENTHS_PER_LDU } from "@brr/math";
import type { WorldBox } from "@brr/render";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { IPlacementSearch, TableCellCovered } from "../connect/placement-search.ts";
import type { Placeable } from "./placeable.ts";
import { placeableLines } from "./placeable-lines.ts";
import type { PlacedChunks, PlacedModel } from "./placed-chunks.ts";
import type { TrackBridges } from "./track-bridges.ts";

const NOT_PLACED = -1;
const NOT_MATED = 0;
const PAIR_MATED = 1;
const PAIR_HELD_BY = 2;
const PAIR_HOLDS = 4;

export type TrackOverlap =
  | { readonly kind: "laid"; readonly piece: number }
  | { readonly kind: "carried"; readonly carrier: PlacedModel };

export interface PlanTrackFacts {
  overlapOf(model: PlacedModel, mated: ReadonlySet<PlacedModel>): TrackOverlap | null;
  tableCovered(model: PlacedModel): TableCellCovered;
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

export class PlanFacts {
  private readonly dirty = new Set<PlacedModel>();
  private readonly nearby = new Set<PlacedModel>();
  private readonly meetingsStale = new Set<PlacedModel>();
  private readonly removedIds = new Set<number>();
  private readonly walked = new Set<number>();
  private readonly fresh = new Set<PlacedModel>();
  private readonly rewritten = new Set<PlacedModel>();
  private readonly unsupportedIds = new Set<number>();
  private readonly heldByUnheldIds = new Set<number>();
  private readonly anchored = new Set<number>();
  private readonly holdsChanged = new Set<number>();
  private readonly reheld = new Set<PlacedModel>();
  private readonly holders = new Set<number>();
  private readonly joinedIds = new Set<number>();
  private readonly heldIds = new Set<number>();
  private readonly pendingIds: number[] = [];
  private readonly onTrack = new Set<PlacedModel>();
  private readonly overTrack = new Set<PlacedModel>();
  private coverage: TableCellCovered = () => false;
  private coveredSeen = false;
  private readonly seenCovered: TableCellCovered = (cellX, cellZ) => {
    const covered = this.coverage(cellX, cellZ);
    if (covered) this.coveredSeen = true;
    return covered;
  };
  private readonly near: PlacedModel[] = [];
  private readonly before = new Int32Array(FACT_STRIDE);
  private readonly standing = new Map<number, boolean>();
  private readonly region = new Float64Array(REGION_FLOATS);
  private readonly matedPairs = new Map<number, Map<number, number>>();
  private readonly pairedIds = new Map<number, number>();
  private readonly meetingsCurrent = new WeakSet<PlacedModel>();
  private readonly partners = new Set<number>();
  private readonly met: number[] = [];
  private readonly stretches: number[] = [];
  private unmapped = new WeakMap<Placeable, UnmappedParts>();
  private readonly customParts = new WeakMap<Placeable, number>();
  private crosswalk: Crosswalk | null = null;

  constructor(
    private readonly placed: PlacedChunks,
    private readonly search: IPlacementSearch,
    private readonly searched: SearchedModels,
    private readonly catalog: IPlaceableCatalog,
    private readonly tableYPlates: number,
    private readonly track: PlanTrackFacts,
    private readonly trackBridges: TrackBridges,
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
    this.crosswalk = crosswalk;
    this.unmapped = new WeakMap();
    for (const model of this.placed.models()) this.dirty.add(model);
  }

  noteAdded(models: ReadonlyArray<PlacedModel>): void {
    for (const model of models) {
      this.fresh.add(model);
      this.dirty.add(model);
      this.nearbyOf(model);
    }
  }

  noteWorld(models: ReadonlyArray<PlacedModel>): void {
    this.onTrack.clear();
    this.overTrack.clear();
    this.dirty.clear();
    this.nearby.clear();
    this.meetingsStale.clear();
    this.removedIds.clear();
    this.walked.clear();
    this.fresh.clear();
    this.rewritten.clear();
    this.unsupportedIds.clear();
    this.heldByUnheldIds.clear();
    this.anchored.clear();
    this.holdsChanged.clear();
    this.reheld.clear();
    this.matedPairs.clear();
    this.pairedIds.clear();
    for (const model of models) {
      this.fresh.add(model);
      this.dirty.add(model);
      this.meetingsCurrent.delete(model);
    }
  }

  noteTouching(box: WorldBox): void {
    this.placed.touching(box, this.near);
    for (const other of this.near) {
      this.meetingsStale.add(other);
      this.meetingsCurrent.delete(other);
    }
  }

  noteRemoved(models: ReadonlyArray<PlacedModel>): void {
    for (const model of models) {
      this.unsupportedIds.delete(model.id);
      this.onTrack.delete(model);
      this.overTrack.delete(model);
      this.walked.delete(model.id);
      this.removedIds.add(model.id);
      this.forgetHolds(model.id);
      this.forgetPairs(model);
      this.nearbyOf(model);
    }
  }

  noteTrackChanged(): void {
    for (const model of this.onTrack) this.dirty.add(model);
    for (const model of this.overTrack) {
      this.dirty.add(model);
      this.nearbyOf(model);
    }
  }

  noteReplaced(removed: ReadonlyArray<PlacedModel>, added: ReadonlyArray<PlacedModel>): void {
    for (let i = 0; i < added.length; i++) {
      const from = removed[i];
      const to = added[i];
      if (!from || !to) continue;
      this.reheld.add(to);
      this.forEachHoldPartner(from.id, PAIR_HOLDS, (holdee) => this.reheld.add(holdee));
      this.forgetPairs(from);
      to.facts.set(from.facts);
      to.meetings = from.meetings;
      if (this.onTrack.delete(from)) this.onTrack.add(to);
      if (this.overTrack.delete(from)) this.overTrack.add(to);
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

  flush(out: PlacedModel[]): number {
    out.length = 0;
    this.standing.clear();
    this.trackBridges.forget();
    for (const model of this.dirty) {
      if (this.placed.contains(model) && this.measure(model)) this.rewritten.add(model);
    }
    const rewalk = this.addedMayOverlap();
    for (const model of this.nearby) {
      if (this.dirty.has(model) || !this.placed.contains(model)) continue;
      if (this.remeasureBeside(model, rewalk)) this.rewritten.add(model);
    }
    for (const model of this.meetingsStale) {
      if (this.dirty.has(model) || this.nearby.has(model) || !this.placed.contains(model)) continue;
      if (this.remeasureMeetings(model)) this.rewritten.add(model);
    }
    for (const model of this.rewritten) {
      if (!this.fresh.has(model) && this.placed.contains(model)) out.push(model);
    }
    this.readReheld();
    this.settleHolds();
    this.dirty.clear();
    this.nearby.clear();
    this.meetingsStale.clear();
    this.removedIds.clear();
    this.fresh.clear();
    this.rewritten.clear();
    return out.length;
  }

  private dirtyAround(model: PlacedModel): void {
    this.dirty.add(model);
    this.placed.touching(model.box, this.near);
    for (const other of this.near) this.dirty.add(other);
  }

  private nearbyOf(model: PlacedModel): void {
    this.placed.touching(model.box, this.near);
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

  private remeasureBeside(model: PlacedModel, rewalk: boolean): boolean {
    if (!this.walked.has(model.id)) return this.measure(model);
    const id = this.measurableIdOf(model);
    if (id === NOT_PLACED) return this.measure(model);
    const changed =
      rewalk || this.partnerRemoved(model.facts) ? this.writePartner(model, id) : false;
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
    const connections = model.carried === null ? 0 : this.search.connections(id);
    if (facts[FACT_CONNECTIONS] === connections) return false;
    facts[FACT_CONNECTIONS] = connections;
    return true;
  }

  private refreshMeetings(model: PlacedModel, id: number): boolean {
    if (this.meetingsCurrent.has(model)) return false;
    this.meetingsCurrent.add(model);
    return this.writeMeetings(model, id);
  }

  private writeMeetings(model: PlacedModel, id: number): boolean {
    const meetings = this.meetingsOf(model, id);
    if (sameMeetings(model.meetings, meetings)) return false;
    model.meetings = meetings;
    return true;
  }

  private meetingsOf(model: PlacedModel, id: number): Float64Array {
    const footing = model.shape?.footing;
    if (!footing || footing.length === 0 || !this.stands(model, id)) return NO_MEETINGS;
    const met = this.met;
    const stretches = this.stretches;
    met.length = 0;
    this.placed.touching(model.box, this.near);
    for (const other of this.near) {
      const theirs = other.shape?.footing;
      if (other === model || !theirs || theirs.length === 0) continue;
      stretches.length = 0;
      meetingStretches(
        footing,
        model.handle.x,
        model.handle.z,
        theirs,
        other.handle.x,
        other.handle.z,
        stretches,
      );
      const otherId = this.placedIdOf(other);
      if (stretches.length === 0 || otherId === NOT_PLACED || !this.stands(other, otherId)) {
        continue;
      }
      const joined = this.joined(model, id, other, otherId, this.near) ? 1 : 0;
      for (let k = 0; k < stretches.length; k += MEETING_FLOATS) {
        stretches[k + MEETING_JOINED] = joined;
        for (let f = 0; f < MEETING_FLOATS; f++) met.push(stretches[k + f] ?? 0);
      }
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
    if (cached !== undefined) return (cached & PAIR_MATED) !== 0;
    const mated = this.matedWhereBoxesMeet(a, aId, b, bId);
    const pair = mated ? PAIR_MATED : NOT_MATED;
    this.pairsOf(a, aId).set(bId, pair);
    this.pairsOf(b, bId).set(aId, pair);
    return mated;
  }

  private pairsOf(model: PlacedModel, id: number): Map<number, number> {
    const known = this.matedPairs.get(id);
    if (known) return known;
    const pairs = new Map<number, number>();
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
    this.coverage = this.track.tableCovered(model);
    this.coveredSeen = false;
    const stands = this.search.standsOnTable(id, this.tableYPlates, this.seenCovered);
    if (this.coveredSeen) this.overTrack.add(model);
    else this.overTrack.delete(model);
    this.standing.set(id, stands);
    return stands;
  }

  private partnerRemoved(facts: Int32Array): boolean {
    return (
      facts[FACT_OVERLAP_SEGMENT] === MODEL_SEGMENT &&
      this.removedIds.has(facts[FACT_OVERLAP_SOURCE] ?? NO_OVERLAP_PARTNER)
    );
  }

  private writePartner(model: PlacedModel, id: number): boolean {
    const facts = model.facts;
    const partner = this.partnerOf(id);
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

  private writeHeld(model: PlacedModel, id: number): void {
    const anchored = this.stands(model, id) || this.readHolders(model, id);
    mark(this.anchored, model.id, anchored);
    this.holdsChanged.add(model.id);
  }

  private readHolders(model: PlacedModel, id: number): boolean {
    const holders = this.holders;
    this.search.holdingMates(id, holders);
    const known = this.matedPairs.get(id);
    if (known) {
      for (const [other, pair] of known) {
        if ((pair & PAIR_HELD_BY) !== 0 && !holders.has(other)) this.forgetPair(id, other);
      }
    }
    let unnamed = false;
    for (const holder of holders) {
      const holding = holder === NO_PARTNER ? undefined : this.searched.modelAt(holder);
      if (holding === undefined) unnamed = true;
      else this.noteHolds(holding, holder, model, id);
    }
    return unnamed;
  }

  private noteHolds(holding: PlacedModel, holder: number, held: PlacedModel, id: number): void {
    const mine = this.pairsOf(held, id);
    mine.set(holder, (mine.get(holder) ?? NOT_MATED) | PAIR_MATED | PAIR_HELD_BY);
    const theirs = this.pairsOf(holding, holder);
    theirs.set(id, (theirs.get(id) ?? NOT_MATED) | PAIR_MATED | PAIR_HOLDS);
  }

  private forgetPair(a: number, b: number): void {
    this.matedPairs.get(a)?.delete(b);
    this.matedPairs.get(b)?.delete(a);
  }

  private forgetHolds(node: number): void {
    this.heldByUnheldIds.delete(node);
    this.anchored.delete(node);
    this.forEachHoldPartner(node, PAIR_HOLDS, (holdee) => this.holdsChanged.add(holdee.id));
  }

  private readReheld(): void {
    for (const model of this.reheld) {
      if (!this.walked.has(model.id) || !this.placed.contains(model)) continue;
      const id = this.measurableIdOf(model);
      if (id !== NOT_PLACED) this.writeHeld(model, id);
    }
    this.reheld.clear();
  }

  private settleHolds(): void {
    if (this.holdsChanged.size === 0) return;
    const joined = this.joinedIds;
    const held = this.heldIds;
    const pending = this.pendingIds;
    joined.clear();
    held.clear();
    pending.length = 0;
    for (const node of this.holdsChanged) pending.push(node);
    this.holdsChanged.clear();
    const push = (partner: PlacedModel): void => {
      pending.push(partner.id);
    };
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (joined.has(node) || !this.walked.has(node)) continue;
      joined.add(node);
      this.forEachHoldPartner(node, PAIR_HELD_BY | PAIR_HOLDS, push);
    }
    for (const node of joined) {
      if (!this.anchored.has(node) && !this.heldFromOutside(node)) continue;
      held.add(node);
      pending.push(node);
    }
    const reach = (holdee: PlacedModel): void => {
      if (!joined.has(holdee.id) || held.has(holdee.id)) return;
      held.add(holdee.id);
      pending.push(holdee.id);
    };
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      this.forEachHoldPartner(node, PAIR_HOLDS, reach);
    }
    for (const node of joined) {
      const unheld = !held.has(node);
      const holders = this.hasHolders(node);
      mark(this.unsupportedIds, node, unheld && !holders);
      mark(this.heldByUnheldIds, node, unheld && holders);
    }
  }

  private pairsOfModel(node: number): ReadonlyMap<number, number> | undefined {
    const id = this.pairedIds.get(node);
    return id === undefined ? undefined : this.matedPairs.get(id);
  }

  private forEachHoldPartner(
    node: number,
    relation: number,
    visit: (partner: PlacedModel) => void,
  ): void {
    const pairs = this.pairsOfModel(node);
    if (!pairs) return;
    for (const [other, pair] of pairs) {
      if ((pair & relation) === 0) continue;
      const partner = this.searched.modelAt(other);
      if (partner) visit(partner);
    }
  }

  private hasHolders(node: number): boolean {
    const pairs = this.pairsOfModel(node);
    if (!pairs) return false;
    for (const pair of pairs.values()) {
      if ((pair & PAIR_HELD_BY) !== 0) return true;
    }
    return false;
  }

  private heldFromOutside(node: number): boolean {
    const pairs = this.pairsOfModel(node);
    if (!pairs) return false;
    for (const [other, pair] of pairs) {
      if ((pair & PAIR_HELD_BY) === 0) continue;
      const holder = this.searched.modelAt(other);
      if (!holder || !this.walked.has(holder.id)) return true;
    }
    return false;
  }

  private measure(model: PlacedModel): boolean {
    const facts = model.facts;
    const before = this.before;
    before.set(facts);
    const id = this.measurableIdOf(model);
    const searchable = id !== NOT_PLACED;
    const unmapped = this.unmappedOf(model.placeable);
    facts[FACT_FLAGS] = searchable && unmapped !== null ? 0 : FLAG_UNMEASURED;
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
      this.unsupportedIds.delete(model.id);
      this.forgetHolds(model.id);
      this.onTrack.delete(model);
      this.overTrack.delete(model);
      this.meetingsCurrent.delete(model);
      meetingsChanged = model.meetings !== NO_MEETINGS;
      model.meetings = NO_MEETINGS;
    }
    facts[FACT_UNMAPPED_REBRICKABLE] = unmapped?.rebrickable ?? 0;
    facts[FACT_UNMAPPED_BRICKLINK] = unmapped?.bricklink ?? 0;
    facts[FACT_CUSTOM_PARTS] = this.customPartsOf(model.placeable);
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
