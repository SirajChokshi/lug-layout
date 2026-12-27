export interface TrackQuestions {
  readonly count: number;
  readonly starts: Uint32Array;
  readonly runs: Float64Array;
  readonly blockStarts: Uint32Array;
  readonly blocks: Float64Array;
}

export const NO_TRACK_QUESTIONS: TrackQuestions = {
  count: 0,
  starts: new Uint32Array(1),
  runs: new Float64Array(0),
  blockStarts: new Uint32Array(1),
  blocks: new Float64Array(0),
};

export class TrackQuestionReader {
  words = new Uint32Array(0);
  floats = new Float64Array(0);
  private values = new Float64Array(0);
  private wholeWords = new Uint32Array(0);

  read({ starts, runs, blockStarts, blocks }: TrackQuestions, question: number): void {
    let at = starts[question] ?? 0;
    const end = starts[question + 1] ?? at;
    const wordCount = runs[at++] ?? 0;
    const size = wordCount + (runs[at++] ?? 0);
    if (this.values.length < size) this.values = new Float64Array(size * 2);
    if (this.wholeWords.length < wordCount) this.wholeWords = new Uint32Array(wordCount * 2);
    let to = 0;
    while (at < end) {
      const run = runs[at++] ?? 0;
      if (run < 0) {
        const block = blocks.subarray(blockStarts[-run - 1], blockStarts[-run]);
        this.values.set(block, to);
        to += block.length;
      } else {
        this.values.set(runs.subarray(at, at + run), to);
        to += run;
        at += run;
      }
    }
    if (to !== size) throw new RangeError("a track question's runs don't add up to its size");
    this.words = this.wholeWords.subarray(0, wordCount);
    this.words.set(this.values.subarray(0, wordCount));
    this.floats = this.values.subarray(wordCount, size);
  }
}
