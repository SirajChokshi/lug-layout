import { LAYOUT_PROTOCOL, type LayoutKernel, type LayoutPluginInfo } from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_KERNEL_LOADER } from "../tokens.ts";
import type { ILayoutKernelLoader } from "./layout-kernel-loader.ts";

export type LayoutModuleStatus =
  | { readonly state: "loading" }
  | { readonly state: "absent" }
  | {
      readonly state: "loaded";
      readonly protocol: number;
      readonly plugins: ReadonlyArray<LayoutPluginInfo>;
    }
  | { readonly state: "failed"; readonly reason: string };

export interface ILayoutKernelInstaller {
  readonly status: LayoutModuleStatus;
  readonly kernel: LayoutKernel | null;
  install(): Promise<LayoutModuleStatus>;
}

const LOADING: LayoutModuleStatus = { state: "loading" };
const ABSENT: LayoutModuleStatus = { state: "absent" };

@injectable()
export class LayoutKernelInstaller implements ILayoutKernelInstaller {
  private current: LayoutModuleStatus = LOADING;
  private loaded: LayoutKernel | null = null;

  constructor(@inject(LAYOUT_KERNEL_LOADER) private readonly loader: ILayoutKernelLoader) {}

  get status(): LayoutModuleStatus {
    return this.current;
  }

  get kernel(): LayoutKernel | null {
    return this.loaded;
  }

  async install(): Promise<LayoutModuleStatus> {
    try {
      this.loaded = await this.loader.load();
      this.current =
        this.loaded === null
          ? ABSENT
          : { state: "loaded", protocol: LAYOUT_PROTOCOL, plugins: this.loaded.plugins };
    } catch (error) {
      this.current = {
        state: "failed",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    return this.current;
  }
}
