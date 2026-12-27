import { normalizedSearchText, searchWords, stem } from "./search-text.ts";

export type QueryTerm =
  | { readonly kind: "word"; readonly word: string; readonly negated: boolean }
  | { readonly kind: "phrase"; readonly words: ReadonlyArray<string>; readonly negated: boolean }
  | { readonly kind: "number"; readonly number: string; readonly negated: boolean };

const QUERY_TERM = /([+-]?)(?:"([^"]*)"?|#(\S+)|(\S+))/gu;
const UNFINISHED_SIZE = /(\d+)\s*[x×]\s*$/u;
const EXCLUDE = "-";
const SPACE = " ";
const LETTERS = /^\p{L}+$/u;

export function termWords(term: QueryTerm): ReadonlyArray<string> {
  switch (term.kind) {
    case "word":
      return [term.word];
    case "phrase":
      return term.words;
    case "number":
      return [term.number];
    default: {
      const unhandled: never = term;
      throw new Error(`unhandled query term ${String(unhandled)}`);
    }
  }
}

function isConstraint(term: QueryTerm): boolean {
  return term.negated || term.kind !== "word";
}

function stemmed(term: QueryTerm): QueryTerm {
  return term.kind === "word" ? { ...term, word: stem(term.word) } : term;
}

function joinable(term: QueryTerm | undefined): term is QueryTerm & { readonly kind: "word" } {
  return term?.kind === "word" && !term.negated && LETTERS.test(term.word);
}

function compoundsOf(terms: ReadonlyArray<QueryTerm>): ReadonlyArray<ReadonlyArray<QueryTerm>> {
  return terms.flatMap((first, i) => {
    const second = terms[i + 1];
    if (!joinable(first) || !joinable(second)) return [];
    const compound = { ...first, word: first.word + second.word };
    return [[...terms.slice(0, i), compound, ...terms.slice(i + 2)]];
  });
}

function parsedTerms(text: string): ReadonlyArray<QueryTerm> {
  const terms: QueryTerm[] = [];
  const normalized = normalizedSearchText(text).replace(UNFINISHED_SIZE, "$1x");
  for (const [, sign, phrase, number, plain] of normalized.matchAll(QUERY_TERM)) {
    const negated = sign === EXCLUDE;
    if (phrase !== undefined) {
      const words = searchWords(phrase);
      if (words.length > 0) terms.push({ kind: "phrase", words, negated });
    } else if (number !== undefined) {
      for (const word of searchWords(number)) terms.push({ kind: "number", number: word, negated });
    } else if (plain !== undefined) {
      for (const word of searchWords(plain)) terms.push({ kind: "word", word, negated });
    }
  }
  return terms;
}

export interface WordLookupSource {
  hasWord(word: string): boolean;
}

export class LibraryQuery {
  readonly constraints: ReadonlyArray<QueryTerm>;
  readonly positiveWords: ReadonlyArray<string>;
  readonly remoteText: string;

  readonly terms: ReadonlyArray<QueryTerm>;
  readonly compounds: ReadonlyArray<ReadonlyArray<QueryTerm>>;

  private constructor(
    readonly text: string,
    private readonly typed: ReadonlyArray<QueryTerm>,
    readonly knownWords: ReadonlySet<string> = new Set(),
    readonly catalogHasWord: ((word: string) => boolean) | null = null,
  ) {
    this.terms = typed.map(stemmed);
    this.compounds = compoundsOf(typed).map((terms) => terms.map(stemmed));
    this.constraints = this.terms.filter(isConstraint);
    this.positiveWords = this.terms
      .filter((term) => !term.negated)
      .flatMap(termWords)
      .map(stem);
    this.remoteText = typed
      .filter((term) => !term.negated)
      .flatMap(termWords)
      .join(SPACE);
  }

  static parse(text: string): LibraryQuery {
    const trimmed = text.trim();
    return new LibraryQuery(trimmed, parsedTerms(trimmed));
  }

  withCatalogWords(sources: ReadonlyArray<WordLookupSource>): LibraryQuery {
    const hasWord = (word: string): boolean => sources.some((source) => source.hasWord(word));
    const words = new Set(
      [this.terms, ...this.compounds].flatMap((terms) =>
        terms.flatMap((term) => (term.kind === "word" && !term.negated ? [term.word] : [])),
      ),
    );
    if (words.size === 0) return this;
    return new LibraryQuery(
      this.text,
      this.typed,
      new Set([...words].filter(hasWord)),
      (word) => LETTERS.test(word) && hasWord(word),
    );
  }

  get isEmpty(): boolean {
    return this.terms.length === 0;
  }

  get includesAnything(): boolean {
    return this.terms.some((term) => !term.negated);
  }
}
