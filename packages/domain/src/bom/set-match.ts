import { isCustomPartId, type RealSetMatch } from "@brr/schema/bundle";
import { ONE_SHEET, catalogColor, resolveLines, type Crosswalk } from "./catalog-ids.ts";

export interface SetInventoryCount {
  readonly quantity: number;
}

export interface SetInventory {
  readonly id: string;
  readonly version: number;
  readonly parts: ReadonlyMap<string, ReadonlyMap<number, SetInventoryCount>>;
}

export interface AssemblyComponent {
  readonly part: string;
  readonly color: number | null;
  readonly quantity: number;
}

export interface ModelLine {
  readonly part: string;
  readonly ldrawColor: number;
  readonly quantity: number;
}

export interface SetMatchInputs {
  readonly set: string;
  readonly inventory: SetInventory | null;
  readonly lines: ReadonlyArray<ModelLine>;
  readonly crosswalk: Crosswalk;
  readonly familyOf: (rebrickablePart: string) => string;
  readonly ldrawOf: (rebrickablePart: string) => string | null;
  readonly categoryOf: (rebrickablePart: string) => number | null;
  readonly compositionOf: (rebrickablePart: string) => ReadonlyArray<AssemblyComponent> | undefined;
}

type Unmapped = RealSetMatch["unmapped"][number];
type Counts = Map<string, number>;

function key(part: string, color: number): string {
  return `${part}\u0000${color}`;
}

function split(entry: string): readonly [string, number] {
  const at = entry.indexOf("\u0000");
  return [entry.slice(0, at), Number(entry.slice(at + 1))];
}

function add(counts: Counts, entry: string, quantity: number): void {
  counts.set(entry, (counts.get(entry) ?? 0) + quantity);
}

function unmappedReason(part: string | null, color: number | null): Unmapped["reason"] {
  if (color === null) return part === null ? "part-and-color" : "color";
  return "part";
}

function modelCounts(inputs: SetMatchInputs): { counts: Counts; unmapped: Unmapped[] } {
  const counts: Counts = new Map();
  const unmapped: Unmapped[] = [];
  for (const line of resolveLines(inputs.lines, inputs.crosswalk)) {
    const base = { part: line.part, ldrawColor: line.ldrawColor, quantity: line.quantity };
    if (isCustomPartId(line.part)) {
      unmapped.push({ ...base, reason: "custom" });
      continue;
    }
    if (inputs.crosswalk.thirdParty?.has(line.part)) {
      unmapped.push({ ...base, reason: "third-party" });
      continue;
    }
    const entry = inputs.crosswalk.parts.get(line.part);
    const part = entry?.rebrickable ?? null;
    const color = catalogColor(inputs.crosswalk, entry, line.ldrawColor, "rebrickable");
    if (part === null || color === null) {
      unmapped.push({ ...base, reason: unmappedReason(part, color) });
      continue;
    }
    if (entry?.stickerSheet === true) counts.set(key(part, color), ONE_SHEET);
    else add(counts, key(part, color), line.quantity);
  }
  return { counts, unmapped };
}

function inventoryCounts(inventory: SetInventory): Counts {
  const counts: Counts = new Map();
  for (const [part, byColor] of inventory.parts) {
    for (const [color, count] of byColor) add(counts, key(part, color), count.quantity);
  }
  return counts;
}

function cancel(model: Counts, set: Counts, from: string, to: string): number {
  const matched = Math.min(model.get(from) ?? 0, set.get(to) ?? 0);
  if (matched === 0) return 0;
  model.set(from, (model.get(from) ?? 0) - matched);
  set.set(to, (set.get(to) ?? 0) - matched);
  return matched;
}

function byFamily(counts: Counts, familyOf: (part: string) => string): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const entry of counts.keys()) {
    const [part, color] = split(entry);
    const family = key(familyOf(part), color);
    grouped.set(family, [...(grouped.get(family) ?? []), entry]);
  }
  return grouped;
}

function matchStages(model: Counts, set: Counts, familyOf: (part: string) => string): number {
  let matched = 0;
  for (const entry of model.keys()) matched += cancel(model, set, entry, entry);
  const setFamilies = byFamily(set, familyOf);
  for (const [family, entries] of byFamily(model, familyOf)) {
    for (const from of entries) {
      for (const to of setFamilies.get(family) ?? []) matched += cancel(model, set, from, to);
    }
  }
  return matched;
}

function decomposeAssemblies(set: Counts, compositionOf: SetMatchInputs["compositionOf"]): boolean {
  const assemblies = [...set].flatMap(([entry, quantity]) => {
    if (quantity <= 0) return [];
    const [part, color] = split(entry);
    const components = compositionOf(part);
    return components === undefined ? [] : [{ entry, color, quantity, components }];
  });
  for (const { entry, color, quantity, components } of assemblies) {
    set.set(entry, 0);
    for (const component of components) {
      add(set, key(component.part, component.color ?? color), component.quantity * quantity);
    }
  }
  return assemblies.length > 0;
}

function remaining(counts: Counts): Array<{ part: string; color: number; quantity: number }> {
  return [...counts]
    .filter(([, quantity]) => quantity > 0)
    .map(([entry, quantity]) => {
      const [part, color] = split(entry);
      return { part, color, quantity };
    })
    .toSorted((a, b) => (a.part === b.part ? a.color - b.color : a.part < b.part ? -1 : 1));
}

export function setMatch(inputs: SetMatchInputs): RealSetMatch {
  const { counts: model, unmapped } = modelCounts(inputs);
  if (!inputs.inventory) {
    return {
      set: inputs.set,
      inventory: null,
      verdict: "no-inventory",
      matched: 0,
      missing: [],
      surplus: [],
      unmapped,
    };
  }
  const set = inventoryCounts(inputs.inventory);
  let matched = matchStages(model, set, inputs.familyOf);
  if (decomposeAssemblies(set, inputs.compositionOf)) {
    matched += matchStages(model, set, inputs.familyOf);
  }
  const missing = remaining(model).map((line) => ({
    ...line,
    category: inputs.categoryOf(line.part),
  }));
  const surplus = remaining(set).map((line) => ({
    ...line,
    category: inputs.categoryOf(line.part),
    ldraw: inputs.ldrawOf(line.part),
  }));
  return {
    set: inputs.set,
    inventory: { id: inputs.inventory.id, version: inputs.inventory.version },
    verdict: missing.length > 0 ? "fails" : surplus.length > 0 ? "buildable" : "exact",
    matched,
    missing,
    surplus,
    unmapped,
  };
}
