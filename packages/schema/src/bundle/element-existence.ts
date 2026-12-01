import type { ElementExistenceFile } from "./index.ts";

export const NO_ELEMENT_FAMILY = -1;
export const REBRICKABLE_ANY_COLOR = 9999;

export type ElementStatus = "produced" | "relative" | "never" | "unlisted";

function prefixSums(counts: ReadonlyArray<number>): Uint32Array {
  const starts = new Uint32Array(counts.length + 1);
  for (let i = 0; i < counts.length; i++) starts[i + 1] = (starts[i] ?? 0) + (counts[i] ?? 0);
  return starts;
}

function holds(
  colors: ReadonlyArray<number>,
  starts: Uint32Array,
  at: number,
  color: number,
): boolean {
  const end = starts[at + 1] ?? 0;
  for (let k = starts[at] ?? 0; k < end; k++) {
    if (colors[k] === color || colors[k] === REBRICKABLE_ANY_COLOR) return true;
  }
  return false;
}

export class ElementExistence {
  private readonly file: ElementExistenceFile;
  private readonly index = new Map<string, number>();
  private readonly partStarts: Uint32Array;
  private readonly familyStarts: Uint32Array;

  constructor(file: ElementExistenceFile) {
    this.file = file;
    file.parts.rebrickable.forEach((part, i) => this.index.set(part, i));
    this.partStarts = prefixSums(file.parts.colorCount);
    this.familyStarts = prefixSums(file.families.colorCount);
  }

  parts(): ReadonlyArray<string> {
    return this.file.parts.rebrickable;
  }

  producedColors(rebrickablePart: string): ReadonlyArray<number> {
    const at = this.index.get(rebrickablePart);
    if (at === undefined) return [];
    return this.file.parts.colors.slice(this.partStarts[at] ?? 0, this.partStarts[at + 1] ?? 0);
  }

  status(rebrickablePart: string, rebrickableColor: number): ElementStatus {
    const at = this.index.get(rebrickablePart);
    if (at === undefined) return "unlisted";
    const { parts, families } = this.file;
    if (holds(parts.colors, this.partStarts, at, rebrickableColor)) return "produced";
    const family = parts.family[at] ?? NO_ELEMENT_FAMILY;
    if (
      family !== NO_ELEMENT_FAMILY &&
      holds(families.colors, this.familyStarts, family, rebrickableColor)
    ) {
      return "relative";
    }
    return "never";
  }
}
