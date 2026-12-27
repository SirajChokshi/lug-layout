import { ConnectorTable, type KernelModelTable, type SnapShapes } from "@brr/domain";
import { inject, injectable } from "inversify";
import type { PartConnectors } from "@brr/catalog";
import type { IPlaceableCatalog, PartConnectorRecord } from "../catalog/placeable-catalog.ts";
import { RequestOrder } from "../catalog/request-order.ts";
import type { Placeable } from "../edit/placeable.ts";
import { errorText } from "../edit/error-text.ts";
import type { IModelTables } from "../layout/model-tables.ts";
import { MODEL_TABLES, PLACEABLE_CATALOG, SNAP_SHAPES } from "../tokens.ts";

export interface PartWithoutConnectorRecord {
  readonly partIndex: number;
  readonly partId: string;
  readonly reason: string;
}

export interface PlaceableConnectorTables {
  readonly tables: ReadonlyArray<ConnectorTable | null>;
  readonly withoutRecords: ReadonlyArray<PartWithoutConnectorRecord>;
  readonly table: KernelModelTable;
}

export type ConnectedPlaceable = Pick<Placeable, "id" | "partTransforms"> & Partial<Placeable>;

export type ConnectorRecordSource = Pick<IPlaceableCatalog, "partConnectorRecord"> & {
  parts(): ReadonlyArray<{ readonly id: string }>;
};

export interface IConnectorTables {
  load(placeable: ConnectedPlaceable, fresh?: boolean): Promise<PlaceableConnectorTables>;
  loaded(placeable: ConnectedPlaceable): PlaceableConnectorTables | null;
}

type PartTable =
  | { readonly kind: "table"; readonly table: ConnectorTable }
  | { readonly kind: "missing"; readonly reason: string };

function usedPartIndices(placeable: ConnectedPlaceable): ReadonlyArray<number> {
  const { count, partIndex } = placeable.partTransforms;
  const used = new Set<number>();
  for (let i = 0; i < count; i++) used.add(partIndex[i] ?? 0);
  return [...used].toSorted((a, b) => a - b);
}

@injectable()
export class ConnectorTables implements IConnectorTables {
  private readonly loading = new Map<string, Promise<PlaceableConnectorTables>>();
  private readonly ready = new Map<string, PlaceableConnectorTables>();
  private readonly partTables = new WeakMap<PartConnectors, PartTable>();
  private readonly builds = new RequestOrder();

  constructor(
    @inject(PLACEABLE_CATALOG) private readonly catalog: ConnectorRecordSource,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(MODEL_TABLES) private readonly modelTables: IModelTables,
  ) {}

  load(placeable: ConnectedPlaceable, fresh = false): Promise<PlaceableConnectorTables> {
    const ready = fresh ? undefined : this.ready.get(placeable.id);
    if (ready) return Promise.resolve(ready);
    let loading = this.loading.get(placeable.id);
    if (!loading) {
      loading = this.build(placeable).finally(() => this.loading.delete(placeable.id));
      this.loading.set(placeable.id, loading);
    }
    return loading;
  }

  loaded(placeable: ConnectedPlaceable): PlaceableConnectorTables | null {
    return this.ready.get(placeable.id) ?? null;
  }

  private build(placeable: ConnectedPlaceable): Promise<PlaceableConnectorTables> {
    const used = usedPartIndices(placeable);
    const parts = this.catalog.parts();
    const records = Promise.all(
      used.map((partIndex) => {
        const part = parts[partIndex];
        if (!part) {
          return Promise.reject(
            new Error(`${placeable.id} uses part index ${partIndex}, outside the catalog`),
          );
        }
        return this.catalog
          .partConnectorRecord(placeable.id, partIndex)
          .then((record) => ({ partIndex, partId: part.id, record }));
      }),
    );
    const built = this.builds.adopt(records, (loaded) => this.tablesOf(used, loaded));
    return built.then(async (tables) => {
      const table = await this.modelTables.load(placeable, tables.tables, this.catalog);
      const done = { ...tables, table };
      this.ready.set(placeable.id, done);
      return done;
    });
  }

  private tablesOf(
    used: ReadonlyArray<number>,
    loaded: ReadonlyArray<{
      readonly partIndex: number;
      readonly partId: string;
      readonly record: PartConnectorRecord;
    }>,
  ): Omit<PlaceableConnectorTables, "table"> {
    const length = (used.at(-1) ?? -1) + 1;
    const tables = Array.from({ length }, (): ConnectorTable | null => null);
    const withoutRecords: PartWithoutConnectorRecord[] = [];
    for (const { partIndex, partId, record } of loaded) {
      const outcome = this.tableOf(record, partId);
      if (outcome.kind === "table") tables[partIndex] = outcome.table;
      else withoutRecords.push({ partIndex, partId, reason: outcome.reason });
    }
    return { tables, withoutRecords };
  }

  private tableOf(record: PartConnectorRecord, partId: string): PartTable {
    switch (record.kind) {
      case "record": {
        const cached = this.partTables.get(record.connectors);
        if (cached) return cached;
        const table = this.tableFrom(record.connectors, partId);
        this.partTables.set(record.connectors, table);
        return table;
      }
      case "missing":
        return { kind: "missing", reason: record.reason };
      default: {
        const unhandled: never = record;
        throw new Error(`unhandled connector record ${String(unhandled)}`);
      }
    }
  }

  private tableFrom(connectors: PartConnectors, partId: string): PartTable {
    try {
      return { kind: "table", table: ConnectorTable.fromColumns(connectors, this.shapes, partId) };
    } catch (error) {
      return { kind: "missing", reason: `its connector record is malformed: ${errorText(error)}` };
    }
  }
}
