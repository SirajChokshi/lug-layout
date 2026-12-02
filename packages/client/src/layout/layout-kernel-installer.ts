import { LAYOUT_PROTOCOL, type LayoutKernel, type LayoutPluginInfo } from "@brr/domain";
import { inject, injectable } from "inversify";
import type { StudFinder } from "../connect/stud-finder.ts";
import { LATTICE_STUD_FINDER, LAYOUT_KERNEL_LOADER } from "../tokens.ts";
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

export type StudLatticeEngine = "rust" | "typescript";

export interface ILayoutKernelInstaller {
  readonly status: LayoutModuleStatus;
  readonly kernel: LayoutKernel | null;
  readonly lattice: StudLatticeEngine;
  install(): Promise<LayoutModuleStatus>;
}

const LOADING: LayoutModuleStatus = { state: "loading" };
const ABSENT: LayoutModuleStatus = { state: "absent" };

@injectable()
export class LayoutKernelInstaller implements ILayoutKernelInstaller {
  private current: LayoutModuleStatus = LOADING;
  private loaded: LayoutKernel | null = null;

  constructor(
    @inject(LAYOUT_KERNEL_LOADER) private readonly loader: ILayoutKernelLoader,
    @inject(LATTICE_STUD_FINDER) private readonly studs: StudFinder,
  ) {}

  get status(): LayoutModuleStatus {
    return this.current;
  }

  get kernel(): LayoutKernel | null {
    return this.loaded;
  }

  get lattice(): StudLatticeEngine {
    return this.studs.onKernel ? "rust" : "typescript";
  }

  async install(): Promise<LayoutModuleStatus> {
    try {
      this.loaded = await this.loader.load();
      if (this.loaded === null) {
        this.studs.withoutKernel();
        this.current = ABSENT;
      } else {
        this.studs.useKernel(this.loaded);
        this.current = { state: "loaded", protocol: LAYOUT_PROTOCOL, plugins: this.loaded.plugins };
      }
    } catch (error) {
      this.studs.withoutKernel();
      this.current = {
        state: "failed",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    return this.current;
  }
}
