import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crosswalkMaps } from "@brr/catalog/crosswalk";
import type { Crosswalk } from "@brr/domain/catalog-ids";
import { standInsOf } from "@brr/domain/real-element-stand-ins";
import { realElementsOf } from "@brr/domain/real-elements";
import { setMatch, type ModelLine } from "@brr/domain/set-match";
import type { CrosswalkFile, ElementExistence, RealElementStandIn } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";
import { MANIFEST_FILE } from "../publish.ts";
import {
  compositionLookup,
  type AssemblyComponent,
  type AssemblyCompositionsFile,
} from "./assembly-compositions.ts";
import type { CsvRecord } from "./csv.ts";
import type { LdrawPartFacts } from "./crosswalk.ts";
import { MOULD_RELATION, RelaxedFamilies } from "./element-existence.ts";
import { ldrawPartOf } from "./inventory-errata.ts";
import { SetInventories, type InventoryTables } from "./set-inventory.ts";

const ModelEntries = v.object({
  models: v.array(v.looseObject({ name: v.string(), file: v.string() })),
});

const ModelInstances = v.object({
  parts: v.array(v.string()),
  instances: v.object({
    part: v.array(v.pipe(v.number(), v.integer(), v.minValue(0))),
    color: v.array(v.pipe(v.number(), v.integer())),
  }),
});

export interface RealSetInputs {
  readonly crosswalk: CrosswalkFile;
  readonly ldrawParts: ReadonlyMap<string, LdrawPartFacts>;
  readonly partCategories: ReadonlyMap<string, string>;
  readonly relationships: ReadonlyArray<CsvRecord>;
  readonly tables: InventoryTables;
  readonly setOf: ReadonlyMap<string, string>;
  readonly compositions: AssemblyCompositionsFile;
}

export interface RealSets {
  readonly setOf: ReadonlyMap<string, string>;
  readonly inventories: SetInventories;
  readonly crosswalk: Crosswalk;
  readonly familyOf: (part: string) => string;
  readonly mouldOf: (part: string) => string;
  readonly mouldVariants: () => Iterable<string>;
  readonly ldrawOf: (part: string) => string | null;
  readonly categoryOf: (part: string) => number | null;
  readonly compositionOf: (part: string) => ReadonlyArray<AssemblyComponent> | undefined;
}

export function realSets(inputs: RealSetInputs): RealSets {
  const families = new RelaxedFamilies(inputs.relationships);
  const moulds = new RelaxedFamilies(inputs.relationships, [MOULD_RELATION]);
  const ldrawOf = new Map<string, string | null>();
  return {
    setOf: inputs.setOf,
    inventories: new SetInventories(inputs.tables),
    crosswalk: crosswalkMaps(inputs.crosswalk, []),
    familyOf: (part) => families.root(part),
    mouldOf: (part) => moulds.root(part),
    mouldVariants: () => moulds.members(),
    ldrawOf: (part) => {
      if (!ldrawOf.has(part)) {
        ldrawOf.set(part, ldrawPartOf(inputs.crosswalk, inputs.ldrawParts, part));
      }
      return ldrawOf.get(part) ?? null;
    },
    categoryOf: (part) => {
      const category = inputs.partCategories.get(part);
      return category === undefined || category === "" ? null : Number(category);
    },
    compositionOf: compositionLookup(inputs.compositions),
  };
}

function modelLines(model: v.InferOutput<typeof ModelInstances>): ReadonlyArray<ModelLine> {
  const counts = new Map<string, { part: string; ldrawColor: number; quantity: number }>();
  model.instances.part.forEach((index, i) => {
    const part = model.parts[index];
    const ldrawColor = model.instances.color[i];
    if (part === undefined || ldrawColor === undefined) {
      throw new RangeError(`instance ${i} names no part or colour`);
    }
    const key = `${part}\u0000${ldrawColor}`;
    const line = counts.get(key) ?? { part, ldrawColor, quantity: 0 };
    line.quantity++;
    counts.set(key, line);
  });
  return [...counts.values()];
}

function standInKey({ part, color, set, line }: RealElementStandIn): string {
  return [part, color, set, line.part, line.color, line.quantity, line.category].join("\u0000");
}

function byPartColorAndSet(a: RealElementStandIn, b: RealElementStandIn): number {
  if (a.part !== b.part) return a.part < b.part ? -1 : 1;
  if (a.color !== b.color) return a.color - b.color;
  if (a.set !== b.set) return a.set < b.set ? -1 : 1;
  return a.line.part < b.line.part ? -1 : a.line.part > b.line.part ? 1 : 0;
}

export async function attachRealSets(
  directory: string,
  sets: RealSets,
  existence: ElementExistence,
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const manifest: Record<string, unknown> = JSON.parse(await readFile(manifestPath, "utf8"));
  const { models } = decodedOrThrow(decode(ModelEntries, manifest), manifestPath);
  const standIns = new Map<string, RealElementStandIn>();
  const matched = await Promise.all(
    models.map(async (model) => {
      const set = sets.setOf.get(model.name);
      if (set === undefined) return model;
      const path = join(directory, model.file);
      const compiled = decodedOrThrow(
        decode(ModelInstances, JSON.parse(await readFile(path, "utf8"))),
        path,
      );
      const lines = modelLines(compiled);
      const realSet = setMatch({
        set,
        inventory: sets.inventories.setInventory(set),
        lines,
        crosswalk: sets.crosswalk,
        familyOf: sets.familyOf,
        ldrawOf: sets.ldrawOf,
        categoryOf: sets.categoryOf,
        compositionOf: sets.compositionOf,
      });
      for (const standIn of standInsOf(realElementsOf(lines, sets.crosswalk, existence), realSet)) {
        standIns.set(standInKey(standIn), standIn);
      }
      return { ...model, realSet };
    }),
  );
  const realElementStandIns = [...standIns.values()].toSorted(byPartColorAndSet);
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, models: matched, realElementStandIns }, null, 2)}\n`,
  );
}
