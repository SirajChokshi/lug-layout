import type { LayoutKernel } from "@brr/domain";
import { inject, injectable } from "inversify";
import type { IEngineModules } from "../engine/engine-modules.ts";
import { ENGINE_MODULES } from "../tokens.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

export interface ILayoutKernelLoader {
  load(): Promise<LayoutKernel | null>;
}

@injectable()
export class LayoutKernelLoader implements ILayoutKernelLoader {
  private loading: Promise<LayoutKernel | null> | null = null;

  constructor(@inject(ENGINE_MODULES) private readonly modules: IEngineModules) {}

  load(): Promise<LayoutKernel | null> {
    if (this.loading) return this.loading;
    const loading = this.instantiate();
    this.loading = loading;
    loading.catch(() => {
      if (this.loading === loading) this.loading = null;
    });
    return loading;
  }

  private async instantiate(): Promise<LayoutKernel | null> {
    const module = await this.modules.module("layout");
    return module === null ? null : layoutKernelOf(module);
  }
}
