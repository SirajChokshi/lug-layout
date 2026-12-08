import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import {
  RoadNetwork,
  type RoadEdgeSegment,
  type RoadJoinReport,
  type RoadPlacement,
  type RoadSurface,
  type RoadSurroundings,
} from "@brr/domain";
import type { PlacedModel } from "./placed-chunks.ts";
import {
  NearbyRoadNetwork,
  RoadIndex,
  cellExtent,
  placedRoadsOf,
  type CellExtent,
  type PlacedRoads,
} from "./road-snap.ts";

const CARRY_LDU = 64 * STUD_LDU;
const lowestRoadTops = new WeakMap<RoadSurface, number>();

function lowestRoadTopSixteenths(surface: RoadSurface): number {
  const known = lowestRoadTops.get(surface);
  if (known !== undefined) return known;
  let lowest = Number.POSITIVE_INFINITY;
  for (let cell = 0; cell < surface.road.length; cell++) {
    if (surface.road[cell] !== 0) lowest = Math.min(lowest, surface.topSixteenths[cell] ?? lowest);
  }
  lowestRoadTops.set(surface, lowest);
  return lowest;
}

function onOuterEdge(segment: RoadEdgeSegment, extent: CellExtent): boolean {
  switch (segment.side) {
    case "minX":
      return segment.line === extent.minX;
    case "maxX":
      return segment.line === extent.maxX;
    case "minZ":
      return segment.line === extent.minZ;
    case "maxZ":
      return segment.line === extent.maxZ;
    default: {
      const unhandled: never = segment.side;
      throw new Error(`unhandled side ${String(unhandled)}`);
    }
  }
}

export function roadPlacementOf(
  id: number,
  model: PlacedModel,
  surface: RoadSurface,
): RoadPlacement {
  const { handle } = model;
  return {
    id,
    x: handle.x,
    z: handle.z,
    yLdu: handle.yPlates * PLATE_LDU,
    rot: handle.rot,
    surface,
  };
}

function roadPlacementFor(model: PlacedModel): RoadPlacement {
  const surface = model.placeable.road;
  if (!surface) throw new Error(`model ${model.id} has no road surface`);
  return roadPlacementOf(model.id, model, surface);
}

function keptThenAdded(
  before: ReadonlyArray<PlacedModel>,
  after: ReadonlyArray<PlacedModel>,
  removed: ReadonlySet<number>,
): number {
  let b = 0;
  let a = 0;
  while (b < before.length) {
    const model = before[b++];
    if (!model || removed.has(model.id)) continue;
    if (after[a]?.id !== model.id) return -1;
    a++;
  }
  return a;
}

export class LiveRoads {
  private readonly network: RoadNetwork;
  private besideRoads: ReadonlySet<PlacedModel> = new Set();
  private readonly placementOf = new Map<number, RoadPlacement>();
  private readonly extentOf = new WeakMap<RoadPlacement, CellExtent>();
  private roadModels: ReadonlyArray<PlacedModel> = [];
  private livePlacements: ReadonlyArray<RoadPlacement> = [];
  private live: PlacedRoads;
  private latest: RoadJoinReport;

  constructor(surroundings: RoadSurroundings | null = null) {
    this.network = new RoadNetwork([], surroundings);
    this.live = placedRoadsOf(this.network, []);
    this.latest = this.network.report();
  }

  get models(): ReadonlyArray<PlacedModel> {
    return this.roadModels;
  }

  get placements(): ReadonlyArray<RoadPlacement> {
    return this.livePlacements;
  }

  get placedRoads(): PlacedRoads {
    return this.live;
  }

  get report(): RoadJoinReport {
    return this.latest;
  }

  refresh(roadModels: ReadonlyArray<PlacedModel>): void {
    const byId = new Map(roadModels.map((model) => [model.id, model]));
    const removed = new Set<number>();
    for (const model of this.roadModels) {
      const now = byId.get(model.id);
      if (now === undefined) {
        removed.add(model.id);
        this.placementOf.delete(model.id);
      } else if (now !== model) {
        this.placementOf.set(model.id, roadPlacementFor(now));
      }
    }
    const keptCount = keptThenAdded(this.roadModels, roadModels, removed);
    if (keptCount <= 0) {
      this.network.clear();
      for (const model of roadModels) this.network.add(this.placementFor(model));
    } else {
      for (const id of removed) this.network.remove(id);
      for (let i = keptCount; i < roadModels.length; i++) {
        const model = roadModels[i];
        if (model) this.network.add(this.placementFor(model));
      }
    }
    this.roadModels = roadModels;
    this.livePlacements = roadModels.map((model) => this.placementFor(model));
    this.live = placedRoadsOf(
      this.network,
      this.livePlacements,
      this.livePlacements.map((placement) => this.extentFor(placement)),
    );
    this.latest = this.network.report();
  }

  noteSurroundings(models: ReadonlyArray<PlacedModel>): boolean {
    const now = new Set<PlacedModel>();
    for (const model of models) if (model.placeable.road === null) now.add(model);
    let touched = false;
    for (const model of now) {
      if (this.besideRoads.has(model)) continue;
      this.touchAround(model);
      touched = true;
    }
    for (const model of this.besideRoads) {
      if (now.has(model)) continue;
      this.touchAround(model);
      touched = true;
    }
    this.besideRoads = now;
    return touched;
  }

  retally(): void {
    this.latest = this.network.report();
  }

  private touchAround({ box }: PlacedModel): void {
    this.network.touch(
      Math.floor(box.minX / STUD_LDU),
      Math.floor(box.minZ / STUD_LDU),
      Math.ceil(box.maxX / STUD_LDU) - 1,
      Math.ceil(box.maxZ / STUD_LDU) - 1,
    );
  }

  excluding(exempt: ReadonlySet<PlacedModel>): PlacedRoads {
    if (!this.roadModels.some((model) => exempt.has(model))) return this.live;
    const placements: RoadPlacement[] = [];
    const extents: CellExtent[] = [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    let largestSide = 0;
    for (const model of this.roadModels) {
      const placement = this.placementFor(model);
      const extent = this.extentFor(placement);
      if (!exempt.has(model)) {
        placements.push(placement);
        extents.push(extent);
        continue;
      }
      minX = Math.min(minX, placement.x);
      maxX = Math.max(maxX, placement.x);
      minZ = Math.min(minZ, placement.z);
      maxZ = Math.max(maxZ, placement.z);
      largestSide = Math.max(largestSide, extent.maxX - extent.minX, extent.maxZ - extent.minZ);
    }
    const originSpan = Math.max(maxX - minX, maxZ - minZ);
    const index = RoadIndex.of(extents);
    const margin = originSpan + largestSide + CARRY_LDU;
    return {
      network: new NearbyRoadNetwork(placements, extents, index, margin),
      placements,
      extents,
      index,
    };
  }

  endsItsRoad(segment: RoadEdgeSegment): boolean {
    const model = this.modelOf(segment.placement);
    if (!model) return false;
    const placement = this.placementFor(model);
    const lowest = lowestRoadTopSixteenths(placement.surface) / SIXTEENTHS_PER_LDU + placement.yLdu;
    return segment.topLdu === lowest && onOuterEdge(segment, this.extentFor(placement));
  }

  modelOf(id: number): PlacedModel | undefined {
    const rank = this.rankOf(id);
    return rank < 0 ? undefined : this.roadModels[rank];
  }

  rankOf(id: number): number {
    let low = 0;
    let high = this.roadModels.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const at = this.roadModels[mid]?.id ?? 0;
      if (at === id) return mid;
      if (at < id) low = mid + 1;
      else high = mid - 1;
    }
    return -1;
  }

  reportByRank(): RoadJoinReport {
    const report = this.latest;
    const rankOf = (id: number): number => this.rankOf(id);
    return {
      ...report,
      overlaps: report.overlaps.map(([a, b]) => [rankOf(a), rankOf(b)] as const),
      segments: report.segments.map((segment): RoadEdgeSegment => ({
        ...segment,
        placement: rankOf(segment.placement),
      })),
    };
  }

  private placementFor(model: PlacedModel): RoadPlacement {
    let placement = this.placementOf.get(model.id);
    if (!placement) {
      placement = roadPlacementFor(model);
      this.placementOf.set(model.id, placement);
    }
    return placement;
  }

  private extentFor(placement: RoadPlacement): CellExtent {
    let extent = this.extentOf.get(placement);
    if (!extent) {
      extent = cellExtent(placement);
      this.extentOf.set(placement, extent);
    }
    return extent;
  }
}
