import {
  REAL_SET_INPUTS_FORMAT,
  type CrosswalkFile,
  type CrosswalkSourcePin,
  type RealSetInputsFile,
} from "@brr/schema/bundle";
import type { AssemblyCompositionsFile } from "./assembly-compositions.ts";
import type { RealSets } from "./real-sets.ts";

export interface RealSetInputsSources {
  readonly sets: Iterable<string>;
  readonly realSets: Pick<
    RealSets,
    "inventories" | "familyOf" | "mouldOf" | "mouldVariants" | "categoryOf" | "ldrawOf"
  >;
  readonly crosswalk: CrosswalkFile;
  readonly compositions: AssemblyCompositionsFile;
  readonly compositionsSha256: string;
  readonly sources: Readonly<Record<string, CrosswalkSourcePin>>;
}

interface InventoryLine {
  readonly part: string;
  readonly color: number;
  readonly quantity: number;
}

function byPartThenColor(a: InventoryLine, b: InventoryLine): number {
  if (a.part !== b.part) return a.part < b.part ? -1 : 1;
  return a.color - b.color;
}

export function deriveRealSetInputs(inputs: RealSetInputsSources): RealSetInputsFile {
  const { inventories, familyOf, mouldOf, mouldVariants, categoryOf, ldrawOf } = inputs.realSets;
  const listed = [...new Set(inputs.sets)].toSorted().flatMap((set) => {
    const inventory = inventories.setInventory(set);
    if (inventory === null) return [];
    const lines = [...inventory.parts].flatMap(([part, byColor]) =>
      [...byColor].map(([color, count]) => ({ part, color, quantity: count.quantity })),
    );
    return [{ set, inventory, lines: lines.toSorted(byPartThenColor) }];
  });
  const setSide = new Set(listed.flatMap(({ lines }) => lines.map((line) => line.part)));
  const byAssembly = new Map(
    inputs.compositions.compositions.map((entry) => [entry.assembly, entry.components]),
  );
  const assemblies = [...setSide].filter((part) => byAssembly.has(part)).toSorted();
  for (const assembly of assemblies) {
    for (const component of byAssembly.get(assembly) ?? []) setSide.add(component.part);
  }
  const modelSide = Object.values(inputs.crosswalk.parts).flatMap((entry) =>
    entry.rebrickable === null ? [] : [entry.rebrickable],
  );
  const named = new Set([...setSide, ...modelSide]);
  const namedMoulds = new Set([...named].map(mouldOf));
  for (const part of mouldVariants()) if (namedMoulds.has(mouldOf(part))) named.add(part);
  for (const part of named) {
    named.add(familyOf(part));
    named.add(mouldOf(part));
  }
  const rebrickable = [...named].toSorted();
  const indexOf = new Map(rebrickable.map((part, index) => [part, index]));
  const index = (part: string): number => {
    const found = indexOf.get(part);
    if (found === undefined) throw new Error(`${part} isn't in the real-set part table`);
    return found;
  };
  const components = assemblies.flatMap((assembly) => byAssembly.get(assembly) ?? []);
  return {
    format: REAL_SET_INPUTS_FORMAT,
    sources: { ...inputs.sources },
    compositions: inputs.compositionsSha256,
    parts: {
      rebrickable,
      family: rebrickable.map((part) => index(familyOf(part))),
      mould: rebrickable.map((part) => index(mouldOf(part))),
      category: rebrickable.map((part) => categoryOf(part)),
      ldraw: rebrickable.map((part) => (setSide.has(part) ? ldrawOf(part) : null)),
    },
    sets: {
      number: listed.map(({ set }) => set),
      inventory: listed.map(({ inventory }) => inventory.id),
      version: listed.map(({ inventory }) => inventory.version),
      lines: listed.map(({ lines }) => lines.length),
    },
    lines: {
      part: listed.flatMap(({ lines }) => lines.map((line) => index(line.part))),
      color: listed.flatMap(({ lines }) => lines.map((line) => line.color)),
      quantity: listed.flatMap(({ lines }) => lines.map((line) => line.quantity)),
    },
    assemblies: {
      part: assemblies.map(index),
      components: assemblies.map((assembly) => byAssembly.get(assembly)?.length ?? 0),
    },
    components: {
      part: components.map((component) => index(component.part)),
      color: components.map((component) => component.color),
      quantity: components.map((component) => component.quantity),
    },
  };
}
