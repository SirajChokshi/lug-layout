import type { CsvRecord } from "./csv.ts";

const MAX_NESTING = 8;

export interface InventoryTables {
  readonly inventories: ReadonlyArray<CsvRecord>;
  readonly inventoryParts: ReadonlyArray<CsvRecord>;
  readonly inventoryMinifigs: ReadonlyArray<CsvRecord>;
  readonly inventorySets: ReadonlyArray<CsvRecord>;
}

export interface InventoryCount {
  quantity: number;
  readonly rows: string[];
}

export interface SetInventory {
  readonly id: string;
  readonly version: number;
  readonly parts: ReadonlyMap<string, ReadonlyMap<number, InventoryCount>>;
}

type MutableParts = Map<string, Map<number, InventoryCount>>;

function groupBy(rows: ReadonlyArray<CsvRecord>, column: string): Map<string, CsvRecord[]> {
  const grouped = new Map<string, CsvRecord[]>();
  for (const row of rows) {
    const key = row[column] ?? "";
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  return grouped;
}

function rowText(row: CsvRecord): string {
  return [
    row["inventory_id"],
    row["part_num"],
    row["color_id"],
    row["quantity"],
    row["is_spare"],
  ].join(",");
}

export function reachedInventories(
  sets: Iterable<string>,
  tables: Omit<InventoryTables, "inventoryParts">,
): ReadonlySet<string> {
  const versions = groupBy(tables.inventories, "set_num");
  const minifigs = groupBy(tables.inventoryMinifigs, "inventory_id");
  const inner = groupBy(tables.inventorySets, "inventory_id");
  const firstVersion = (set: string): string | undefined =>
    (versions.get(set) ?? [])
      .toSorted((a, b) => Number(a["version"]) - Number(b["version"]))
      .map((row) => row["id"] ?? "")[0];
  const reached = new Set<string>();
  const pending = [...sets];
  for (let set = pending.pop(); set !== undefined; set = pending.pop()) {
    const id = firstVersion(set);
    if (id === undefined || reached.has(id)) continue;
    reached.add(id);
    for (const fig of minifigs.get(id) ?? []) pending.push(fig["fig_num"] ?? "");
    for (const row of inner.get(id) ?? []) pending.push(row["set_num"] ?? "");
  }
  return reached;
}

export class SetInventories {
  private readonly versions: Map<string, CsvRecord[]>;
  private readonly parts: Map<string, CsvRecord[]>;
  private readonly minifigs: Map<string, CsvRecord[]>;
  private readonly sets: Map<string, CsvRecord[]>;

  constructor(tables: InventoryTables) {
    this.versions = groupBy(tables.inventories, "set_num");
    this.parts = groupBy(tables.inventoryParts, "inventory_id");
    this.minifigs = groupBy(tables.inventoryMinifigs, "inventory_id");
    this.sets = groupBy(tables.inventorySets, "inventory_id");
  }

  setInventory(set: string): SetInventory | null {
    const first = this.firstVersion(set);
    if (!first) return null;
    const parts: MutableParts = new Map();
    this.addInventory(first.id, 1, "", parts, 0);
    return { id: first.id, version: first.version, parts };
  }

  private firstVersion(set: string): { id: string; version: number } | null {
    const [first] = (this.versions.get(set) ?? [])
      .map((row) => ({ id: row["id"] ?? "", version: Number(row["version"]) }))
      .toSorted((a, b) => a.version - b.version);
    return first ?? null;
  }

  private addInventory(
    inventoryId: string,
    times: number,
    prefix: string,
    into: MutableParts,
    depth: number,
  ): void {
    if (depth > MAX_NESTING) throw new Error(`inventory ${inventoryId} nests sets too deeply`);
    this.addParts(inventoryId, times, prefix, into);
    for (const fig of this.minifigs.get(inventoryId) ?? []) {
      const figInventory = this.firstVersion(fig["fig_num"] ?? "");
      if (!figInventory) continue;
      const count = Number(fig["quantity"]) * times;
      this.addParts(figInventory.id, count, `${prefix}minifig ${fig["fig_num"]} ×${count}: `, into);
    }
    for (const inner of this.sets.get(inventoryId) ?? []) {
      const innerInventory = this.firstVersion(inner["set_num"] ?? "");
      if (!innerInventory) continue;
      const count = Number(inner["quantity"]) * times;
      const innerPrefix = `${prefix}set ${inner["set_num"]} ×${count}: `;
      this.addInventory(innerInventory.id, count, innerPrefix, into, depth + 1);
    }
  }

  private addParts(inventoryId: string, times: number, prefix: string, into: MutableParts): void {
    for (const row of this.parts.get(inventoryId) ?? []) {
      if (row["is_spare"] === "True") continue;
      const part = row["part_num"] ?? "";
      const color = Number(row["color_id"]);
      const byColor = into.get(part) ?? new Map<number, InventoryCount>();
      const count = byColor.get(color) ?? { quantity: 0, rows: [] };
      count.quantity += Number(row["quantity"]) * times;
      count.rows.push(`${prefix}${rowText(row)}`);
      byColor.set(color, count);
      into.set(part, byColor);
    }
  }
}
