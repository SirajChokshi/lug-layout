export const SHADOW_FIT_MARGIN = 0.25;
export const SHADOW_REFIT_SHRINK = 2;
export const FIT_SCENE_MIN_X = 0;
export const FIT_SCENE_MAX_X = 1;
export const FIT_SCENE_MIN_Z = 2;
export const FIT_SCENE_MAX_Z = 3;
export const FIT_CENTRE_X = 4;
export const FIT_CENTRE_Z = 5;
export const FIT_REACH = 6;
const FIT_WANTED_FLOATS = 7;

export class ShadowFit {
  readonly wanted = new Float64Array(FIT_WANTED_FLOATS);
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

  fit(): boolean {
    const wanted = this.wanted;
    const sceneMinX = wanted[FIT_SCENE_MIN_X] ?? 0;
    const sceneMaxX = wanted[FIT_SCENE_MAX_X] ?? 0;
    const sceneMinZ = wanted[FIT_SCENE_MIN_Z] ?? 0;
    const sceneMaxZ = wanted[FIT_SCENE_MAX_Z] ?? 0;
    const centreX = wanted[FIT_CENTRE_X] ?? 0;
    const centreZ = wanted[FIT_CENTRE_Z] ?? 0;
    const reach = wanted[FIT_REACH] ?? 0;
    const wantMinX = Math.max(sceneMinX, centreX - reach);
    const wantMaxX = Math.min(sceneMaxX, centreX + reach);
    const wantMinZ = Math.max(sceneMinZ, centreZ - reach);
    const wantMaxZ = Math.min(sceneMaxZ, centreZ + reach);
    if (!(wantMinX <= wantMaxX && wantMinZ <= wantMaxZ)) return false;
    if (this.fitted) {
      const inside =
        wantMinX >= this.minX &&
        wantMaxX <= this.maxX &&
        wantMinZ >= this.minZ &&
        wantMaxZ <= this.maxZ;
      const wantedSpan = Math.max(wantMaxX - wantMinX, wantMaxZ - wantMinZ);
      const fittedSpan = Math.max(this.maxX - this.minX, this.maxZ - this.minZ);
      if (inside && wantedSpan * SHADOW_REFIT_SHRINK >= fittedSpan) return false;
    }
    const marginX = (wantMaxX - wantMinX) * SHADOW_FIT_MARGIN;
    const marginZ = (wantMaxZ - wantMinZ) * SHADOW_FIT_MARGIN;
    this.minX = Math.max(sceneMinX, wantMinX - marginX);
    this.maxX = Math.min(sceneMaxX, wantMaxX + marginX);
    this.minZ = Math.max(sceneMinZ, wantMinZ - marginZ);
    this.maxZ = Math.min(sceneMaxZ, wantMaxZ + marginZ);
    this.fitted = true;
    return true;
  }
}
