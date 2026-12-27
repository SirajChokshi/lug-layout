import {
  OutlineLists,
  KNOWN_OUTLINE,
  writeFloats,
  type LayoutWords,
  type SharedOutline,
} from "@brr/domain";

export function sameOutline(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

export class SentOutlines {
  readonly lists = new OutlineLists((outline) => this.forget(outline));
  private readonly byContent = new Map<number, SharedOutline[]>();
  private readonly value = new Float64Array(1);
  private readonly bits = new Int32Array(this.value.buffer);
  private lastNumber = 0;

  write(words: LayoutWords, clearance: number, points: Float64Array): void {
    const hash = this.hashOf(points);
    const alike = this.byContent.get(hash);
    let outline: SharedOutline | undefined;
    if (alike) {
      for (let k = 0; k < alike.length && !outline; k++) {
        const known = alike[k];
        if (known && sameOutline(known.points, points)) outline = known;
      }
    }
    if (outline) {
      this.writeKnown(words, outline);
    } else {
      outline = { number: ++this.lastNumber, points: points.slice(), uses: 0 };
      if (alike) alike.push(outline);
      else this.byContent.set(hash, [outline]);
      this.writeNew(words, outline);
    }
    this.lists.add(clearance, outline);
  }

  writeAgain(words: LayoutWords, clearance: number, index: number, told: Set<SharedOutline>): void {
    const outline = this.lists.of(clearance)[index];
    if (!outline) throw new RangeError(`clearance ${clearance} has no outline ${index}`);
    if (told.has(outline)) this.writeKnown(words, outline);
    else this.writeNew(words, outline);
    told.add(outline);
  }

  private writeKnown(words: LayoutWords, { number }: SharedOutline): void {
    words.push(number);
    words.push(KNOWN_OUTLINE);
  }

  private writeNew(words: LayoutWords, { number, points }: SharedOutline): void {
    words.push(number);
    writeFloats(words, points, points.length);
  }

  private forget(outline: SharedOutline): void {
    const hash = this.hashOf(outline.points);
    const left = this.byContent.get(hash)?.filter((known) => known !== outline) ?? [];
    if (left.length === 0) this.byContent.delete(hash);
    else this.byContent.set(hash, left);
  }

  private hashOf(points: Float64Array): number {
    let hash = points.length;
    for (let k = 0; k < points.length; k++) {
      this.value[0] = points[k] ?? 0;
      hash = Math.imul(hash ^ (this.bits[0] ?? 0), 0x01000193);
      hash = Math.imul(hash ^ (this.bits[1] ?? 0), 0x01000193);
      hash ^= hash >>> 15;
    }
    return hash;
  }
}
