import type {
  ConnectedPlaceable,
  IConnectorTables,
  PlaceableConnectorTables,
} from "./connector-tables.ts";

export class SettlingConnectorTables implements IConnectorTables {
  private readonly pending = new Set<Promise<PlaceableConnectorTables>>();

  constructor(private readonly inner: IConnectorTables) {}

  load(placeable: ConnectedPlaceable): Promise<PlaceableConnectorTables> {
    const load = this.inner.load(placeable);
    this.pending.add(load);
    const forget = () => this.pending.delete(load);
    load.then(forget, forget);
    return load;
  }

  loaded(placeable: ConnectedPlaceable): PlaceableConnectorTables | null {
    return this.inner.loaded(placeable);
  }

  async settled(): Promise<void> {
    do {
      await Promise.allSettled(this.pending);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    } while (this.pending.size > 0);
  }
}
