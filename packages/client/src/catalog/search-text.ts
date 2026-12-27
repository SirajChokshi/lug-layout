const SIZE_PATTERN = /(\d+)\s*[x×]\s*(\d+)(?:\s*[x×]\s*(\d+))?/gu;
const SPACE = " ";

const BEYOND_ASCII = /\P{ASCII}/u;

export function normalizedSearchText(text: string): string {
  const unmarked = BEYOND_ASCII.test(text) ? text.normalize("NFKD").replace(/\p{M}/gu, "") : text;
  return unmarked
    .toLowerCase()
    .replace(SIZE_PATTERN, (_size, wide: string, deep: string, tall?: string) =>
      tall === undefined ? `${wide}x${deep}` : `${wide}x${deep}x${tall}`,
    );
}

const TYPED_SIZE = /^(\d+)x(\d+)(?:x(\d+))?$/u;

const HYPHENATED = /\p{L}+(?:-\p{L}+)+/gu;
const HYPHEN = /-/gu;

export function joinedWords(text: string): ReadonlyArray<string> {
  return [...normalizedSearchText(text).matchAll(HYPHENATED)].map(([word]) =>
    word.replace(HYPHEN, ""),
  );
}

const INITIALLED_FROM = 3;

export function initials(words: ReadonlyArray<string>): ReadonlyArray<string> {
  return words.length < INITIALLED_FROM ? [] : [words.map((word) => word[0] ?? "").join("")];
}

export function withSizeForms(words: ReadonlyArray<string>): ReadonlyArray<string> {
  const forms: string[] = [];
  for (const word of words) {
    forms.push(word);
    const [, wide, deep, tall] = TYPED_SIZE.exec(word) ?? [];
    if (wide === undefined || deep === undefined) continue;
    if (tall !== undefined) forms.push(`${wide}x${deep}`, tall);
    if (wide === deep) continue;
    forms.push(`${deep}x${wide}`);
    if (tall !== undefined) forms.push(`${deep}x${wide}x${tall}`);
  }
  return forms;
}

export function searchWords(text: string): ReadonlyArray<string> {
  return normalizedSearchText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

const ALSO_CALLED: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["grey", ["gray"]],
  ["gray", ["grey"]],
  ["colour", ["color"]],
  ["color", ["colour"]],
  ["switch", ["turnout", "points"]],
  ["curved", ["curve"]],
  ["locomotive", ["loco", "train"]],
  ["loco", ["locomotive", "train"]],
  ..."locomotives wagon wagons waggon waggons caboose cabooses railcar railcars"
    .split(SPACE)
    .map((word): [string, string[]] => [word, ["train"]]),
]);

export function withSpellings(words: ReadonlyArray<string>): ReadonlyArray<string> {
  const spelt: string[] = [];
  for (const word of words) {
    spelt.push(word);
    spelt.push(...(ALSO_CALLED.get(word) ?? []));
  }
  return spelt;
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
  const first = text.indexOf(start);
  if (first < 0) return 0;
  if (text.includes(`${start}${SPACE}`, first)) return scores.exact;
  let best = 0;
  for (let at = first; at >= 0; at = text.indexOf(start, at + 1)) {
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

export type MatchQuality = "filed" | "named" | "exact" | "named-prefix" | "prefix" | "fuzzy";

const QUALITY_RANK: Readonly<Record<MatchQuality, number>> = {
  filed: 5,
  named: 4,
  exact: 3,
  "named-prefix": 2,
  prefix: 1,
  fuzzy: 0,
};

export function qualityRank(quality: MatchQuality): number {
  return QUALITY_RANK[quality];
}

export function weaker(a: MatchQuality, b: MatchQuality): MatchQuality {
  return QUALITY_RANK[a] <= QUALITY_RANK[b] ? a : b;
}

export function scoredQuality(
  perWord: number,
  exactFrom: number,
  prefixFrom: number,
): MatchQuality {
  if (perWord >= exactFrom) return "exact";
  return perWord >= prefixFrom ? "prefix" : "fuzzy";
}

export function asNamed(quality: MatchQuality): MatchQuality {
  if (quality === "exact") return "named";
  return quality === "prefix" ? "named-prefix" : quality;
}

export function stronger(a: MatchQuality, b: MatchQuality): MatchQuality {
  return QUALITY_RANK[a] >= QUALITY_RANK[b] ? a : b;
}

export interface OwnAndFiledScore {
  readonly own: number;
  readonly filed: number;
}

export function ownOrFiledQuality(
  { own, filed }: OwnAndFiledScore,
  words: number,
  ownScores: MatchScores,
  filedScores: MatchScores,
): MatchQuality {
  return stronger(
    asNamed(scoredQuality(own / words, ownScores.exact, ownScores.prefix)),
    scoredQuality(filed / words, filedScores.exact, filedScores.prefix),
  );
}

const MIN_STEMMED_LENGTH = 4;
const SIBILANT_PLURAL = /(?:ss|x|z|ch|sh)es$/u;
const KEPT_FINAL_S = /(?:ss|us|is)$/u;

export function stem(word: string): string {
  if (word.length < MIN_STEMMED_LENGTH || DIGIT.test(word)) return word;
  if (word.endsWith("ies") && word.length > MIN_STEMMED_LENGTH) return `${word.slice(0, -3)}y`;
  if (SIBILANT_PLURAL.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !KEPT_FINAL_S.test(word)) return word.slice(0, -1);
  return word;
}

function pushWithStem(into: string[], word: string): void {
  into.push(word);
  const stemmed = stem(word);
  if (stemmed !== word) into.push(stemmed);
}

export function withStems(words: ReadonlyArray<string>): ReadonlyArray<string> {
  const stemmed: string[] = [];
  for (const word of words) pushWithStem(stemmed, word);
  return stemmed;
}

export function withSpellingsAndStems(words: ReadonlyArray<string>): ReadonlyArray<string> {
  const forms: string[] = [];
  for (const word of words) {
    pushWithStem(forms, word);
    for (const other of ALSO_CALLED.get(word) ?? []) pushWithStem(forms, other);
  }
  return forms;
}
