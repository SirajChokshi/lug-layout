import { PLATE_LDU, STUD_LDU } from "@brr/math";
import type { RoadEdgeSegment, RoadJoinReport, RoadPlacement, RoadSurface } from "@brr/domain";
import type { PlacedModel } from "./placed-chunks.ts";
import { PlacedRoads, type RoadWorldOf } from "../layout/kernel-roads.ts";

const CARRY_LDU = 64 * STUD_LDU;

const NO_REPORT: RoadJoinReport = {
  placements: 0,
  joinedCells: 0,
  openCells: 0,
  flushCells: 0,
  mismatchedCells: 0,
  placementCells: new Int32Array(0),
  overlaps: [],
  segments: [],
  endedSegments: new Uint8Array(0),
};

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
  private besideRoads: ReadonlySet<PlacedModel> = new Set();
  private readonly placementOf = new Map<number, RoadPlacement>();
  private roadModels: ReadonlyArray<PlacedModel> = [];
  private livePlacements: ReadonlyArray<RoadPlacement> = [];
  private live: PlacedRoads;
  private latest: RoadJoinReport = NO_REPORT;

  constructor(private readonly worldOf: RoadWorldOf) {
    this.live = PlacedRoads.live(worldOf);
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
    const world = this.worldOf();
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
      world.clear();
      for (const model of roadModels) world.add(this.placementFor(model));
    } else {
      for (const id of removed) world.remove(id);
      for (let i = keptCount; i < roadModels.length; i++) {
        const model = roadModels[i];
        if (model) world.add(this.placementFor(model));
      }
    }
    this.roadModels = roadModels;
    this.livePlacements = roadModels.map((model) => this.placementFor(model));
    this.live = PlacedRoads.live(this.worldOf);
    this.latest = world.report();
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
    this.latest = this.worldOf().report();
  }

  private touchAround({ box }: PlacedModel): void {
    this.worldOf().touch(
      Math.floor(box.minX / STUD_LDU),
      Math.floor(box.minZ / STUD_LDU),
      Math.ceil(box.maxX / STUD_LDU) - 1,
      Math.ceil(box.maxZ / STUD_LDU) - 1,
    );
  }

  excluding(exempt: ReadonlySet<PlacedModel>): PlacedRoads {
    if (!this.roadModels.some((model) => exempt.has(model))) return this.live;
    const ids = this.roadModels.filter((model) => exempt.has(model)).map((model) => model.id);
    return PlacedRoads.excluding(this.worldOf(), ids, ids.length, CARRY_LDU);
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
}
