export const SHADOW_FIT_MARGIN = 0.25;
export const SHADOW_REFIT_SHRINK = 2;

export class ShadowFit {
  minX = 0;
  maxX = 0;
  minZ = 0;
  maxZ = 0;
  private fitted = false;

  get hasFit(): boolean {
    return this.fitted;
  }

  clear(): void {
    this.fitted = false;
  }

  fit(
    sceneMinX: number,
    sceneMaxX: number,
    sceneMinZ: number,
    sceneMaxZ: number,
    centreX: number,
    centreZ: number,
    reach: number,
  ): boolean {
    const wantMinX = Math.max(sceneMinX, centreX - reach);
    const wantMaxX = Math.min(sceneMaxX, centreX + reach);
    const wantMinZ = Math.max(sceneMinZ, centreZ - reach);
    const wantMaxZ = Math.min(sceneMaxZ, centreZ + reach);
    if (!(wantMinX <= wantMaxX && wantMinZ <= wantMaxZ)) return false;
    if (this.fitted && this.holds(wantMinX, wantMaxX, wantMinZ, wantMaxZ)) return false;
    const marginX = (wantMaxX - wantMinX) * SHADOW_FIT_MARGIN;
    const marginZ = (wantMaxZ - wantMinZ) * SHADOW_FIT_MARGIN;
    this.minX = Math.max(sceneMinX, wantMinX - marginX);
    this.maxX = Math.min(sceneMaxX, wantMaxX + marginX);
    this.minZ = Math.max(sceneMinZ, wantMinZ - marginZ);
    this.maxZ = Math.min(sceneMaxZ, wantMaxZ + marginZ);
    this.fitted = true;
    return true;
  }

  private holds(minX: number, maxX: number, minZ: number, maxZ: number): boolean {
    const inside = minX >= this.minX && maxX <= this.maxX && minZ >= this.minZ && maxZ <= this.maxZ;
    const wanted = Math.max(maxX - minX, maxZ - minZ);
    const shown = Math.max(this.maxX - this.minX, this.maxZ - this.minZ);
    return inside && wanted * SHADOW_REFIT_SHRINK >= shown;
  }
}
