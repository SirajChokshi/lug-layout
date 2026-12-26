import { readFile } from "node:fs/promises";
import { Sha256Hex, type CrosswalkFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";
import type { CsvRecord } from "./csv.ts";
import {
  expandsToComponents,
  LDRAW_NAMESPACE,
  type ApiColor,
  type LdrawPartFacts,
} from "./crosswalk.ts";

export const ASSEMBLY_COMPOSITIONS_FORMAT = 1;

const LDRAW_MAIN_COLOUR = 16;
const MIN_ASSEMBLY_COMPONENTS = 2;
const HIPS_AND_LEGS = /^Hips and (?<legs>.+) Legs$/u;
const HIPS_AND_LEGS_PREFIX = "Hips and ";
const HIPS_AND_LEGS_GRAMMAR = "Hips and {Rebrickable colour} Legs";
const HIPS_NAME = "Hips";
const LEG_NAMES = ["Leg, Right", "Leg, Left"] as const;
const PLAIN_TORSO = /^Torso, (?<arms>[^,]+?) Arms(?:, (?<hands>[^,]+)| and) Hands \[Plain\]$/u;
const PLAIN_TORSO_NAME = "Torso [Plain]";
const ARM_NAMES = ["Arm, Right", "Arm, Left"] as const;
const HAND_NAME = "Minifig Hand";
const HANDS_ON_A_TORSO = 2;

const Integer = v.pipe(v.number(), v.integer());

const AssemblyComponent = v.strictObject({
  part: v.string(),
  color: v.nullable(Integer),
  quantity: v.pipe(Integer, v.minValue(1)),
});
export type AssemblyComponent = v.InferOutput<typeof AssemblyComponent>;

const ShortcutSource = v.strictObject({
  kind: v.literal("ldraw-shortcut"),
  file: v.string(),
  commit: v.string(),
  archive: Sha256Hex,
});

const NameSource = v.strictObject({
  kind: v.literal("rebrickable-name"),
  record: v.strictObject({ part_num: v.string(), name: v.string(), part_cat_id: v.string() }),
  parts: Sha256Hex,
  legs: v.strictObject({ name: v.string(), id: Integer }),
  colors: Sha256Hex,
});

const NamedColor = v.strictObject({ name: v.string(), id: Integer });

const TorsoNameSource = v.strictObject({
  kind: v.literal("rebrickable-torso-name"),
  record: v.strictObject({ part_num: v.string(), name: v.string(), part_cat_id: v.string() }),
  parts: Sha256Hex,
  arms: NamedColor,
  hands: NamedColor,
  colors: Sha256Hex,
});

const AssemblyComposition = v.strictObject({
  assembly: v.string(),
  components: v.array(AssemblyComponent),
  source: v.variant("kind", [ShortcutSource, NameSource, TorsoNameSource]),
  status: v.literal("unverified"),
});
export type AssemblyComposition = v.InferOutput<typeof AssemblyComposition>;

const ReportedAssembly = v.strictObject({ assembly: v.string(), reason: v.string() });
export type ReportedAssembly = v.InferOutput<typeof ReportedAssembly>;

export const AssemblyCompositionsFile = v.strictObject({
  format: v.literal(ASSEMBLY_COMPOSITIONS_FORMAT),
  compositions: v.array(AssemblyComposition),
  reported: v.array(ReportedAssembly),
});
export type AssemblyCompositionsFile = v.InferOutput<typeof AssemblyCompositionsFile>;

export interface CompositionPins {
  readonly parts: string;
  readonly colors: string;
  readonly ldraw: { readonly commit: string; readonly archive: string };
}

export interface AssemblyCompositionInputs {
  readonly assemblies: Iterable<string>;
  readonly crosswalk: CrosswalkFile;
  readonly ldrawParts: ReadonlyMap<string, LdrawPartFacts>;
  readonly ldrawOf: (rebrickablePart: string) => string | null;
  readonly parts: ReadonlyArray<CsvRecord>;
  readonly colors: ReadonlyArray<ApiColor>;
  readonly pins: CompositionPins;
}

type Found = AssemblyComposition | ReportedAssembly | null;

function ldrawPartFile(id: string): string {
  return `parts/${id}.dat`;
}

function pushTo<K, T>(map: Map<K, T[]>, key: K, value: T): void {
  map.set(key, [...(map.get(key) ?? []), value]);
}

function aggregated(
  components: ReadonlyArray<Omit<AssemblyComponent, "quantity">>,
): AssemblyComponent[] {
  const counted = new Map<string, AssemblyComponent>();
  for (const { part, color } of components) {
    const key = `${part}\u0000${color ?? ""}`;
    const seen = counted.get(key);
    counted.set(key, { part, color, quantity: (seen?.quantity ?? 0) + 1 });
  }
  return [...counted.values()];
}

class CompositionSources {
  private readonly records = new Map<string, CsvRecord>();
  private readonly partsByCategoryAndName = new Map<string, string[]>();
  private readonly colorsByName = new Map<string, number[]>();
  private readonly inputs: AssemblyCompositionInputs;

  constructor(inputs: AssemblyCompositionInputs) {
    this.inputs = inputs;
    for (const record of inputs.parts) {
      const part = record["part_num"] ?? "";
      this.records.set(part, record);
      pushTo(
        this.partsByCategoryAndName,
        this.categoryName(record["part_cat_id"], record["name"]),
        part,
      );
    }
    for (const color of inputs.colors) pushTo(this.colorsByName, color.name, color.id);
  }

  private onlyColorNamed(name: string): number | undefined {
    const colors = this.colorsByName.get(name) ?? [];
    return colors.length === 1 ? colors[0] : undefined;
  }

  private onlyPartNamed(category: string, name: string): string | undefined {
    const parts = this.partsByCategoryAndName.get(this.categoryName(category, name)) ?? [];
    return parts.length === 1 ? parts[0] : undefined;
  }

  private categoryName(category: string | undefined, name: string | undefined): string {
    return `${category ?? ""}\u0000${name ?? ""}`;
  }

  fromShortcut(assembly: string): Found {
    const ldraw = this.inputs.ldrawOf(assembly);
    if (ldraw === null) return null;
    const id = ldraw.slice(LDRAW_NAMESPACE.length);
    const facts = this.inputs.ldrawParts.get(id);
    if (!expandsToComponents(facts) || (facts?.components.length ?? 0) < MIN_ASSEMBLY_COMPONENTS) {
      return null;
    }
    const components: Array<Omit<AssemblyComponent, "quantity">> = [];
    for (const component of facts?.components ?? []) {
      const part = this.inputs.crosswalk.parts[`${LDRAW_NAMESPACE}${component.id}`]?.rebrickable;
      if (part === undefined || part === null) {
        return {
          assembly,
          reason: `LDraw shortcut ${id}'s component ${component.id} has no Rebrickable part`,
        };
      }
      if (component.color === LDRAW_MAIN_COLOUR) {
        components.push({ part, color: null });
        continue;
      }
      const color = this.inputs.crosswalk.colors[String(component.color)]?.rebrickable;
      if (color === undefined || color === null) {
        return {
          assembly,
          reason: `LDraw shortcut ${id}'s component ${component.id} is in LDraw colour ${component.color}, which has no Rebrickable colour`,
        };
      }
      components.push({ part, color });
    }
    return {
      assembly,
      components: aggregated(components),
      source: {
        kind: "ldraw-shortcut",
        file: ldrawPartFile(id),
        commit: this.inputs.pins.ldraw.commit,
        archive: this.inputs.pins.ldraw.archive,
      },
      status: "unverified",
    };
  }

  fromTorsoName(assembly: string): Found {
    const record = this.records.get(assembly);
    const name = record?.["name"] ?? "";
    const named = PLAIN_TORSO.exec(name)?.groups;
    const armsName = named?.["arms"];
    if (record === undefined || armsName === undefined) return null;
    const handsName = named?.["hands"] ?? armsName;
    const armsColor = this.onlyColorNamed(armsName);
    const handsColor = this.onlyColorNamed(handsName);
    if (armsColor === undefined || handsColor === undefined) {
      return {
        assembly,
        reason: `"${name}" names no single Rebrickable colour for its arms or hands`,
      };
    }
    const category = record["part_cat_id"] ?? "";
    const torso = this.onlyPartNamed(category, PLAIN_TORSO_NAME);
    const arms = ARM_NAMES.map((arm) => this.onlyPartNamed(category, arm));
    const hand = this.onlyPartNamed(category, HAND_NAME);
    const soldArms = arms.filter((arm) => arm !== undefined);
    if (torso === undefined || hand === undefined || soldArms.length !== arms.length) {
      return {
        assembly,
        reason: `no single plain torso, arm or hand in Rebrickable category ${category}`,
      };
    }
    return {
      assembly,
      components: [
        { part: torso, color: null, quantity: 1 },
        ...soldArms.map((part) => ({ part, color: armsColor, quantity: 1 })),
        { part: hand, color: handsColor, quantity: HANDS_ON_A_TORSO },
      ],
      source: {
        kind: "rebrickable-torso-name",
        record: { part_num: assembly, name, part_cat_id: category },
        parts: this.inputs.pins.parts,
        arms: { name: armsName, id: armsColor },
        hands: { name: handsName, id: handsColor },
        colors: this.inputs.pins.colors,
      },
      status: "unverified",
    };
  }

  fromName(assembly: string): Found {
    const record = this.records.get(assembly);
    const name = record?.["name"] ?? "";
    const legsName = HIPS_AND_LEGS.exec(name)?.groups?.["legs"];
    if (record === undefined || legsName === undefined) {
      return name.startsWith(HIPS_AND_LEGS_PREFIX)
        ? { assembly, reason: `"${name}" doesn't fit "${HIPS_AND_LEGS_GRAMMAR}"` }
        : null;
    }
    const legs = this.colorsByName.get(legsName) ?? [];
    const [legsColor] = legs;
    if (legs.length !== 1 || legsColor === undefined) {
      return { assembly, reason: `"${legsName}" in "${name}" names no single Rebrickable colour` };
    }
    const category = record["part_cat_id"] ?? "";
    const named = [HIPS_NAME, ...LEG_NAMES].map((partName) => ({
      partName,
      parts: this.partsByCategoryAndName.get(this.categoryName(category, partName)) ?? [],
    }));
    const unnamed = named.find(({ parts }) => parts.length !== 1);
    if (unnamed !== undefined) {
      return {
        assembly,
        reason: `no single part named "${unnamed.partName}" in Rebrickable category ${category}`,
      };
    }
    const [hips, ...legParts] = named.flatMap(({ parts }) => parts);
    if (hips === undefined) return null;
    return {
      assembly,
      components: [
        { part: hips, color: null, quantity: 1 },
        ...legParts.map((part) => ({ part, color: legsColor, quantity: 1 })),
      ],
      source: {
        kind: "rebrickable-name",
        record: { part_num: assembly, name, part_cat_id: category },
        parts: this.inputs.pins.parts,
        legs: { name: legsName, id: legsColor },
        colors: this.inputs.pins.colors,
      },
      status: "unverified",
    };
  }
}

function isComposition(found: Found): found is AssemblyComposition {
  return found !== null && "components" in found;
}

export function deriveAssemblyCompositions(
  inputs: AssemblyCompositionInputs,
): AssemblyCompositionsFile {
  const sources = new CompositionSources(inputs);
  const compositions: AssemblyComposition[] = [];
  const reported: ReportedAssembly[] = [];
  for (const assembly of [...new Set(inputs.assemblies)].toSorted()) {
    const shortcut = sources.fromShortcut(assembly);
    if (isComposition(shortcut)) {
      compositions.push(shortcut);
      continue;
    }
    const named = sources.fromName(assembly) ?? sources.fromTorsoName(assembly);
    if (isComposition(named)) {
      compositions.push(named);
      continue;
    }
    const reason = shortcut ?? named;
    if (reason !== null) reported.push(reason);
  }
  return { format: ASSEMBLY_COMPOSITIONS_FORMAT, compositions, reported };
}

export async function readAssemblyCompositions(path: string): Promise<AssemblyCompositionsFile> {
  return decodedOrThrow(
    decode(AssemblyCompositionsFile, JSON.parse(await readFile(path, "utf8"))),
    path,
  );
}

export function compositionLookup(
  file: AssemblyCompositionsFile,
): (rebrickablePart: string) => ReadonlyArray<AssemblyComponent> | undefined {
  const byAssembly = new Map(file.compositions.map((entry) => [entry.assembly, entry.components]));
  return (part) => byAssembly.get(part);
}
