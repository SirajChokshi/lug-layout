import type { PlanRegion, TableType } from "@brr/domain";
import { lduFromMm } from "@brr/math";
import { cmText } from "../edit/size-labels.ts";
import type { BroughtTables } from "./bom-service.ts";

function cm(mm: number): string {
  return cmText(lduFromMm(mm));
}

export function broughtTableCount(tables: ReadonlyArray<BroughtTables>): number {
  return tables.reduce((count, { names }) => count + names.length, 0);
}

export function tablesBroughtBy(
  plans: ReadonlyArray<PlanRegion>,
  types: ReadonlyArray<TableType>,
  builder: number | null,
): ReadonlyArray<BroughtTables> {
  const names = new Map<string, string[]>();
  for (const plan of plans) {
    for (const table of plan.footprint.tables) {
      if ((table.owner ?? null) !== builder) continue;
      const { width, depth } = table.rect;
      const size = `${cm(Math.max(width, depth))} × ${cm(Math.min(width, depth))} cm, ${cm(table.heightMm)} cm high`;
      const type = types.find(({ id }) => id === table.typeId);
      const what = type ? `${type.name}, ${size}` : size;
      const name = plans.length > 1 ? `${table.name} in ${plan.name}` : table.name;
      const known = names.get(what);
      if (known) known.push(name);
      else names.set(what, [name]);
    }
  }
  return [...names].map(([what, listed]) => ({ what, names: listed }));
}
