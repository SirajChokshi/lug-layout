import type { LibraryQuery } from "./library-query.ts";

export interface WordLookupSource {
  hasWord(word: string): boolean;
}

const LETTERS = /^\p{L}+$/u;

export function withCatalogWords(
  query: LibraryQuery,
  sources: ReadonlyArray<WordLookupSource>,
): LibraryQuery {
  const hasWord = (word: string): boolean => sources.some((source) => source.hasWord(word));
  const words = new Set(
    [query.terms, ...query.compounds].flatMap((terms) =>
      terms.flatMap((term) => (term.kind === "word" && !term.negated ? [term.word] : [])),
    ),
  );
  if (words.size === 0) return query;
  return query.withKnownWords(
    new Set([...words].filter(hasWord)),
    (word) => LETTERS.test(word) && hasWord(word),
  );
}
