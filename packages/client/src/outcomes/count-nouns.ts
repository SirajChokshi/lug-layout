export type CountNoun = readonly [string, string];

const MODEL_NOUN: CountNoun = ["model", "models"];
const PART_NOUN: CountNoun = ["part", "parts"];
const PIECE_NOUN: CountNoun = ["piece", "pieces"];

export interface PartCount {
  readonly parts: { readonly count: number };
}

export function isLoosePart({ parts }: PartCount): boolean {
  return parts.count === 1;
}

export function placedNoun(total: number, looseParts: number): CountNoun {
  if (looseParts === 0) return MODEL_NOUN;
  return looseParts === total ? PART_NOUN : PIECE_NOUN;
}

export function countedNoun(count: number, [one, many]: CountNoun): string {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}
