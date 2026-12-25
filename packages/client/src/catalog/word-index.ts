import { continuesNumber, type MatchScores } from "./search-text.ts";

export class WordIndex {
  private readonly rowsOf = new Map<string, number[]>();
  private readonly wordsByInitial = new Map<string, string[]>();

  add(row: number, words: ReadonlyArray<string>): void {
    for (const word of words) {
      const rows = this.rowsOf.get(word);
      if (rows === undefined) this.addWord(word, row);
      else if (rows[rows.length - 1] !== row) rows.push(row);
    }
  }

  raiseScores(typed: string, scores: MatchScores, best: Uint16Array): void {
    for (const word of this.wordsByInitial.get(typed.charAt(0)) ?? []) {
      if (!word.startsWith(typed)) continue;
      const score = this.wordScore(typed, word, scores);
      for (const row of this.rowsOf.get(word) ?? []) {
        if (score > (best[row] ?? 0)) best[row] = score;
      }
    }
  }

  private addWord(word: string, row: number): void {
    this.rowsOf.set(word, [row]);
    const initial = word.charAt(0);
    const words = this.wordsByInitial.get(initial);
    if (words === undefined) this.wordsByInitial.set(initial, [word]);
    else words.push(word);
  }

  private wordScore(typed: string, word: string, scores: MatchScores): number {
    if (word === typed) return scores.exact;
    return continuesNumber(typed, word) ? scores.longerNumber : scores.prefix;
  }
}

export function namedAndFiledScores(
  named: Uint16Array,
  filed: Uint16Array,
  filedFrom: number,
  bonus: number,
): Uint16Array {
  return named.map((own, row) => {
    const tag = filed[row] ?? 0;
    return own > 0 && tag >= filedFrom ? own + bonus : Math.max(own, tag);
  });
}
