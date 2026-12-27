const ONE_TYPO_FROM = 4;
const TWO_TYPOS_FROM = 8;
const TYPO = 2;
const DOUBLED_LETTER = 1;
const FIRST_LETTER = 1;
const SUGGESTIONS_PER_WORD = 3;
const FAR_MORE_USED = 20;
const SHORTEST_PIECE = 3;
const LETTERS = /^\p{L}+$/u;
const NUMBERED = /^(\p{L}{3,})(\d.*)$/u;
const COUNTED = /^(\d+(?:\.\d+)?)\p{L}{1,2}$/u;

function typosAllowed(word: string): number {
  if (word.length >= TWO_TYPOS_FROM) return 2;
  return word.length >= ONE_TYPO_FROM ? 1 : 0;
}

export function typoCost(typed: string, word: string, limit: number): number {
  const beyond = limit + 1;
  if (Math.abs(typed.length - word.length) * DOUBLED_LETTER > limit) return beyond;
  const dropped = (text: string, at: number): number =>
    at > 1 && text[at - 1] === text[at - 2] ? DOUBLED_LETTER : TYPO;
  let twoBack: number[] = [];
  let previous = [0];
  for (let column = 1; column <= word.length; column++) {
    previous.push((previous[column - 1] ?? 0) + dropped(word, column));
  }
  for (let row = 1; row <= typed.length; row++) {
    const current = [(previous[0] ?? 0) + dropped(typed, row)];
    let least = current[0] ?? beyond;
    for (let column = 1; column <= word.length; column++) {
      const same = typed[row - 1] === word[column - 1];
      let cost = Math.min(
        (previous[column] ?? beyond) + dropped(typed, row),
        (current[column - 1] ?? beyond) + dropped(word, column),
        (previous[column - 1] ?? beyond) + (same ? 0 : TYPO),
      );
      const swapped =
        row > 1 &&
        column > 1 &&
        typed[row - 1] === word[column - 2] &&
        typed[row - 2] === word[column - 1];
      if (swapped) cost = Math.min(cost, (twoBack[column - 2] ?? beyond) + TYPO);
      current.push(cost);
      least = Math.min(least, cost);
    }
    if (least > limit) return beyond;
    twoBack = previous;
    previous = current;
  }
  return Math.min(previous[word.length] ?? beyond, beyond);
}

export interface NearWord {
  readonly word: string;
  readonly distance: number;
  readonly uses: number;
}

function byNearness(a: NearWord, b: NearWord): number {
  return a.distance - b.distance || b.uses - a.uses || (a.word < b.word ? -1 : 1);
}

export class Vocabulary {
  private readonly uses = new Map<string, number>();
  private readonly nearby = new Map<string, ReadonlyArray<NearWord>>();

  constructor(words: Iterable<readonly [string, number]>) {
    for (const [word, uses] of words) {
      if (LETTERS.test(word)) this.uses.set(word, Math.max(this.uses.get(word) ?? 0, uses));
    }
  }

  static counting(rows: Iterable<ReadonlyArray<string>>): Vocabulary {
    const uses = new Map<string, number>();
    for (const words of rows) {
      for (const word of new Set(words)) uses.set(word, (uses.get(word) ?? 0) + 1);
    }
    return new Vocabulary(uses);
  }

  has(word: string): boolean {
    return this.uses.has(word);
  }

  near(typed: string): ReadonlyArray<NearWord> {
    const known = this.nearby.get(typed);
    if (known !== undefined) return known;
    const near = this.nearest(typed);
    this.nearby.set(typed, near);
    return near;
  }

  private nearest(typed: string): ReadonlyArray<NearWord> {
    const limit = typosAllowed(typed) * TYPO;
    if (limit === 0 || !LETTERS.test(typed)) return [];
    const typedUses = this.uses.get(typed);
    const usedMore = typedUses === undefined ? 0 : typedUses * FAR_MORE_USED;
    const near: NearWord[] = [];
    for (const [word, uses] of this.uses) {
      if (uses < usedMore || word === typed) continue;
      const cost = typoCost(typed, word, limit);
      if (cost > limit) continue;
      const startsAlike = word[0] === typed[0] || (word[0] === typed[1] && word[1] === typed[0]);
      if (typedUses !== undefined && !startsAlike) continue;
      near.push({ word, distance: startsAlike ? cost : cost + FIRST_LETTER, uses });
    }
    return near.toSorted(byNearness).slice(0, SUGGESTIONS_PER_WORD);
  }

  split(typed: string): ReadonlyArray<string> | null {
    if (this.uses.has(typed)) return null;
    const [, count] = COUNTED.exec(typed) ?? [];
    if (count !== undefined) return [count];
    const [, letters = typed, number = ""] = NUMBERED.exec(typed) ?? [];
    const words = LETTERS.test(letters) ? this.pieces(letters) : null;
    if (words === null) return null;
    return number === "" ? words : [...words, number];
  }

  private pieces(letters: string): ReadonlyArray<string> | null {
    const best: Array<ReadonlyArray<string> | null> = [[]];
    for (let end = 1; end <= letters.length; end++) {
      let found: ReadonlyArray<string> | null = null;
      for (let start = 0; start + SHORTEST_PIECE <= end; start++) {
        const before = best[start];
        const word = letters.slice(start, end);
        if (before === null || before === undefined || !this.uses.has(word)) continue;
        const pieces = [...before, word];
        if (found === null || pieces.length < found.length) found = pieces;
      }
      best.push(found);
    }
    return best[letters.length] ?? null;
  }
}
