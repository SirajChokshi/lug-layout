import { LAYOUT_PROTOCOL, type LayoutKernel, type LayoutPluginInfo } from "@brr/domain";
import { inject, injectable } from "inversify";
import type { RestFaces } from "../connect/rest-faces.ts";
import type { BodyIndex } from "../connect/body-index.ts";
import type { SparseFinder } from "../connect/sparse-finder.ts";
import type { StudFinder } from "../connect/stud-finder.ts";
import {
  BODY_INDEX,
  LATTICE_STUD_FINDER,
  LAYOUT_KERNEL_LOADER,
  REST_FACES,
  SPARSE_CONNECTOR_FINDER,
} from "../tokens.ts";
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

export type FinderEngine = "rust" | "typescript";
export type RestEngine = "rust" | "none";

export interface ILayoutKernelInstaller {
  readonly status: LayoutModuleStatus;
  readonly kernel: LayoutKernel | null;
  readonly lattice: FinderEngine;
  readonly sparse: FinderEngine;
  readonly rests: RestEngine;
  readonly volumes: FinderEngine;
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
    @inject(SPARSE_CONNECTOR_FINDER) private readonly sparseFinder: SparseFinder,
    @inject(REST_FACES) private readonly restFaces: RestFaces,
    @inject(BODY_INDEX) private readonly bodies: BodyIndex,
  ) {}

  get status(): LayoutModuleStatus {
    return this.current;
  }

  get kernel(): LayoutKernel | null {
    return this.loaded;
  }

  get lattice(): FinderEngine {
    return this.studs.onKernel ? "rust" : "typescript";
  }

  get sparse(): FinderEngine {
    return this.sparseFinder.onKernel ? "rust" : "typescript";
  }

  get rests(): RestEngine {
    return this.restFaces.onKernel ? "rust" : "none";
  }

  get volumes(): FinderEngine {
    return this.bodies.onKernel ? "rust" : "typescript";
  }

  async install(): Promise<LayoutModuleStatus> {
    try {
      this.loaded = await this.loader.load();
      if (this.loaded === null) {
        this.studs.withoutKernel();
        this.sparseFinder.withoutKernel();
        this.restFaces.withoutKernel();
        this.bodies.withoutKernel();
        this.current = ABSENT;
      } else {
        this.studs.useKernel(this.loaded);
        this.sparseFinder.useKernel(this.loaded);
        this.restFaces.useKernel(this.loaded);
        this.bodies.useKernel(this.loaded);
        this.current = { state: "loaded", protocol: LAYOUT_PROTOCOL, plugins: this.loaded.plugins };
      }
    } catch (error) {
      this.studs.withoutKernel();
      this.sparseFinder.withoutKernel();
      this.restFaces.withoutKernel();
      this.bodies.withoutKernel();
      this.current = {
        state: "failed",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    return this.current;
  }
}
