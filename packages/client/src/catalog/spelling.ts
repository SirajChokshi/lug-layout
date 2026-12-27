import type { QueryTerm } from "./library-query.ts";

const ONE_TYPO_FROM = 4;
const TWO_TYPOS_FROM = 8;
const SUGGESTIONS_PER_WORD = 3;
const RESPELT_WORDS = 2;
const LETTERS = /^\p{L}+$/u;

function typosAllowed(word: string): number {
  if (word.length >= TWO_TYPOS_FROM) return 2;
  return word.length >= ONE_TYPO_FROM ? 1 : 0;
}

export function typoDistance(typed: string, word: string, limit: number): number {
  const beyond = limit + 1;
  if (Math.abs(typed.length - word.length) > limit) return beyond;
  let twoBack: number[] = [];
  let previous = Array.from({ length: word.length + 1 }, (_, column) => column);
  for (let row = 1; row <= typed.length; row++) {
    const current = [row];
    let least = row;
    for (let column = 1; column <= word.length; column++) {
      const same = typed[row - 1] === word[column - 1];
      let cost = Math.min(
        (previous[column] ?? beyond) + 1,
        (current[column - 1] ?? beyond) + 1,
        (previous[column - 1] ?? beyond) + (same ? 0 : 1),
      );
      const swapped =
        row > 1 &&
        column > 1 &&
        typed[row - 1] === word[column - 2] &&
        typed[row - 2] === word[column - 1];
      if (swapped) cost = Math.min(cost, (twoBack[column - 2] ?? beyond) + 1);
      current.push(cost);
      least = Math.min(least, cost);
    }
    if (least > limit) return beyond;
    twoBack = previous;
    previous = current;
  }
  return previous[word.length] ?? beyond;
}

export class Vocabulary {
  private readonly uses = new Map<string, number>();

  constructor(words: Iterable<readonly [string, number]>) {
    for (const [word, uses] of words) {
      if (LETTERS.test(word)) this.uses.set(word, Math.max(this.uses.get(word) ?? 0, uses));
    }
  }

  private suggestions(typed: string): ReadonlyArray<string> {
    const limit = typosAllowed(typed);
    if (limit === 0 || !LETTERS.test(typed) || this.uses.has(typed)) return [];
    const near: Array<{ readonly word: string; readonly distance: number; readonly uses: number }> =
      [];
    for (const [word, uses] of this.uses) {
      const distance = typoDistance(typed, word, limit);
      if (distance <= limit) near.push({ word, distance, uses });
    }
    return near
      .toSorted((a, b) => a.distance - b.distance || b.uses - a.uses || (a.word < b.word ? -1 : 1))
      .slice(0, SUGGESTIONS_PER_WORD)
      .map(({ word }) => word);
  }

  respelt(terms: ReadonlyArray<QueryTerm>): ReadonlyArray<ReadonlyArray<QueryTerm>> {
    const suggested = terms.map((term) =>
      term.kind === "word" && !term.negated ? this.suggestions(term.word) : [],
    );
    const misspelt = suggested.flatMap((words, at) => (words.length > 0 ? [at] : []));
    if (misspelt.length === 0) return [];
    const respell = (choice: ReadonlyMap<number, string>): ReadonlyArray<QueryTerm> =>
      terms.map((term, at) => {
        const word = choice.get(at);
        return term.kind === "word" && word !== undefined ? { ...term, word } : term;
      });
    if (misspelt.length > RESPELT_WORDS) {
      return [respell(new Map(misspelt.map((at) => [at, suggested[at]?.[0] ?? ""])))];
    }
    let choices: ReadonlyArray<ReadonlyMap<number, string>> = [new Map()];
    for (const at of misspelt) {
      const words = suggested[at] ?? [];
      choices = choices.flatMap((choice) => [
        ...words.map((word) => new Map([...choice, [at, word]])),
        choice,
      ]);
    }
    return choices
      .filter((choice) => choice.size > 0)
      .toSorted((a, b) => b.size - a.size)
      .map(respell);
  }
}
