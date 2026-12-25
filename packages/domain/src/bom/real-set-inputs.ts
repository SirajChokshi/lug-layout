import type { RealSetInputsFile, RealSetMatch } from "@brr/schema/bundle";
import type { Crosswalk } from "./catalog-ids.ts";
import type { OwnedEquivalents } from "./owned-parts.ts";
import {
  setMatch,
  type AssemblyComponent,
  type ModelLine,
  type SetInventory,
  type SetInventoryCount,
} from "./set-match.ts";

export class RealSetInputs implements OwnedEquivalents {
  private readonly partIndex: ReadonlyMap<string, number>;
  private readonly setIndex: ReadonlyMap<string, number>;
  private readonly lineStarts: ReadonlyArray<number>;
  private readonly compositions: ReadonlyMap<string, ReadonlyArray<AssemblyComponent>>;

  constructor(
    private readonly file: RealSetInputsFile,
    private readonly crosswalk: Crosswalk,
  ) {
    this.partIndex = new Map(file.parts.rebrickable.map((part, index) => [part, index]));
    this.setIndex = new Map(file.sets.number.map((set, index) => [set, index]));
    let start = 0;
    this.lineStarts = file.sets.lines.map((count) => {
      const at = start;
      start += count;
      return at;
    });
    this.compositions = this.compositionTable();
  }

  match(set: string, lines: ReadonlyArray<ModelLine>): RealSetMatch {
    return setMatch({
      set,
      inventory: this.inventory(set),
      lines,
      crosswalk: this.crosswalk,
      familyOf: (part) => this.rootOf(part, this.file.parts.family),
      ldrawOf: (part) => {
        const index = this.partIndex.get(part);
        return index === undefined ? null : (this.file.parts.ldraw[index] ?? null);
      },
      categoryOf: (part) => {
        const index = this.partIndex.get(part);
        return index === undefined ? null : (this.file.parts.category[index] ?? null);
      },
      compositionOf: (part) => this.compositionOf(part),
    });
  }

  mouldOf(part: string): string {
    return this.rootOf(part, this.file.parts.mould);
  }

  compositionOf(part: string): ReadonlyArray<AssemblyComponent> | undefined {
    return this.compositions.get(part);
  }

  private rootOf(part: string, roots: ReadonlyArray<number>): string {
    const index = this.partIndex.get(part);
    const root = index === undefined ? undefined : roots[index];
    return root === undefined ? part : this.partName(root);
  }

  private inventory(set: string): SetInventory | null {
    const index = this.setIndex.get(set);
    if (index === undefined) return null;
    const start = this.lineStarts[index] ?? 0;
    const count = this.file.sets.lines[index] ?? 0;
    const parts = new Map<string, Map<number, SetInventoryCount>>();
    for (let line = start; line < start + count; line++) {
      const part = this.partName(this.file.lines.part[line] ?? 0);
      const byColor = parts.get(part) ?? new Map<number, SetInventoryCount>();
      byColor.set(this.file.lines.color[line] ?? 0, {
        quantity: this.file.lines.quantity[line] ?? 0,
      });
      parts.set(part, byColor);
    }
    return {
      id: this.file.sets.inventory[index] ?? "",
      version: this.file.sets.version[index] ?? 0,
      parts,
    };
  }

  private compositionTable(): ReadonlyMap<string, ReadonlyArray<AssemblyComponent>> {
    const { assemblies, components } = this.file;
    const table = new Map<string, ReadonlyArray<AssemblyComponent>>();
    let next = 0;
    assemblies.part.forEach((assembly, index) => {
      const count = assemblies.components[index] ?? 0;
      const parts: AssemblyComponent[] = [];
      for (let component = next; component < next + count; component++) {
        parts.push({
          part: this.partName(components.part[component] ?? 0),
          color: components.color[component] ?? null,
          quantity: components.quantity[component] ?? 0,
        });
      }
      next += count;
      table.set(this.partName(assembly), parts);
    });
    return table;
  }

  private partName(index: number): string {
    const name = this.file.parts.rebrickable[index];
    if (name === undefined) throw new RangeError(`part ${index} isn't in the real-set part table`);
    return name;
  }
}
