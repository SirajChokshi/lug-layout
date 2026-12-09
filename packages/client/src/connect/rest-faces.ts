import {
  KernelRestFaces,
  type LatticePose,
  type LayoutKernel,
  type RestAnswer,
  type RestModel,
} from "@brr/domain";
import { layoutEngineMissing } from "../layout/layout-engine-missing.ts";

export class RestFaces {
  private installed: KernelRestFaces | null = null;

  useKernel(kernel: LayoutKernel): void {
    this.installed = new KernelRestFaces(kernel);
  }

  private get kernel(): KernelRestFaces {
    return this.installed ?? layoutEngineMissing();
  }

  insert(model: RestModel, pose: LatticePose, owner: number): void {
    this.kernel.insert(model, pose, owner);
  }

  remove(owner: number): void {
    this.kernel.remove(owner);
  }

  clear(): void {
    this.installed?.clear();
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
