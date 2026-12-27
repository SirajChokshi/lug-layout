import {
  LAYOUT_PROTOCOL,
  type ConnectionSolver,
  type LayoutKernel,
  type LayoutPluginInfo,
  type SnapShapes,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { EngineModuleUnreachable } from "../engine/engine-modules.ts";
import type { RestFaces } from "../connect/rest-faces.ts";
import type { BodyIndex } from "../connect/body-index.ts";
import {
  BODY_INDEX,
  CONNECTION_SOLVER,
  LAYOUT_KERNEL_LOADER,
  REST_FACES,
  SNAP_SHAPES,
  TRACK_NETWORK,
} from "../tokens.ts";
import type { ILayoutKernelLoader } from "./layout-kernel-loader.ts";
import type { ITrackNetwork } from "./track-network.ts";

export type LayoutModuleStatus =
  | { readonly state: "loading" }
  | { readonly state: "absent" }
  | {
      readonly state: "loaded";
      readonly protocol: number;
      readonly plugins: ReadonlyArray<LayoutPluginInfo>;
    }
  | { readonly state: "unreachable"; readonly reason: string }
  | { readonly state: "failed"; readonly reason: string };

export interface ILayoutKernelInstaller {
  readonly status: LayoutModuleStatus;
  readonly kernel: LayoutKernel | null;
  install(): Promise<LayoutModuleStatus>;
}

export function layoutModuleError(status: LayoutModuleStatus): string {
  switch (status.state) {
    case "absent":
      return "this build ships no layout module";
    case "unreachable":
    case "failed":
      return status.reason;
    case "loading":
      return "the layout module is still loading";
    case "loaded":
      return `the layout module speaks protocol ${status.protocol}`;
    default: {
      const unhandled: never = status;
      throw new Error(`unhandled layout module status ${String(unhandled)}`);
    }
  }
}

const LOADING: LayoutModuleStatus = { state: "loading" };
const ABSENT: LayoutModuleStatus = { state: "absent" };

@injectable()
export class LayoutKernelInstaller implements ILayoutKernelInstaller {
  private current: LayoutModuleStatus = LOADING;
  private loaded: LayoutKernel | null = null;
  private installing: Promise<LayoutModuleStatus> | null = null;

  constructor(
    @inject(LAYOUT_KERNEL_LOADER) private readonly loader: ILayoutKernelLoader,
    @inject(CONNECTION_SOLVER) private readonly solver: ConnectionSolver,
    @inject(REST_FACES) private readonly restFaces: RestFaces,
    @inject(BODY_INDEX) private readonly bodies: BodyIndex,
    @inject(TRACK_NETWORK) private readonly trackNetwork: ITrackNetwork,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
  ) {}

  get status(): LayoutModuleStatus {
    return this.current;
  }

  get kernel(): LayoutKernel | null {
    return this.loaded;
  }

  install(): Promise<LayoutModuleStatus> {
    if (this.installing) return this.installing;
    const installing = this.installOnce();
    this.installing = installing;
    void installing.then((status) => {
      if (status.state === "unreachable" && this.installing === installing) this.installing = null;
    });
    return installing;
  }

  private async installOnce(): Promise<LayoutModuleStatus> {
    try {
      const kernel = await this.loader.load();
      if (kernel === null) {
        this.current = ABSENT;
        return this.current;
      }
      this.solver.useKernel(kernel);
      kernel.follow(this.shapes);
      this.restFaces.useKernel(kernel);
      this.bodies.useKernel(kernel);
      this.trackNetwork.useKernel(kernel);
      this.loaded = kernel;
      this.current = { state: "loaded", protocol: LAYOUT_PROTOCOL, plugins: kernel.plugins };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.current =
        error instanceof EngineModuleUnreachable
          ? { state: "unreachable", reason }
          : { state: "failed", reason };
    }
    return this.current;
  }
}
