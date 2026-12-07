import type { PaletteLevel } from "../scene-backend.ts";
import { grownCapacity } from "./grown-capacity.ts";

const NO_INDICES = new Uint32Array(0);

function indices(list: ReadonlyArray<number>): Uint32Array {
  if (list.length === 0) return NO_INDICES;
  const sorted = Uint32Array.from(list.toSorted((a, b) => a - b));
  let kept = 1;
  for (let i = 1; i < sorted.length; i++) {
    const value = sorted[i] ?? 0;
    if (value !== sorted[kept - 1]) sorted[kept++] = value;
  }
  return sorted.subarray(0, kept);
}

function sortedIncludes(list: Uint32Array, value: number): boolean {
  let low = 0;
  let high = list.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const at = list[middle] ?? 0;
    if (at === value) return true;
    if (at < value) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

export class ChunkNeeds {
  constructor(
    private readonly detailed: ReadonlyArray<Uint32Array>,
    private readonly far: ReadonlyArray<Uint32Array>,
  ) {}

  detailedAt(tier: number): Uint32Array {
    return this.detailed[tier] ?? NO_INDICES;
  }

  farAt(tier: number): Uint32Array {
    return this.far[tier] ?? NO_INDICES;
  }

  drawsAnyPart(
    tier: number,
    detailedChanged: ReadonlySet<number>,
    farChanged: ReadonlySet<number>,
    farLevelParts: ReadonlyArray<unknown>,
  ): boolean {
    const detailed = this.detailedAt(tier);
    const far = this.farAt(tier);
    for (const part of detailedChanged) {
      if (sortedIncludes(detailed, part)) return true;
      if (farLevelParts[part] === undefined && sortedIncludes(far, part)) return true;
    }
    for (const part of farChanged) {
      if (sortedIncludes(far, part)) return true;
    }
    return false;
  }
}

export interface NeedSink {
  need(tier: number, level: PaletteLevel, index: number): void;
}

const LEVELS = 2;

function levelSlot(tier: number, level: PaletteLevel): number {
  return tier * LEVELS + (level === "far" ? 1 : 0);
}

export class NeedsMatch implements NeedSink {
  private readonly marks: Uint8Array[];
  private readonly marked: Uint32Array[];
  private readonly markedCount: Uint32Array;

  constructor(private readonly tiers: number) {
    this.marks = Array.from({ length: tiers * LEVELS }, () => new Uint8Array(0));
    this.marked = Array.from({ length: tiers * LEVELS }, () => new Uint32Array(0));
    this.markedCount = new Uint32Array(tiers * LEVELS);
  }

  need(tier: number, level: PaletteLevel, index: number): void {
    const slot = levelSlot(tier, level);
    let marks = this.marks[slot] ?? new Uint8Array(0);
    if (index >= marks.length) {
      const grown = new Uint8Array(grownCapacity(marks.length, index + 1));
      grown.set(marks);
      marks = grown;
      this.marks[slot] = marks;
    }
    if (marks[index] === 1) return;
    marks[index] = 1;
    const count = this.markedCount[slot] ?? 0;
    let marked = this.marked[slot] ?? new Uint32Array(0);
    if (count === marked.length) {
      const grown = new Uint32Array(grownCapacity(marked.length, count + 1));
      grown.set(marked);
      marked = grown;
      this.marked[slot] = marked;
    }
    marked[count] = index;
    this.markedCount[slot] = count + 1;
  }

  matches(needs: ChunkNeeds | null): boolean {
    if (needs === null) return false;
    for (let tier = 0; tier < this.tiers; tier++) {
      if (
        !this.holdsExactly(levelSlot(tier, "detailed"), needs.detailedAt(tier)) ||
        !this.holdsExactly(levelSlot(tier, "far"), needs.farAt(tier))
      ) {
        return false;
      }
    }
    return true;
  }

  clear(): void {
    for (let slot = 0; slot < this.markedCount.length; slot++) this.clearSlot(slot);
  }

  private holdsExactly(slot: number, list: Uint32Array): boolean {
    if ((this.markedCount[slot] ?? 0) !== list.length) return false;
    const marks = this.marks[slot];
    if (!marks) return list.length === 0;
    for (let i = 0; i < list.length; i++) {
      if (marks[list[i] ?? 0] !== 1) return false;
    }
    return true;
  }

  private clearSlot(slot: number): void {
    const marks = this.marks[slot];
    const marked = this.marked[slot];
    const count = this.markedCount[slot] ?? 0;
    if (marks && marked) {
      for (let i = 0; i < count; i++) marks[marked[i] ?? 0] = 0;
    }
    this.markedCount[slot] = 0;
  }
}

export class ChunkNeedsBuilder implements NeedSink {
  private readonly detailed: number[][];
  private readonly far: number[][];

  constructor(tiers: number) {
    this.detailed = Array.from({ length: tiers }, () => []);
    this.far = Array.from({ length: tiers }, () => []);
  }

  need(tier: number, level: PaletteLevel, index: number): void {
    const list = (level === "far" ? this.far : this.detailed)[tier];
    if (list && list[list.length - 1] !== index) list.push(index);
  }

  build(): ChunkNeeds {
    return new ChunkNeeds(this.detailed.map(indices), this.far.map(indices));
  }
}
