const SPACE = " ";

export interface WordLookup {
  readonly word: string;
  readonly whole: boolean;
}

export class WordIndex {
  private readonly rowsOf = new Map<string, number[]>();
  private ordered: ReadonlyArray<string> | null = null;
  private rows = 0;

  add(row: number, text: string): void {
    for (const word of text.split(SPACE)) {
      if (word === "") continue;
      const rows = this.rowsOf.get(word);
      if (rows === undefined) this.rowsOf.set(word, [row]);
      else if (rows.at(-1) !== row) rows.push(row);
    }
    this.rows = Math.max(this.rows, row + 1);
    this.ordered = null;
  }

  has(word: string): boolean {
    return this.rowsOf.has(word);
  }

  *uses(): Iterable<readonly [string, number]> {
    for (const [word, rows] of this.rowsOf) yield [word, rows.length];
  }

  rowsWithEvery(lookups: ReadonlyArray<WordLookup>): ReadonlyArray<number> {
    const met = new Uint16Array(this.rows);
    let rows: number[] = [];
    lookups.forEach((lookup, nth) => {
      rows = [];
      for (const found of this.found(lookup)) {
        for (const row of found) {
          if (met[row] !== nth) continue;
          met[row] = nth + 1;
          rows.push(row);
        }
      }
    });
    return rows.toSorted((a, b) => a - b);
  }

  rowsWithAny(lookups: ReadonlyArray<WordLookup>): ReadonlyArray<number> {
    const met = new Uint8Array(this.rows);
    const rows: number[] = [];
    for (const lookup of lookups) {
      for (const found of this.found(lookup)) {
        for (const row of found) {
          if (met[row] === 1) continue;
          met[row] = 1;
          rows.push(row);
        }
      }
    }
    return rows.toSorted((a, b) => a - b);
  }

  private *found({ word, whole }: WordLookup): Iterable<ReadonlyArray<number>> {
    if (whole) {
      yield this.rowsOf.get(word) ?? [];
      return;
    }
    this.ordered ??= [...this.rowsOf.keys()].toSorted();
    let from = 0;
    let before = this.ordered.length;
    while (from < before) {
      const middle = Math.floor((from + before) / 2);
      if ((this.ordered[middle] ?? "") < word) from = middle + 1;
      else before = middle;
    }
    for (let at = from; this.ordered[at]?.startsWith(word) === true; at++) {
      yield this.rowsOf.get(this.ordered[at] ?? "") ?? [];
    }
  }
}
