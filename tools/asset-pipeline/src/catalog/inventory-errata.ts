import type { CrosswalkFile, ElementExistence, OmrErratum } from "@brr/schema/bundle";
import type { CsvRecord } from "./csv.ts";
import { LDRAW_NAMESPACE, type LdrawPartFacts } from "./crosswalk.ts";
import type { LineEdit, NativePartUse } from "./native-omr-errata.ts";

const INHERITED_COLOR = 16;
const MAX_DEPTH = 64;

export interface InventoryErrataModel {
  readonly name: string;
  readonly file: string;
  readonly sha256: string;
  readonly set: string;
  readonly uses: ReadonlyArray<NativePartUse>;
}

export interface InventoryErrataInputs {
  readonly models: ReadonlyArray<InventoryErrataModel>;
  readonly sameComponents: ReadonlyArray<ReadonlyArray<string>>;
  readonly crosswalk: CrosswalkFile;
  readonly ldrawParts: ReadonlyMap<string, LdrawPartFacts>;
  readonly partCategories: ReadonlyMap<string, string>;
  readonly relationships: ReadonlyArray<CsvRecord>;
  readonly existence: ElementExistence;
  readonly inventories: ReadonlyArray<CsvRecord>;
  readonly inventoryParts: ReadonlyArray<CsvRecord>;
  readonly inventoryMinifigs: ReadonlyArray<CsvRecord>;
}

export interface SkippedPair {
  readonly model: string;
  readonly part: string;
  readonly ldrawColor: number;
  readonly quantity: number;
  readonly reason: string;
}

export interface ErratumDraft {
  readonly model: string;
  readonly file: string;
  readonly sha256: string;
  readonly line: number;
  readonly from: string;
  readonly edit: LineEdit;
  readonly evidence: OmrErratum["evidence"];
}

export interface InventoryErrata {
  readonly drafts: ReadonlyArray<ErratumDraft>;
  readonly skipped: ReadonlyArray<SkippedPair>;
}

interface InventoryCount {
  quantity: number;
  readonly rows: string[];
}

interface SetInventory {
  readonly id: string;
  readonly version: number;
  readonly parts: ReadonlyMap<string, ReadonlyMap<number, InventoryCount>>;
}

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

class InventoryRows {
  private readonly versions: Map<string, CsvRecord[]>;
  private readonly parts: Map<string, CsvRecord[]>;
  private readonly minifigs: Map<string, CsvRecord[]>;

  constructor(inputs: InventoryErrataInputs) {
    this.versions = groupBy(inputs.inventories, "set_num");
    this.parts = groupBy(inputs.inventoryParts, "inventory_id");
    this.minifigs = groupBy(inputs.inventoryMinifigs, "inventory_id");
  }

  setInventory(set: string): SetInventory | null {
    const first = this.firstVersion(set);
    if (!first) return null;
    const parts = new Map<string, Map<number, InventoryCount>>();
    this.addParts(first.id, 1, "", parts);
    for (const fig of this.minifigs.get(first.id) ?? []) {
      const figInventory = this.firstVersion(fig["fig_num"] ?? "");
      if (!figInventory) continue;
      const times = Number(fig["quantity"]);
      this.addParts(figInventory.id, times, `minifig ${fig["fig_num"]} ×${times}: `, parts);
    }
    return { id: first.id, version: first.version, parts };
  }

  private firstVersion(set: string): { id: string; version: number } | null {
    const [first] = (this.versions.get(set) ?? [])
      .map((row) => ({ id: row["id"] ?? "", version: Number(row["version"]) }))
      .toSorted((a, b) => a.version - b.version);
    return first ?? null;
  }

  private addParts(
    inventoryId: string,
    times: number,
    prefix: string,
    into: Map<string, Map<number, InventoryCount>>,
  ): void {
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

function ldrawColorOf(crosswalk: CrosswalkFile, rebrickable: number): number | null {
  const codes = Object.entries(crosswalk.colors)
    .filter(([, color]) => color.rebrickable === rebrickable)
    .map(([code]) => Number(code));
  const [only] = codes;
  return codes.length === 1 && only !== undefined ? only : null;
}

function colorName(crosswalk: CrosswalkFile, code: number): string {
  return crosswalk.colors[String(code)]?.name.replaceAll("_", " ") ?? `colour ${code}`;
}

function fileQuantities(
  uses: ReadonlyArray<NativePartUse>,
  crosswalk: CrosswalkFile,
  rebrickablePart: string,
): Map<number, number> {
  const quantities = new Map<number, number>();
  for (const use of uses) {
    if (crosswalk.parts[use.part]?.rebrickable !== rebrickablePart) continue;
    const color = crosswalk.colors[String(use.color)]?.rebrickable;
    if (color === null || color === undefined) continue;
    quantities.set(color, (quantities.get(color) ?? 0) + use.quantity);
  }
  return quantities;
}

function neverProducedComponents(
  use: NativePartUse,
  crosswalk: CrosswalkFile,
  existence: ElementExistence,
): ReadonlyArray<{ readonly part: string; readonly ldrawColor: number }> {
  const found: Array<{ part: string; ldrawColor: number }> = [];
  const expand = (part: string, ldrawColor: number, depth: number): void => {
    const components = crosswalk.parts[part]?.components ?? [];
    if (components.length === 0 || depth > MAX_DEPTH) {
      if (depth === 0) return;
      const rebrickablePart = crosswalk.parts[part]?.rebrickable ?? null;
      const rebrickableColor = crosswalk.colors[String(ldrawColor)]?.rebrickable ?? null;
      if (rebrickablePart === null || rebrickableColor === null) return;
      if (existence.status(rebrickablePart, rebrickableColor) === "never") {
        found.push({ part, ldrawColor });
      }
      return;
    }
    for (const component of components) {
      const color = component.color === INHERITED_COLOR ? ldrawColor : component.color;
      expand(component.part, color, depth + 1);
    }
  };
  expand(use.part, use.color, 0);
  return found;
}

type Relation = "revision" | "alternate" | "sibling-variant" | "same-components" | "same-category";

type ColourBasis = "beyond-file" | "file-lacks" | "file-lacks-with-enough";

const LETTER_REVISION = /^(\d+)[a-z]$/u;
const ASSEMBLY_VARIANT = /^(.+)c\d+$/u;
const MOVED_OR_ALIAS = /^(?:~Moved to |=)/u;

interface ColourTarget {
  readonly rebrickable: number;
  readonly ldraw: number;
  readonly count: InventoryCount;
  readonly basis: ColourBasis;
}

interface PartTarget {
  readonly rebrickable: string;
  readonly ldraw: string;
  readonly relation: Relation;
  readonly count: InventoryCount;
}

type Found<T> =
  | { readonly kind: "found"; readonly target: T }
  | { readonly kind: "none"; readonly reason: string };

const ALTERNATE = "A";
const SUB_PART = "B";

class Relations {
  private readonly alternates = new Set<string>();
  private readonly subParts = new Set<string>();
  private readonly componentGroup = new Map<string, number>();

  constructor(
    relationships: ReadonlyArray<CsvRecord>,
    sameComponents: ReadonlyArray<ReadonlyArray<string>>,
  ) {
    sameComponents.forEach((group, index) => {
      for (const part of group) this.componentGroup.set(part, index);
    });
    for (const row of relationships) {
      const pairs =
        row["rel_type"] === ALTERNATE
          ? this.alternates
          : row["rel_type"] === SUB_PART
            ? this.subParts
            : null;
      if (pairs === null) continue;
      pairs.add(`${row["child_part_num"]}\u0000${row["parent_part_num"]}`);
      pairs.add(`${row["parent_part_num"]}\u0000${row["child_part_num"]}`);
    }
  }

  oneHoldsTheOther(fromRebrickable: string, toRebrickable: string): boolean {
    return this.subParts.has(`${fromRebrickable}\u0000${toRebrickable}`);
  }

  between(
    fromRebrickable: string,
    fromLdraw: string,
    toRebrickable: string,
    toLdraw: string,
  ): Relation | null {
    const fromRevision = LETTER_REVISION.exec(fromRebrickable)?.[1];
    if (fromRevision !== undefined && fromRevision === LETTER_REVISION.exec(toRebrickable)?.[1]) {
      return "revision";
    }
    if (this.alternates.has(`${fromRebrickable}\u0000${toRebrickable}`)) return "alternate";
    const fromId = fromLdraw.slice(LDRAW_NAMESPACE.length);
    const toId = toLdraw.slice(LDRAW_NAMESPACE.length);
    const fromBase = ASSEMBLY_VARIANT.exec(fromId)?.[1];
    if (fromBase !== undefined && fromBase === ASSEMBLY_VARIANT.exec(toId)?.[1])
      return "sibling-variant";
    return this.sameComponents(fromLdraw, toLdraw) ? "same-components" : null;
  }

  private sameComponents(fromLdraw: string, toLdraw: string): boolean {
    const group = this.componentGroup.get(fromLdraw);
    return group !== undefined && group === this.componentGroup.get(toLdraw);
  }
}

function ldrawPartOf(
  crosswalk: CrosswalkFile,
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
  rebrickable: string,
): string | null {
  const ids = Object.entries(crosswalk.parts)
    .filter(([id, entry]) => {
      if (entry.rebrickable !== rebrickable || !id.startsWith(LDRAW_NAMESPACE)) return false;
      const title = ldrawParts.get(id.slice(LDRAW_NAMESPACE.length))?.title ?? "";
      return title !== "" && !MOVED_OR_ALIAS.test(title);
    })
    .map(([id]) => id);
  const [only] = ids;
  return ids.length === 1 && only !== undefined ? only : null;
}

interface PairContext {
  readonly use: NativePartUse;
  readonly rebrickablePart: string;
  readonly rebrickableColor: number;
  readonly inventory: SetInventory;
  readonly uses: ReadonlyArray<NativePartUse>;
}

function colourTarget(context: PairContext, crosswalk: CrosswalkFile): Found<ColourTarget> {
  const { use, rebrickablePart, rebrickableColor, inventory, uses } = context;
  const inSet = inventory.parts.get(rebrickablePart) ?? new Map<number, InventoryCount>();
  const inFile = fileQuantities(uses, crosswalk, rebrickablePart);
  const others = [...inSet].filter(([color]) => color !== rebrickableColor);
  const sameQuantity = others.filter(
    ([color, count]) => count.quantity - (inFile.get(color) ?? 0) === use.quantity,
  );
  const fileLacks = others.filter(([color]) => (inFile.get(color) ?? 0) === 0);
  const withEnough = fileLacks.filter(([, count]) => count.quantity >= use.quantity);
  const bases: ReadonlyArray<readonly [ColourBasis, typeof others]> = [
    ["beyond-file", sameQuantity],
    ["file-lacks", fileLacks],
    ["file-lacks-with-enough", withEnough],
  ];
  const chosen = bases.find(([, colours]) => colours.length === 1);
  const candidate = chosen?.[1][0];
  if (!chosen || !candidate) {
    return {
      kind: "none",
      reason:
        others.length === 0
          ? `the set's inventory lists ${rebrickablePart} in no other colour`
          : `the set's inventory lists ${rebrickablePart} in no single other colour as many times beyond the file, or that the file lacks, or that the file lacks with at least ${use.quantity} of it`,
    };
  }
  const [rebrickable, count] = candidate;
  const ldraw = ldrawColorOf(crosswalk, rebrickable);
  if (ldraw === null) {
    return { kind: "none", reason: `Rebrickable colour ${rebrickable} has no single LDraw colour` };
  }
  return { kind: "found", target: { rebrickable, ldraw, count, basis: chosen[0] } };
}

function partTarget(
  context: PairContext,
  inputs: InventoryErrataInputs,
  relations: Relations,
): Found<PartTarget> {
  const { use, rebrickablePart, rebrickableColor, inventory, uses } = context;
  const related: PartTarget[] = [];
  const sameCategory: PartTarget[] = [];
  const category = inputs.partCategories.get(rebrickablePart);
  for (const [part, byColor] of inventory.parts) {
    const count = byColor.get(rebrickableColor);
    if (part === rebrickablePart || !count) continue;
    const inFile = fileQuantities(uses, inputs.crosswalk, part).get(rebrickableColor) ?? 0;
    if (count.quantity - inFile !== use.quantity) continue;
    const ldraw = ldrawPartOf(inputs.crosswalk, inputs.ldrawParts, part);
    if (ldraw === null) continue;
    const relation = relations.between(rebrickablePart, use.part, part, ldraw);
    if (relation !== null) related.push({ rebrickable: part, ldraw, relation, count });
    else if (
      category !== undefined &&
      inputs.partCategories.get(part) === category &&
      !relations.oneHoldsTheOther(rebrickablePart, part)
    ) {
      sameCategory.push({ rebrickable: part, ldraw, relation: "same-category", count });
    }
  }
  const [only] = related.length === 0 ? sameCategory : related;
  if (related.length > 1 || (related.length === 0 && sameCategory.length !== 1) || !only) {
    return {
      kind: "none",
      reason:
        related.length === 0
          ? "and no part the set lists in its colour, as many times beyond the file, is a revision, alternate, sibling variant or same-components shortcut of it, or the only one in its Rebrickable part category"
          : `and ${related.length} related parts the set lists could take its place`,
    };
  }
  return { kind: "found", target: only };
}

function rowsText(count: InventoryCount): string {
  return `inventory_parts row${count.rows.length === 1 ? "" : "s"} ${count.rows.join("; ")}`;
}

type ColourBasisText = (part: string, colour: string, listed: number, placed: number) => string;

const COLOUR_BASIS_TEXT: Readonly<Record<ColourBasis, ColourBasisText>> = {
  "beyond-file": (part, colour, _listed, placed) =>
    `lists ${part} ${placed} times in ${colour} beyond what the file already has, and in no other colour`,
  "file-lacks": (part, colour, listed) =>
    `lists ${part} ×${listed} in ${colour}, the one other colour it lists it in that the file has none in`,
  "file-lacks-with-enough": (part, colour, listed, placed) =>
    `lists ${part} ×${listed} in ${colour}, the one colour it lists it in that the file has none in and at least ${placed} of`,
};

export function isInventoryErratum({ evidence }: OmrErratum): boolean {
  return evidence.kind === "inventory-colour" || evidence.kind === "inventory-part";
}

export function erratumOf(draft: ErratumDraft, to: string): OmrErratum {
  const { model, file, sha256, line, from, evidence } = draft;
  return { model, file, sha256, line, from, to, evidence };
}

export function inventoryErrata(inputs: InventoryErrataInputs): InventoryErrata {
  const inventoryRows = new InventoryRows(inputs);
  const relations = new Relations(inputs.relationships, inputs.sameComponents);
  const { crosswalk, existence } = inputs;
  const drafts: ErratumDraft[] = [];
  const skipped: SkippedPair[] = [];
  for (const model of inputs.models) {
    const inventory = inventoryRows.setInventory(model.set);
    const { uses } = model;
    for (const use of uses) {
      for (const component of neverProducedComponents(use, crosswalk, existence)) {
        skipped.push({
          model: model.name,
          part: component.part,
          ldrawColor: component.ldrawColor,
          quantity: use.quantity,
          reason: `it is a component of ${use.part}, and changing that line would change the assembly's other components too`,
        });
      }
      const rebrickablePart = crosswalk.parts[use.part]?.rebrickable ?? null;
      const rebrickableColor = crosswalk.colors[String(use.color)]?.rebrickable ?? null;
      if (rebrickablePart === null || rebrickableColor === null) continue;
      if (existence.status(rebrickablePart, rebrickableColor) !== "never") continue;
      const skip = (reason: string): void => {
        skipped.push({
          model: model.name,
          part: use.part,
          ldrawColor: use.color,
          quantity: use.quantity,
          reason,
        });
      };
      if (!inventory) {
        skip(`set ${model.set} has no Rebrickable inventory`);
        continue;
      }
      if (use.inherited) {
        skip("some of its instances take their colour from a submodel reference");
        continue;
      }
      const context = { use, rebrickablePart, rebrickableColor, inventory, uses };
      const prefix = `Set ${model.set}'s Rebrickable inventory ${inventory.id} (version ${inventory.version})`;
      const neverText = `The file has ${use.part} in ${colorName(crosswalk, use.color)} (LDraw ${use.color}, Rebrickable ${rebrickableColor}) ×${use.quantity}, which Rebrickable lists in no set or element`;
      const colour = colourTarget(context, crosswalk);
      if (colour.kind === "found") {
        const { rebrickable, ldraw, count } = colour.target;
        const basis = COLOUR_BASIS_TEXT[colour.target.basis](
          rebrickablePart,
          colorName(crosswalk, ldraw),
          count.quantity,
          use.quantity,
        );
        const summary = `${prefix} ${basis}, in ${rowsText(count)}. ${neverText}, so this line takes LDraw ${ldraw}.`;
        for (const { line, text } of use.lines) {
          drafts.push({
            model: model.name,
            file: model.file,
            sha256: model.sha256,
            line,
            from: text,
            edit: { color: ldraw },
            evidence: {
              kind: "inventory-colour",
              set: model.set,
              inventory: { id: inventory.id, version: inventory.version },
              part: rebrickablePart,
              fromColor: rebrickableColor,
              toColor: rebrickable,
              quantity: use.quantity,
              rows: count.rows,
              summary,
            },
          });
        }
        continue;
      }
      const part = partTarget(context, inputs, relations);
      if (part.kind === "none") {
        skip(`${colour.reason}, ${part.reason}`);
        continue;
      }
      const { rebrickable, ldraw, relation, count } = part.target;
      const summary = `${prefix} lists ${rebrickable} ${use.quantity} times in ${colorName(crosswalk, use.color)} beyond what the file already has, in ${rowsText(count)}, and no other part a file part of this colour could stand for. ${neverText}. ${ldraw} is its ${RELATION_TEXT[relation]}, so this line places ${ldraw}.`;
      for (const { line, text } of use.lines) {
        drafts.push({
          model: model.name,
          file: model.file,
          sha256: model.sha256,
          line,
          from: text,
          edit: { part: ldraw },
          evidence: {
            kind: "inventory-part",
            set: model.set,
            inventory: { id: inventory.id, version: inventory.version },
            fromPart: rebrickablePart,
            toPart: rebrickable,
            color: rebrickableColor,
            relation,
            quantity: use.quantity,
            rows: count.rows,
            summary,
          },
        });
      }
    }
  }
  return { drafts, skipped };
}

const RELATION_TEXT: Readonly<Record<Relation, string>> = {
  revision: "letter revision in Rebrickable",
  alternate: "alternate in Rebrickable's part relationships",
  "sibling-variant": "sibling variant of the same LDraw assembly",
  "same-components": "LDraw shortcut of the same component parts in other colours",
  "same-category": "only counterpart in the same Rebrickable part category",
};
