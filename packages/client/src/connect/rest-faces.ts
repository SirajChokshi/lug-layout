import {
  KernelRestFaces,
  REST_UNTOUCHED,
  type LatticePose,
  type LayoutKernel,
  type RestAnswer,
  type RestModel,
} from "@brr/domain";

interface PlacedRest {
  readonly model: RestModel;
  readonly pose: LatticePose;
}

export class RestFaces {
  private kernel: KernelRestFaces | null = null;
  private placed: Map<number, PlacedRest> | null = new Map();

  get onKernel(): boolean {
    return this.kernel !== null;
  }

  useKernel(kernel: LayoutKernel): void {
    if (this.placed === null) return;
    const rests = new KernelRestFaces(kernel);
    for (const [owner, { model, pose }] of this.placed) rests.insert(model, pose, owner);
    this.kernel = rests;
    this.placed = null;
  }

  withoutKernel(): void {
    this.placed = null;
  }

  insert(model: RestModel, pose: LatticePose, owner: number): void {
    if (this.placed !== null) {
      const at = { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot };
      this.placed.set(owner, { model, pose: at });
    }
    this.kernel?.insert(model, pose, owner);
  }

  remove(owner: number): void {
    this.placed?.delete(owner);
    this.kernel?.remove(owner);
  }

  clear(): void {
    this.placed?.clear();
    this.kernel?.clear();
  }

  rests(model: RestModel, pose: LatticePose, moving: number | null, out: RestAnswer): void {
    if (this.kernel === null) {
      out.verdict = REST_UNTOUCHED;
      out.owners.length = 0;
      return;
    }
    this.kernel.rests(model, pose, moving, out);
  }

  levels(
    model: RestModel,
    window: LatticePose,
    cells: number,
    plates: number,
    moving: number | null,
    out: number[],
  ): void {
    if (this.kernel === null) {
      out.length = 0;
      return;
    }
    this.kernel.levels(model, window, cells, plates, moving, out);
  }
}
