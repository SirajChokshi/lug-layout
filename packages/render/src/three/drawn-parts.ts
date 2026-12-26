import type { Camera, Object3D } from "three/webgpu";

export const EVERYTHING = 0;
export const STILL = 1;
export const STILL_OPAQUE = 2;
export const LIVE = 3;
export const LIVE_AND_CLEAR = 4;

export class DrawnParts {
  drawn = EVERYTHING;

  constructor(
    private readonly camera: Camera,
    readonly live: Object3D,
    readonly liveBlendsWithClearParts: () => boolean,
  ) {}

  drawnFor(camera: Camera): number {
    return camera === this.camera ? this.drawn : EVERYTHING;
  }

  leadsToLive(object: Object3D): boolean {
    for (let at: Object3D | null = this.live; at; at = at.parent) if (at === object) return true;
    return false;
  }
}
