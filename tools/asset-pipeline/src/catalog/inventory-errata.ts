import type { CrosswalkFile, ElementExistence, OmrErratum } from "@brr/schema/bundle";
import { normalizeReference, officialReference } from "../ldraw/parse.ts";
import type { CsvRecord } from "./csv.ts";
import { LDRAW_NAMESPACE } from "./crosswalk.ts";

const INHERITED_COLOR = 16;
const FILE_META = /^0\s+FILE\s+(.+)$/u;
const LDRAW_ORG_META = /^0\s+!LDRAW_ORG\s+(\S+)/u;
const SUBFILE_LINE = /^(\s*1\s+)(\S+)((?:\s+\S+){12}\s+)(.+?)\s*$/u;
const DAT_SUFFIX = /\.dat$/u;
const MODEL_ORG = "model";
const MAX_DEPTH = 64;

export interface InventoryErrataModel {
  readonly name: string;
  readonly file: string;
  readonly sha256: string;
  readonly set: string;
  readonly text: string;
}

export interface InventoryErrataInputs {
  readonly models: ReadonlyArray<InventoryErrataModel>;
  readonly crosswalk: CrosswalkFile;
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

export interface InventoryErrata {
  readonly errata: ReadonlyArray<OmrErratum>;
  readonly skipped: ReadonlyArray<SkippedPair>;
}

interface SubfileLine {
  readonly line: number;
  readonly text: string;
  readonly color: number | null;
  readonly reference: string;
}

interface Section {
  readonly isPart: boolean;
  readonly subfiles: SubfileLine[];
}

interface PartUse {
  readonly part: string;
  readonly ldrawColor: number;
  quantity: number;
  readonly lines: Set<number>;
  inherited: boolean;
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

function colorOf(token: string): number | null {
  const color = Number(token);
  return Number.isInteger(color) ? color : null;
}

function sections(text: string): Map<string, Section> {
  const found = new Map<string, Section>();
  let current: Section = { isPart: false, subfiles: [] };
  let currentName = "";
  let org = "";
  const close = (): void => {
    current = { ...current, isPart: org !== "" && org.toLowerCase() !== MODEL_ORG };
    if (!found.has(currentName)) found.set(currentName, current);
  };
  text.split("\n").forEach((raw, index) => {
    const content = raw.replace(/\r$/u, "");
    const file = FILE_META.exec(content.trim());
    if (file?.[1]) {
      if (currentName !== "" || current.subfiles.length > 0) close();
      currentName = normalizeReference(file[1]);
      current = { isPart: false, subfiles: [] };
      org = "";
      return;
    }
    const ldrawOrg = LDRAW_ORG_META.exec(content.trim());
    if (ldrawOrg?.[1]) org = ldrawOrg[1];
    const subfile = SUBFILE_LINE.exec(content);
    if (!subfile) return;
    current.subfiles.push({
      line: index + 1,
      text: content,
      color: colorOf(subfile[2] ?? ""),
      reference: normalizeReference(subfile[4] ?? ""),
    });
  });
  close();
  return found;
}

function partUses(text: string): ReadonlyArray<PartUse> {
  const all = sections(text);
  const [root] = all.keys();
  const uses = new Map<string, PartUse>();
  const walk = (name: string, parentColor: number | null, depth: number): void => {
    const section = all.get(name);
    if (!section || depth > MAX_DEPTH) return;
    for (const subfile of section.subfiles) {
      const inherited = subfile.color === INHERITED_COLOR;
      const color = inherited ? parentColor : subfile.color;
      const target = all.get(subfile.reference);
      if (target && !target.isPart) {
        walk(subfile.reference, color, depth + 1);
        continue;
      }
      if (color === null) continue;
      const reference = target ? officialReference(subfile.reference) : subfile.reference;
      const part = LDRAW_NAMESPACE + reference.replace(DAT_SUFFIX, "");
      const key = `${part}\u0000${color}`;
      const use = uses.get(key) ?? {
        part,
        ldrawColor: color,
        quantity: 0,
        lines: new Set<number>(),
        inherited: false,
      };
      use.quantity++;
      if (inherited) use.inherited = true;
      else use.lines.add(subfile.line);
      uses.set(key, use);
    }
  };
  if (root !== undefined) walk(root, null, 0);
  return [...uses.values()];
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

function recolored(text: string, color: number): string {
  return text.replace(
    SUBFILE_LINE,
    (_match, lead: string, _color: string, rest: string, file: string) =>
      `${lead}${color}${rest}${file}`,
  );
}

function fileQuantities(
  uses: ReadonlyArray<PartUse>,
  crosswalk: CrosswalkFile,
  rebrickablePart: string,
): Map<number, number> {
  const quantities = new Map<number, number>();
  for (const use of uses) {
    if (crosswalk.parts[use.part]?.rebrickable !== rebrickablePart) continue;
    const color = crosswalk.colors[String(use.ldrawColor)]?.rebrickable;
    if (color === null || color === undefined) continue;
    quantities.set(color, (quantities.get(color) ?? 0) + use.quantity);
  }
  return quantities;
}

function neverProducedComponents(
  use: PartUse,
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
  expand(use.part, use.ldrawColor, 0);
  return found;
}

export function inventoryColourErrata(inputs: InventoryErrataInputs): InventoryErrata {
  const inventoryRows = new InventoryRows(inputs);
  const { crosswalk, existence } = inputs;
  const errata: OmrErratum[] = [];
  const skipped: SkippedPair[] = [];
  for (const model of inputs.models) {
    const inventory = inventoryRows.setInventory(model.set);
    const uses = partUses(model.text);
    for (const use of uses) {
      for (const component of neverProducedComponents(use, crosswalk, existence)) {
        skipped.push({
          model: model.name,
          part: component.part,
          ldrawColor: component.ldrawColor,
          quantity: use.quantity,
          reason: `it is a component of ${use.part}, and recolouring that line would recolour the assembly's other components too`,
        });
      }
      const rebrickablePart = crosswalk.parts[use.part]?.rebrickable ?? null;
      const rebrickableColor = crosswalk.colors[String(use.ldrawColor)]?.rebrickable ?? null;
      if (rebrickablePart === null || rebrickableColor === null) continue;
      if (existence.status(rebrickablePart, rebrickableColor) !== "never") continue;
      const skip = (reason: string): void => {
        skipped.push({
          model: model.name,
          part: use.part,
          ldrawColor: use.ldrawColor,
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
      const inSet = inventory.parts.get(rebrickablePart) ?? new Map<number, InventoryCount>();
      const inFile = fileQuantities(uses, crosswalk, rebrickablePart);
      const candidates = [...inSet].filter(
        ([color, count]) =>
          color !== rebrickableColor && count.quantity - (inFile.get(color) ?? 0) === use.quantity,
      );
      const [candidate] = candidates;
      if (candidates.length !== 1 || !candidate) {
        skip(
          candidates.length === 0
            ? `the set's inventory lists ${rebrickablePart} in no other colour ${use.quantity} times beyond what the file already has`
            : `the set's inventory lists ${rebrickablePart} ${use.quantity} times beyond the file in ${candidates.length} colours`,
        );
        continue;
      }
      const [toRebrickable, count] = candidate;
      const toLdraw = ldrawColorOf(crosswalk, toRebrickable);
      if (toLdraw === null) {
        skip(`Rebrickable colour ${toRebrickable} has no single LDraw colour`);
        continue;
      }
      const summary = `Set ${model.set}'s Rebrickable inventory ${inventory.id} (version ${inventory.version}) lists ${rebrickablePart} ${use.quantity} times in ${colorName(crosswalk, toLdraw)} beyond what the file already has, in inventory_parts row${count.rows.length === 1 ? "" : "s"} ${count.rows.join("; ")}, and in no other colour. The file colours ${use.part} ${colorName(crosswalk, use.ldrawColor)} (LDraw ${use.ldrawColor}, Rebrickable ${rebrickableColor}), which Rebrickable lists in no set or element, so this line takes LDraw ${toLdraw}.`;
      for (const line of [...use.lines].toSorted((a, b) => a - b)) {
        const from = model.text.split("\n")[line - 1]?.replace(/\r$/u, "") ?? "";
        errata.push({
          model: model.name,
          file: model.file,
          sha256: model.sha256,
          line,
          from,
          to: recolored(from, toLdraw),
          evidence: {
            kind: "inventory-colour",
            set: model.set,
            inventory: { id: inventory.id, version: inventory.version },
            part: rebrickablePart,
            fromColor: rebrickableColor,
            toColor: toRebrickable,
            quantity: use.quantity,
            rows: count.rows,
            summary,
          },
        });
      }
    }
  }
  return { errata, skipped };
}
