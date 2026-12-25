import {
  readModelTable,
  stageModelTable,
  type ConnectorTable,
  type KernelModelTable,
  type LayoutKernel,
  type PartInstances,
  type SnapShapes,
  type StagedModelTable,
} from "@brr/domain";
import type { ILayoutKernelLoader } from "./layout-kernel-loader.ts";

export interface IModelTables {
  table(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
  ): Promise<KernelModelTable>;
}

export interface ModelTableRunner {
  modelTable(staged: StagedModelTable): Promise<Uint32Array>;
}

const NO_LAYOUT_MODULE = "a model's connectors need the layout module, and this build ships none";

export class ModelTables implements IModelTables {
  constructor(
    private readonly shapes: SnapShapes,
    private readonly runner: ModelTableRunner,
  ) {}

  async table(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
  ): Promise<KernelModelTable> {
    const out = await this.runner.modelTable(stageModelTable(parts, instances, this.shapes));
    return readModelTable(out, instances.count);
  }
}

export function inThreadModelTables(loader: ILayoutKernelLoader): ModelTableRunner {
  let separate: Promise<LayoutKernel | null> | null = null;
  return {
    async modelTable(staged) {
      separate ??= loader.separate();
      const kernel = await separate;
      if (kernel === null) throw new Error(NO_LAYOUT_MODULE);
      return kernel.modelTable(staged);
    },
  };
}
