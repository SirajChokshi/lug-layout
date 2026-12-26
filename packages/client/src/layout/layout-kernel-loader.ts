import type { LayoutKernel } from "@brr/domain";
import { BAKE_CACHE, type IAssetCache } from "@brr/storage";
import { inject, injectable, optional } from "inversify";
import type { IEngineModules } from "../engine/engine-modules.ts";
import { ENGINE_MODULES } from "../tokens.ts";
import { KeptModelResults } from "./kept-model-results.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

export interface ILayoutKernelLoader {
  load(): Promise<LayoutKernel | null>;
  separate(): Promise<LayoutKernel | null>;
}

@injectable()
export class LayoutKernelLoader implements ILayoutKernelLoader {
  private loading: Promise<LayoutKernel | null> | null = null;

  constructor(
    @inject(ENGINE_MODULES) private readonly modules: IEngineModules,
    @inject(BAKE_CACHE) @optional() private readonly cache: IAssetCache | null = null,
  ) {}

  load(): Promise<LayoutKernel | null> {
    if (this.loading) return this.loading;
    const loading = this.instantiate().then((kernel) => {
      if (kernel !== null && this.cache !== null) {
        kernel.keepModelResults(new KeptModelResults(this.cache, this.modules.digest("layout")));
      }
      return kernel;
    });
    this.loading = loading;
    loading.catch(() => {
      if (this.loading === loading) this.loading = null;
    });
    return loading;
  }

  separate(): Promise<LayoutKernel | null> {
    return this.instantiate();
  }

  private async instantiate(): Promise<LayoutKernel | null> {
    const module = await this.modules.module("layout");
    return module === null ? null : layoutKernelOf(module);
  }
}
