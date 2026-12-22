import { CHUNK_LDU } from "@brr/math";
import { ChunkQueryCache } from "../chunk-query-cache.ts";
import { SLOT_LIVE, type ChunkView, type World } from "../world.ts";
import type { BomCounter } from "./bom-counter.ts";

export interface PlacementContents {
  addTo(counter: BomCounter, refId: number, colorId: number): void;
}

export interface PlacementRegion {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export function regionHolds(region: PlacementRegion, x: number, z: number): boolean {
  return x >= region.minX && x < region.maxX && z >= region.minZ && z < region.maxZ;
}

function chunkMeetsRegion(chunk: ChunkView, region: PlacementRegion): boolean {
  return (
    chunk.originX < region.maxX &&
    chunk.originX + CHUNK_LDU > region.minX &&
    chunk.originZ < region.maxZ &&
    chunk.originZ + CHUNK_LDU > region.minZ
  );
}

export function countPlacements(
  world: World,
  contents: PlacementContents,
  counter: BomCounter,
  region: PlacementRegion | null,
): number {
  let placements = 0;
  for (const chunk of world.chunks()) {
    if (region !== null && !chunkMeetsRegion(chunk, region)) continue;
    for (let slot = 0; slot < chunk.count; slot++) {
      if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
      if (region !== null && !regionHolds(region, chunk.x[slot] ?? 0, chunk.z[slot] ?? 0)) {
        continue;
      }
      contents.addTo(counter, chunk.refId[slot] ?? 0, chunk.colorId[slot] ?? 0);
      placements++;
    }
  }
  return placements;
}

function placeableCounts(chunk: ChunkView): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  for (let slot = 0; slot < chunk.count; slot++) {
    if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
    const refId = chunk.refId[slot] ?? 0;
    counts.set(refId, (counts.get(refId) ?? 0) + 1);
  }
  return counts;
}

export class PlacedCounts {
  private world: World | null = null;
  private readonly byChunk = new ChunkQueryCache(placeableCounts);
  private totals: ReadonlyMap<number, number> = new Map();
  private totalsAt = -1;

  of(world: World): ReadonlyMap<number, number> {
    if (world !== this.world) {
      this.world = world;
      this.byChunk.clear();
      this.totalsAt = -1;
    }
    if (this.totalsAt === world.revision) return this.totals;
    const totals = new Map<number, number>();
    for (const chunk of world.chunks()) {
      for (const [refId, count] of this.byChunk.read(chunk)) {
        totals.set(refId, (totals.get(refId) ?? 0) + count);
      }
    }
    this.totals = totals;
    this.totalsAt = world.revision;
    return totals;
  }
}
