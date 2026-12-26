import type { LayoutKernel } from "../layout-kernel.ts";
import type { LatticePose } from "./candidate-poses.ts";
import { KernelRestFaces, type RestAnswer, type RestModel } from "./kernel-rest-faces.ts";

export class RestFaces {
  readonly kernel: KernelRestFaces;

  constructor(kernel: LayoutKernel) {
    this.kernel = new KernelRestFaces(kernel);
  }

  insert(model: RestModel, pose: LatticePose, owner: number): void {
    this.kernel.insert(model, pose, owner);
  }

  remove(owner: number): void {
    this.kernel.remove(owner);
  }

  clear(): void {
    this.kernel.clear();
  }

  rests(model: RestModel, pose: LatticePose, moving: number | null, out: RestAnswer): void {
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
    this.kernel.levels(model, window, cells, plates, moving, out);
  }
}
