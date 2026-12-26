import { describe, expect, it } from "vitest";
import { WordIndex, type WordLookup } from "./word-index.ts";

const starting = (word: string): WordLookup => ({ word, whole: false });
const whole = (word: string): WordLookup => ({ word, whole: true });

function indexed(...texts: ReadonlyArray<string>): WordIndex {
  const index = new WordIndex();
  texts.forEach((text, row) => index.add(row, ` ${text} `));
  return index;
}

describe("word index", () => {
  const index = indexed("brick 2x4", "plate 2x4 brickwork", "tile round", "brick round 2x2");

  it("lists, in row order, the rows where a word starts with every word asked for", () => {
    expect(index.rowsWithEvery([starting("bri")])).toEqual([0, 1, 3]);
    expect(index.rowsWithEvery([starting("bri"), starting("2x4")])).toEqual([0, 1]);
    expect(index.rowsWithEvery([starting("round"), starting("brick")])).toEqual([3]);
    expect(index.rowsWithEvery([starting("ick")])).toEqual([]);
    expect(index.rowsWithEvery([starting("brick"), starting("tile")])).toEqual([]);
    expect(index.rowsWithEvery([])).toEqual([]);
  });

  it("takes a whole word as that word only", () => {
    expect(index.rowsWithEvery([whole("brick")])).toEqual([0, 3]);
    expect(index.rowsWithEvery([whole("bri")])).toEqual([]);
  });

  it("counts, for each word, the rows that hold it", () => {
    expect(new Map(index.uses())).toEqual(
      new Map([
        ["brick", 2],
        ["2x4", 2],
        ["plate", 1],
        ["brickwork", 1],
        ["tile", 1],
        ["round", 2],
        ["2x2", 1],
      ]),
    );
  });

  it("lists a row once when several of the words asked for are in it", () => {
    expect(index.rowsWithAny([starting("round"), starting("2x2"), whole("tile")])).toEqual([2, 3]);
    expect(index.rowsWithAny([starting("glass")])).toEqual([]);
  });

  it("marks, for each row, which of the words asked for it holds", () => {
    expect([...index.covered([starting("bri"), whole("round"), whole("2x4")])]).toEqual([
      0b101, 0b101, 0b010, 0b011,
    ]);
  });

  it("lists a row once for a word that row was given twice, and finds rows added after a search", () => {
    const grown = indexed("train track", "train");
    grown.add(0, " track rail ");

    expect(grown.rowsWithEvery([starting("tra")])).toEqual([0, 1]);

    grown.add(2, " tram ");

    expect(grown.rowsWithEvery([starting("tra")])).toEqual([0, 1, 2]);
    expect(grown.rowsWithEvery([whole("rail"), whole("train")])).toEqual([0]);
  });
});
