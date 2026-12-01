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
  MODEL_SEGMENT,
  NO_OVERLAP_PARTNER,
  NO_PARTNER,
  PLACEMENT_CELL_INTS,
  PLACEMENT_JOINED,
  PLACEMENT_MISMATCHED,
  toCatalog,
  type BomLine,
  type CatalogSystem,
  type Crosswalk,
  type PlacementKey,
  type RoadJoinReport,
} from "@brr/domain";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { IPlacementSearch } from "../connect/placement-search.ts";
import type { Placeable } from "./placeable.ts";
import type { PlacedChunks, PlacedModel } from "./placed-chunks.ts";

const NOT_PLACED = -1;
const UNKNOWN_HOLDER = -1;
const NO_HOLDERS: ReadonlyArray<number> = [];

export interface SearchedModels {
  idOf(model: PlacedModel): number | undefined;
  modelAt(id: number): PlacedModel | undefined;
}

interface UnmappedParts {
  readonly rebrickable: number;
  readonly bricklink: number;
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

export class PlanFacts {
  private readonly dirty = new Set<PlacedModel>();
  private readonly nearby = new Set<PlacedModel>();
  private readonly removedIds = new Set<number>();
  private readonly walked = new Set<number>();
  private readonly fresh = new Set<PlacedModel>();
  private readonly rewritten = new Set<PlacedModel>();
  private readonly unsupportedIds = new Set<number>();
  private readonly heldByUnheldIds = new Set<number>();
  private readonly holdersOf = new Map<number, ReadonlyArray<number>>();
  private readonly holdeesOf = new Map<number, Set<number>>();
  private readonly grounded = new Set<number>();
  private readonly holdsChanged = new Set<number>();
  private readonly near: PlacedModel[] = [];
  private readonly before = new Int32Array(FACT_STRIDE);
  private unmapped = new WeakMap<Placeable, UnmappedParts>();
  private readonly customParts = new WeakMap<Placeable, number>();
  private crosswalk: Crosswalk | null = null;

  constructor(
    private readonly placed: PlacedChunks,
    private readonly search: IPlacementSearch,
    private readonly searched: SearchedModels,
    private readonly catalog: IPlaceableCatalog,
    private readonly tableYPlates: number,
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
    this.dirty.clear();
    this.nearby.clear();
    this.removedIds.clear();
    this.walked.clear();
    this.fresh.clear();
    this.rewritten.clear();
    this.unsupportedIds.clear();
    this.heldByUnheldIds.clear();
    this.holdersOf.clear();
    this.holdeesOf.clear();
    this.grounded.clear();
    this.holdsChanged.clear();
    for (const model of models) {
      this.fresh.add(model);
      this.dirty.add(model);
    }
  }

  noteRemoved(models: ReadonlyArray<PlacedModel>): void {
    for (const model of models) {
      this.unsupportedIds.delete(model.id);
      this.heldByUnheldIds.delete(model.id);
      this.walked.delete(model.id);
      this.forgetHolds(model.id);
      this.removedIds.add(model.id);
      this.nearbyOf(model);
    }
  }

  noteReplaced(removed: ReadonlyArray<PlacedModel>, added: ReadonlyArray<PlacedModel>): void {
    for (let i = 0; i < added.length; i++) {
      const from = removed[i];
      const to = added[i];
      if (from && to) to.facts.set(from.facts);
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
    for (const model of this.dirty) {
      if (this.placed.contains(model) && this.measure(model)) this.rewritten.add(model);
    }
    const rewalk = this.addedMayOverlap();
    for (const model of this.nearby) {
      if (this.dirty.has(model) || !this.placed.contains(model)) continue;
      if (this.remeasureBeside(model, rewalk)) this.rewritten.add(model);
    }
    for (const model of this.rewritten) {
      if (!this.fresh.has(model) && this.placed.contains(model)) out.push(model);
    }
    this.settleHolds();
    this.dirty.clear();
    this.nearby.clear();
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
    for (const other of this.near) this.nearby.add(other);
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
    return changed || reconnected;
  }

  private writeConnections(model: PlacedModel, id: number): boolean {
    const facts = model.facts;
    const connections = model.carried === null ? 0 : this.search.connections(id);
    if (facts[FACT_CONNECTIONS] === connections) return false;
    facts[FACT_CONNECTIONS] = connections;
    return true;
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
    const segment = partner === NOT_PLACED ? NO_OVERLAP_PARTNER : MODEL_SEGMENT;
    const source = partner === NOT_PLACED ? NO_OVERLAP_PARTNER : partner;
    if (facts[FACT_OVERLAP_SEGMENT] === segment && facts[FACT_OVERLAP_SOURCE] === source) {
      return false;
    }
    facts[FACT_OVERLAP_SEGMENT] = segment;
    facts[FACT_OVERLAP_SOURCE] = source;
    return true;
  }

  private writeHeld(model: PlacedModel, id: number): void {
    const standing = this.search.standsOnTable(id, this.tableYPlates);
    if (standing) this.grounded.add(model.id);
    else this.grounded.delete(model.id);
    this.setHolders(model.id, standing ? NO_HOLDERS : this.holderModels(id));
  }

  private holderModels(id: number): ReadonlyArray<number> {
    return this.search
      .holders(id)
      .map((holder) =>
        holder === NO_PARTNER
          ? UNKNOWN_HOLDER
          : (this.searched.modelAt(holder)?.id ?? UNKNOWN_HOLDER),
      );
  }

  private setHolders(node: number, holders: ReadonlyArray<number>): void {
    for (const holder of this.holdersOf.get(node) ?? NO_HOLDERS) {
      this.holdeesOf.get(holder)?.delete(node);
    }
    if (holders.length === 0) this.holdersOf.delete(node);
    else this.holdersOf.set(node, holders);
    for (const holder of holders) {
      if (holder === UNKNOWN_HOLDER) continue;
      const holdees = this.holdeesOf.get(holder) ?? new Set<number>();
      holdees.add(node);
      this.holdeesOf.set(holder, holdees);
    }
    this.holdsChanged.add(node);
  }

  private forgetHolds(node: number): void {
    this.setHolders(node, NO_HOLDERS);
    this.grounded.delete(node);
    for (const holdee of this.holdeesOf.get(node) ?? []) this.holdsChanged.add(holdee);
    this.holdeesOf.delete(node);
  }

  private settleHolds(): void {
    if (this.holdsChanged.size === 0) return;
    const joined = new Set<number>();
    const pending = [...this.holdsChanged];
    this.holdsChanged.clear();
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (joined.has(node) || !this.walked.has(node)) continue;
      joined.add(node);
      for (const holder of this.holdersOf.get(node) ?? NO_HOLDERS) pending.push(holder);
      for (const holdee of this.holdeesOf.get(node) ?? []) pending.push(holdee);
    }
    const held = new Set<number>();
    for (const node of joined) {
      if (this.grounded.has(node) || this.heldFromOutside(node)) {
        held.add(node);
        pending.push(node);
      }
    }
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      for (const holdee of this.holdeesOf.get(node) ?? []) {
        if (!joined.has(holdee) || held.has(holdee)) continue;
        held.add(holdee);
        pending.push(holdee);
      }
    }
    for (const node of joined) {
      const unheld = !held.has(node);
      const holders = this.holdersOf.has(node);
      this.mark(this.unsupportedIds, node, unheld && !holders);
      this.mark(this.heldByUnheldIds, node, unheld && holders);
    }
  }

  private mark(ids: Set<number>, node: number, member: boolean): void {
    if (member) ids.add(node);
    else ids.delete(node);
  }

  private heldFromOutside(node: number): boolean {
    return (this.holdersOf.get(node) ?? NO_HOLDERS).some(
      (holder) => holder === UNKNOWN_HOLDER || !this.walked.has(holder),
    );
  }

  private measure(model: PlacedModel): boolean {
    const facts = model.facts;
    const before = this.before;
    before.set(facts);
    const id = this.measurableIdOf(model);
    const searchable = id !== NOT_PLACED;
    const unmapped = this.unmappedOf(model.placeable);
    facts[FACT_FLAGS] = searchable && unmapped !== null ? 0 : FLAG_UNMEASURED;
    if (searchable) {
      this.walked.add(model.id);
      this.writePartner(model, id);
      this.writeHeld(model, id);
      this.writeConnections(model, id);
    } else {
      this.walked.delete(model.id);
      facts[FACT_OVERLAP_SEGMENT] = NO_OVERLAP_PARTNER;
      facts[FACT_OVERLAP_SOURCE] = NO_OVERLAP_PARTNER;
      facts[FACT_CONNECTIONS] = 0;
      this.unsupportedIds.delete(model.id);
      this.heldByUnheldIds.delete(model.id);
      this.forgetHolds(model.id);
    }
    facts[FACT_UNMAPPED_REBRICKABLE] = unmapped?.rebrickable ?? 0;
    facts[FACT_UNMAPPED_BRICKLINK] = unmapped?.bricklink ?? 0;
    facts[FACT_CUSTOM_PARTS] = this.customPartsOf(model.placeable);
    for (let k = 0; k < FACT_STRIDE; k++) {
      if (facts[k] !== before[k]) return true;
    }
    return false;
  }

  private partnerOf(id: number): number {
    const owner = this.search.overlapOf(id);
    if (owner === NOT_PLACED) return NOT_PLACED;
    const partner = this.searched.modelAt(owner);
    if (!partner) throw new RangeError(`search owner ${owner} names no placed model`);
    return partner.id;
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
    const assets = this.catalog.parts();
    const colors = this.catalog.colors();
    const { parts } = placeable;
    const lines = new Map<string, BomLine>();
    for (let i = 0; i < parts.count; i++) {
      const partIndex = parts.partIndex[i] ?? 0;
      const part = assets[partIndex]?.id;
      if (part === undefined)
        throw new RangeError(`part index ${partIndex} is not in the part table`);
      const ldrawColor = colors.codeAt(parts.colorIndex[i] ?? 0);
      const key = `${part}\u0000${ldrawColor}`;
      lines.set(key, { part, ldrawColor, quantity: (lines.get(key)?.quantity ?? 0) + 1 });
    }
    return [...lines.values()];
  }
}
