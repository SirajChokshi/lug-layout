export interface SceneExtent {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export class SceneBounds implements SceneExtent {
  minX = Number.POSITIVE_INFINITY;
  maxX = Number.NEGATIVE_INFINITY;
  minY = Number.POSITIVE_INFINITY;
  maxY = Number.NEGATIVE_INFINITY;
  minZ = Number.POSITIVE_INFINITY;
  maxZ = Number.NEGATIVE_INFINITY;
  private stale = false;

  extend(extent: SceneExtent): void {
    this.minX = Math.min(this.minX, extent.minX);
    this.maxX = Math.max(this.maxX, extent.maxX);
    this.minY = Math.min(this.minY, extent.minY);
    this.maxY = Math.max(this.maxY, extent.maxY);
    this.minZ = Math.min(this.minZ, extent.minZ);
    this.maxZ = Math.max(this.maxZ, extent.maxZ);
  }

  invalidate(): void {
    this.stale = true;
  }

  refresh(live: ReadonlyArray<SceneExtent>): void {
    if (!this.stale) return;
    this.stale = false;
    this.minX = Number.POSITIVE_INFINITY;
    this.maxX = Number.NEGATIVE_INFINITY;
    this.minY = Number.POSITIVE_INFINITY;
    this.maxY = Number.NEGATIVE_INFINITY;
    this.minZ = Number.POSITIVE_INFINITY;
    this.maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < live.length; i++) {
      const extent = live[i];
      if (extent) this.extend(extent);
    }
  }
}
