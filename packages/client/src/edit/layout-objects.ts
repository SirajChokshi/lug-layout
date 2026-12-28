import type { TableTop } from "@brr/domain";
import type { WorldBox } from "@brr/render";
import type { IPlanService } from "../plan/plan-service.ts";
import { homeTable, tableLabel } from "../sheets/sheet-areas.ts";
import { studsText } from "./size-labels.ts";

export type LayoutObjectKind = "model" | "baseplate" | "road-plate" | "track" | "train";
export type LayoutGrouping = "table" | "type";

export interface LayoutObject {
  readonly id: string;
  readonly kind: LayoutObjectKind;
  readonly name: string;
  readonly detail: string;
  readonly location: string;
  readonly table: string | null;
  readonly tableName: string;
  readonly group: string | null;
  readonly unavailable: string | null;
  readonly selected: boolean;
  readonly box: WorldBox;
}

export interface LayoutTable {
  readonly id: string;
  readonly name: string;
  readonly top: TableTop;
}

export interface LayoutObjectGroup {
  readonly id: string;
  readonly name: string;
  readonly objects: ReadonlyArray<LayoutObject>;
}

export const LAYOUT_OBJECT_TYPES: Readonly<Record<LayoutObjectKind, string>> = {
  model: "Models",
  track: "Track",
  train: "Trains",
  baseplate: "Baseplates",
  "road-plate": "Roads",
};

const TYPE_ORDER: ReadonlyArray<LayoutObjectKind> = [
  "model",
  "track",
  "train",
  "baseplate",
  "road-plate",
];

export function layoutTables(plans: Pick<IPlanService, "plans" | "regionView">): LayoutTable[] {
  const regions = plans.plans().filter((plan) => plan.footprint.tables.length > 0);
  return regions.flatMap((plan) =>
    plans.regionView(plan.id).tables.map((top) => ({
      id: `${plan.id}/${top.id}`,
      name: regions.length > 1 ? `${tableLabel(top)} (${plan.name})` : tableLabel(top),
      top,
    })),
  );
}

export function layoutTableLookup(
  tables: ReadonlyArray<LayoutTable>,
): (box: WorldBox) => LayoutTable | null {
  const tops = tables.map((table) => table.top);
  const byTop = new Map(tables.map((table) => [table.top, table]));
  return (box) => {
    const home = homeTable(box, tops);
    return home === null ? null : (byTop.get(home) ?? null);
  };
}

export function layoutLocation(x: number, z: number): string {
  return `X ${studsText(x)}, Z ${studsText(z)} studs`;
}

export function objectCount(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "object" : "objects"}`;
}

export function groupLayoutObjects(
  objects: ReadonlyArray<LayoutObject>,
  tables: ReadonlyArray<LayoutTable>,
  grouping: LayoutGrouping,
  query: string,
): ReadonlyArray<LayoutObjectGroup> {
  const words = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const matching = objects.filter((object) => {
    if (words.length === 0) return true;
    const text = [object.name, object.detail, object.tableName, object.group ?? ""]
      .join(" ")
      .toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
  const groups = new Map<string, { id: string; name: string; objects: LayoutObject[] }>();
  const add = (id: string, name: string, object: LayoutObject): void => {
    const group = groups.get(id);
    if (group) group.objects.push(object);
    else groups.set(id, { id, name, objects: [object] });
  };
  switch (grouping) {
    case "table": {
      const names = new Map(tables.map((table) => [table.id, table.name]));
      for (const table of tables)
        groups.set(table.id, { id: table.id, name: table.name, objects: [] });
      for (const object of matching) {
        if (object.table !== null)
          add(object.table, names.get(object.table) ?? object.tableName, object);
      }
      for (const object of matching) {
        if (object.table === null) add("off-table", "Not on a table", object);
      }
      break;
    }
    case "type":
      for (const kind of TYPE_ORDER) {
        for (const object of matching) {
          if (object.kind === kind) add(kind, LAYOUT_OBJECT_TYPES[kind], object);
        }
      }
      break;
    default: {
      const unhandled: never = grouping;
      throw new Error(`unhandled grouping ${String(unhandled)}`);
    }
  }
  return [...groups.values()].filter((group) => group.objects.length > 0);
}
