const SIZE_PATTERN = /(\d+)\s*[x×]\s*(\d+)/gu;
const SPACE = " ";

export function normalizedSearchText(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(SIZE_PATTERN, "$1x$2");
}

export function searchWords(text: string): ReadonlyArray<string> {
  return normalizedSearchText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

const SPELLINGS: ReadonlyMap<string, string> = new Map([
  ["grey", "gray"],
  ["gray", "grey"],
  ["colour", "color"],
  ["color", "colour"],
]);

export function withSpellings(words: ReadonlyArray<string>): ReadonlyArray<string> {
  return words.flatMap((word) => {
    const other = SPELLINGS.get(word);
    return other ? [word, other] : [word];
  });
}

export function spaced(words: ReadonlyArray<string>): string {
  return `${SPACE}${words.join(SPACE)}${SPACE}`;
}

const DIGIT = /\d/u;

export interface MatchScores {
  readonly exact: number;
  readonly prefix: number;
  readonly longerNumber: number;
}

export function continuesNumber(typed: string, word: string, at = 0): boolean {
  return DIGIT.test(typed.at(-1) ?? "") && DIGIT.test(word[at + typed.length] ?? "");
}

export function textScore(text: string, word: string, scores: MatchScores): number {
  const start = `${SPACE}${word}`;
  if (text.includes(`${start}${SPACE}`)) return scores.exact;
  let best = 0;
  for (let at = text.indexOf(start); at >= 0; at = text.indexOf(start, at + 1)) {
    if (!continuesNumber(word, text, at + SPACE.length)) return scores.prefix;
    best = scores.longerNumber;
  }
  return best;
}

export function phraseScore(
  text: string,
  words: ReadonlyArray<string>,
  scores: MatchScores,
): number {
  return textScore(text, words.join(SPACE), scores) * words.length;
}
