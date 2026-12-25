import {
  ELEMENT_EXISTENCE_FORMAT,
  NO_ELEMENT_FAMILY,
  type CrosswalkFile,
  type CrosswalkSourcePin,
  type ElementExistenceFile,
} from "@brr/schema/bundle";
import type { CsvRecord } from "./csv.ts";
import type { InventoryColorCounts } from "./library-parts.ts";

export const MOULD_RELATION = "M";
const RELAXED_RELATIONS = ["P", MOULD_RELATION] as const;
type RelaxedRelation = (typeof RELAXED_RELATIONS)[number];

export interface ElementExistenceInputs {
  readonly crosswalk: CrosswalkFile;
  readonly inventoryColors: InventoryColorCounts;
  readonly elements: ReadonlyArray<CsvRecord>;
  readonly relationships: ReadonlyArray<CsvRecord>;
}

interface ElementExistenceReport {
  readonly parts: number;
  readonly produced: number;
  readonly elementsOnly: number;
  readonly relative: number;
  readonly families: number;
  readonly withoutColor: number;
}

export interface DerivedElementExistence {
  readonly file: ElementExistenceFile;
  readonly report: ElementExistenceReport;
}

interface ListedPart {
  readonly rebrickable: string;
  readonly produced: ReadonlyArray<number>;
  readonly family: string | null;
}

export class RelaxedFamilies {
  private readonly parent = new Map<string, string>();
  private readonly nodes = new Set<string>();

  constructor(
    relationships: ReadonlyArray<CsvRecord>,
    relations: ReadonlyArray<RelaxedRelation> = RELAXED_RELATIONS,
  ) {
    for (const row of relationships) {
      if (!relations.some((relation) => relation === row["rel_type"])) continue;
      this.join(row["child_part_num"] ?? "", row["parent_part_num"] ?? "");
    }
  }

  root(part: string): string {
    let root = part;
    for (let next = this.parent.get(root); next !== undefined; next = this.parent.get(root)) {
      root = next;
    }
    for (let node = part; node !== root;) {
      const next = this.parent.get(node) ?? root;
      this.parent.set(node, root);
      node = next;
    }
    return root;
  }

  members(): Iterable<string> {
    return this.nodes;
  }

  private join(a: string, b: string): void {
    this.nodes.add(a);
    this.nodes.add(b);
    const rootA = this.root(a);
    const rootB = this.root(b);
    if (rootA === rootB) return;
    if (rootA < rootB) this.parent.set(rootB, rootA);
    else this.parent.set(rootA, rootB);
  }
}

function producedPairs(inputs: ElementExistenceInputs): {
  readonly produced: ReadonlyMap<string, ReadonlySet<number>>;
  readonly elementsOnly: number;
} {
  const produced = new Map<string, Set<number>>();
  const add = (part: string, color: number): boolean => {
    const colors = produced.get(part) ?? new Set<number>();
    produced.set(part, colors);
    if (colors.has(color)) return false;
    colors.add(color);
    return true;
  };
  for (const [part, colors] of inputs.inventoryColors) {
    for (const color of colors.keys()) add(part, color);
  }
  let elementsOnly = 0;
  for (const row of inputs.elements) {
    const color = Number(row["color_id"]);
    if (!Number.isInteger(color)) throw new Error(`element ${row["element_id"]} has no colour id`);
    if (add(row["part_num"] ?? "", color)) elementsOnly++;
  }
  return { produced, elementsOnly };
}

function familyColors(
  families: RelaxedFamilies,
  produced: ReadonlyMap<string, ReadonlySet<number>>,
): ReadonlyMap<string, ReadonlySet<number>> {
  const byRoot = new Map<string, Set<number>>();
  for (const member of families.members()) {
    const root = families.root(member);
    const colors = byRoot.get(root) ?? new Set<number>();
    for (const color of produced.get(member) ?? []) colors.add(color);
    byRoot.set(root, colors);
  }
  return byRoot;
}

function mappedParts(crosswalk: CrosswalkFile): ReadonlyArray<string> {
  const parts = new Set<string>();
  for (const entry of Object.values(crosswalk.parts)) {
    if (entry.rebrickable !== null) parts.add(entry.rebrickable);
  }
  return [...parts].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function ascending(colors: Iterable<number>): ReadonlyArray<number> {
  return [...colors].toSorted((a, b) => a - b);
}

function relativeCount(
  part: ListedPart,
  families: ReadonlyMap<string, ReadonlySet<number>>,
): number {
  const family = part.family === null ? undefined : families.get(part.family);
  return [...(family ?? [])].filter((color) => !part.produced.includes(color)).length;
}

export function deriveElementExistence(
  inputs: ElementExistenceInputs,
  sources: Readonly<Record<string, CrosswalkSourcePin>>,
): DerivedElementExistence {
  const { produced, elementsOnly } = producedPairs(inputs);
  const families = new RelaxedFamilies(inputs.relationships);
  const colorsByFamily = familyColors(families, produced);
  const listed: ListedPart[] = mappedParts(inputs.crosswalk).map((rebrickable) => {
    const root = families.root(rebrickable);
    return {
      rebrickable,
      produced: ascending(produced.get(rebrickable) ?? []),
      family: colorsByFamily.has(root) ? root : null,
    };
  });
  const familyRoots = [
    ...new Set(listed.flatMap((part) => (part.family === null ? [] : [part.family]))),
  ];
  const familyIndex = new Map(familyRoots.map((root, index) => [root, index]));
  const familyColorLists = familyRoots.map((root) => ascending(colorsByFamily.get(root) ?? []));
  return {
    file: {
      format: ELEMENT_EXISTENCE_FORMAT,
      sources,
      relaxedRelations: [...RELAXED_RELATIONS],
      parts: {
        rebrickable: listed.map((part) => part.rebrickable),
        colorCount: listed.map((part) => part.produced.length),
        colors: listed.flatMap((part) => part.produced),
        family: listed.map((part) =>
          part.family === null
            ? NO_ELEMENT_FAMILY
            : (familyIndex.get(part.family) ?? NO_ELEMENT_FAMILY),
        ),
      },
      families: {
        colorCount: familyColorLists.map((colors) => colors.length),
        colors: familyColorLists.flat(),
      },
    },
    report: {
      parts: listed.length,
      produced: listed.reduce((total, part) => total + part.produced.length, 0),
      elementsOnly,
      relative: listed.reduce((total, part) => total + relativeCount(part, colorsByFamily), 0),
      families: familyRoots.length,
      withoutColor: listed.filter(
        (part) => part.produced.length + relativeCount(part, colorsByFamily) === 0,
      ).length,
    },
  };
}
