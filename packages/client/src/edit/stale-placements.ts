import type { KernelRegion } from "@brr/domain";
import { chunkKey, chunkOf, SIXTEENTHS_PER_LDU } from "@brr/math";

function chunkAt(sixteenths: number): number {
  return chunkOf(Math.floor(sixteenths / SIXTEENTHS_PER_LDU));
}

export class StalePlacements {
  private readonly filed = new Map<number, Set<number>>();
  private readonly byChunk = new Map<number, Set<number>>();
  private readonly taken: number[] = [];

  get size(): number {
    return this.filed.size;
  }

  file(placement: number, region: KernelRegion): void {
    let chunks = this.filed.get(placement);
    if (!chunks) {
      chunks = new Set();
      this.filed.set(placement, chunks);
    }
    const x1 = chunkAt(region.max[0]);
    const z1 = chunkAt(region.max[2]);
    for (let x = chunkAt(region.min[0]); x <= x1; x++) {
      for (let z = chunkAt(region.min[2]); z <= z1; z++) {
        const key = chunkKey(x, z);
        chunks.add(key);
        let filed = this.byChunk.get(key);
        if (!filed) {
          filed = new Set();
          this.byChunk.set(key, filed);
        }
        filed.add(placement);
      }
    }
  }

  take(region: KernelRegion): ReadonlyArray<number> {
    const taken = this.taken;
    taken.length = 0;
    const x1 = chunkAt(region.max[0]);
    const z1 = chunkAt(region.max[2]);
    for (let x = chunkAt(region.min[0]); x <= x1; x++) {
      for (let z = chunkAt(region.min[2]); z <= z1; z++) {
        const filed = this.byChunk.get(chunkKey(x, z));
        if (!filed) continue;
        for (const placement of filed) {
          this.unfile(placement);
          taken.push(placement);
        }
      }
    }
    return taken;
  }

  private unfile(placement: number): void {
    const chunks = this.filed.get(placement);
    if (!chunks) return;
    this.filed.delete(placement);
    for (const key of chunks) {
      const filed = this.byChunk.get(key);
      if (!filed) continue;
      filed.delete(placement);
      if (filed.size === 0) this.byChunk.delete(key);
    }
  }
}
