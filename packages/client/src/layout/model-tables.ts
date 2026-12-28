import {
  MODEL_BOXES,
  MODEL_ARTICULATION,
  ModelJobs,
  readArticulation,
  stageModelVolumes,
  stageStudSolids,
  readModelJobs,
  readModelTable,
  stageModelTable,
  type ConnectorTable,
  type ModelJob,
  type ModelJobResult,
  type KernelArticulation,
  type KernelModelTable,
  type PartInstances,
  type SnapShapes,
  type StagedModelTable,
} from "@brr/domain";
import type { PartShapeAsset } from "@brr/catalog";
import type { ConnectedPlaceable, ConnectorRecordSource } from "../connect/connector-tables.ts";

export interface IModelTables {
  readonly prebuilt: PrebuiltModelTables;
  table(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
  ): Promise<KernelModelTable>;
  load(
    placeable: ConnectedPlaceable,
    parts: ReadonlyArray<ConnectorTable | null>,
    catalog: ConnectorRecordSource,
  ): Promise<KernelModelTable>;
  articulation(
    placeable: ConnectedPlaceable,
    parts: ReadonlyArray<ConnectorTable | null>,
  ): Promise<KernelArticulation | undefined>;
  addJobProvider(provider: TableJobProvider): void;
  tables(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    jobs: ReadonlyArray<ModelJob>,
  ): Promise<{ readonly table: KernelModelTable; readonly built: ReadonlyArray<ModelJobResult> }>;
}

export interface ModelTableRunner {
  modelTable(staged: StagedModelTable): Promise<Uint32Array>;
}

const PART_BOX_INTS = 6;

export class ModelTables implements IModelTables {
  readonly prebuilt = new PrebuiltModelTables();
  private readonly providers: TableJobProvider[] = [];

  constructor(
    private readonly shapes: SnapShapes,
    private readonly runner: ModelTableRunner,
  ) {}

  addJobProvider(provider: TableJobProvider): void {
    this.providers.push(provider);
  }

  async load(
    placeable: ConnectedPlaceable,
    tables: ReadonlyArray<ConnectorTable | null>,
    catalog: ConnectorRecordSource,
  ): Promise<KernelModelTable> {
    const jobs = new ModelJobs();
    const volumes = placeable.cells && placeable.slabBoxes ? jobs.jobs.length : -1;
    if (placeable.cells && placeable.slabBoxes) {
      stageModelVolumes(jobs, {
        cells: placeable.cells,
        slabBoxes: placeable.slabBoxes,
        road: placeable.road ?? null,
      });
    }
    const parts = catalog.parts().map(studded);
    const primitives = (
      catalog as { studPrimitiveBoxes?(): ReadonlyArray<Float64Array> }
    ).studPrimitiveBoxes?.();
    let studs = -1;
    if (primitives && parts.every((part) => part !== undefined)) {
      stageStudSolids(jobs, {
        instances: placeable.partTransforms,
        parts,
        tables,
        primitiveBoxes: primitives,
      });
      studs = jobs.jobs.length - 1;
    }
    let track = -1;
    for (const provider of this.providers) {
      if (provider(jobs, placeable)) track = jobs.jobs.length - 1;
    }
    const measured = placeable.partBoxes;
    const boxCount = measured ? Math.floor(measured.length / PART_BOX_INTS) : 0;
    let boxes = -1;
    if (measured && boxCount > 0) {
      const length = boxCount * PART_BOX_INTS;
      const { floats } = jobs.modelStage(1, length);
      for (let k = 0; k < length; k++) floats[k] = measured[k] ?? 0;
      boxes = jobs.modelCall(MODEL_BOXES, boxCount);
    }
    const { table, built } = await this.tables(tables, placeable.partTransforms, jobs.jobs);
    const prebuilt: PrebuiltTables = {
      ...(built[volumes] ? { volumes: built[volumes] } : {}),
      ...(built[studs] ? { studs: built[studs] } : {}),
      ...(built[track] ? { track: built[track] } : {}),
      ...(built[boxes] ? { boxes: built[boxes] } : {}),
    };
    this.prebuilt.keep(placeable.id, prebuilt);
    return table;
  }

  async articulation(
    placeable: ConnectedPlaceable,
    tables: ReadonlyArray<ConnectorTable | null>,
  ): Promise<KernelArticulation | undefined> {
    if (placeable.partTransforms.count <= 1) return undefined;
    const jobs = new ModelJobs();
    jobs.modelStage(0, 0);
    jobs.modelCall(MODEL_ARTICULATION);
    const { built } = await this.tables(tables, placeable.partTransforms, jobs.jobs);
    const found = built[0];
    return found && found.status === 0 ? readArticulation(found.out) : undefined;
  }

  async table(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
  ): Promise<KernelModelTable> {
    const out = await this.runner.modelTable(stageModelTable(parts, instances, this.shapes));
    return readModelTable(out, instances.count);
  }

  async tables(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    jobs: ReadonlyArray<ModelJob>,
  ): Promise<{ readonly table: KernelModelTable; readonly built: ReadonlyArray<ModelJobResult> }> {
    const staged = { ...stageModelTable(parts, instances, this.shapes), jobs };
    const out = await this.runner.modelTable(staged);
    return {
      table: readModelTable(out, instances.count),
      built: jobs.length === 0 ? [] : readModelJobs(out, instances.count),
    };
  }
}

export function inThreadModelTables(layout: {
  start(): Promise<{ readonly state: string }>;
  modelTableLater(staged: StagedModelTable): Promise<Uint32Array>;
}): ModelTableRunner {
  return {
    async modelTable(staged) {
      await layout.start();
      return layout.modelTableLater(staged);
    },
  };
}

export interface PrebuiltTables {
  readonly volumes?: ModelJobResult;
  readonly studs?: ModelJobResult;
  readonly track?: ModelJobResult;
  readonly boxes?: ModelJobResult;
}

export interface PrebuiltSource {
  of(placeable: { readonly id: string }): PrebuiltTables | undefined;
}

export const NO_PREBUILT_TABLES: PrebuiltSource = { of: () => undefined };

export class PrebuiltModelTables implements PrebuiltSource {
  private readonly byId = new Map<string, PrebuiltTables>();

  keep(id: string, prebuilt: PrebuiltTables): void {
    this.byId.set(id, prebuilt);
  }

  of(placeable: { readonly id: string }): PrebuiltTables | undefined {
    return this.byId.get(placeable.id);
  }

  release(spent: (id: string) => boolean): void {
    for (const [id, { volumes }] of this.byId) {
      if (spent(id)) this.byId.set(id, volumes ? { volumes } : {});
    }
  }
}

export type TableJobProvider = (jobs: ModelJobs, placeable: ConnectedPlaceable) => boolean;

function studded(part: {
  readonly id: string;
}): Pick<PartShapeAsset, "studPrimitiveIndex" | "studMatrices"> | undefined {
  return "studPrimitiveIndex" in part && "studMatrices" in part
    ? (part as PartShapeAsset)
    : undefined;
}
