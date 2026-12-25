import { describe, expect, it } from "vitest";
import { LibraryQuery, termWords } from "./library-query.ts";
import { typoDistance, Vocabulary } from "./spelling.ts";

function respelt(vocabulary: Vocabulary, text: string): ReadonlyArray<string> {
  return vocabulary
    .respelt(LibraryQuery.parse(text).terms)
    .map((terms) =>
      terms.map((term) => `${term.negated ? "-" : ""}${termWords(term).join(" ")}`).join(" "),
    );
}

describe("typo distance", () => {
  it("counts a wrong, missing, extra or swapped letter as one typo each", () => {
    expect(typoDistance("locomotive", "locomotive", 2)).toBe(0);
    expect(typoDistance("lokomotive", "locomotive", 2)).toBe(1);
    expect(typoDistance("locmotive", "locomotive", 2)).toBe(1);
    expect(typoDistance("locommotive", "locomotive", 2)).toBe(1);
    expect(typoDistance("locomotvie", "locomotive", 2)).toBe(1);
    expect(typoDistance("lokomotvie", "locomotive", 2)).toBe(2);
  });

  it("answers one past the limit as soon as the words are further apart than it", () => {
    expect(typoDistance("lokomotvie", "locomotive", 1)).toBe(2);
    expect(typoDistance("train", "locomotive", 2)).toBe(3);
    expect(typoDistance("brick", "plate", 1)).toBe(2);
  });
});

describe("vocabulary", () => {
  const vocabulary = new Vocabulary([
    ["wheel", 900],
    ["wheels", 40],
    ["whale", 5],
    ["train", 800],
    ["trail", 30],
    ["tram", 20],
    ["locomotive", 300],
    ["door", 700],
    ["doom", 1],
    ["2x4", 5000],
    ["red", 100],
  ]);

  it("leaves a word it knows, a word under four letters and a word with a digit as typed", () => {
    expect(respelt(vocabulary, "wheel")).toEqual([]);
    expect(respelt(vocabulary, "rad")).toEqual([]);
    expect(respelt(vocabulary, "2x5")).toEqual([]);
  });

  it("respells a word one typo away, two from eight letters, nearest first and then most used", () => {
    expect(respelt(vocabulary, "wheal")).toEqual(["wheel"]);
    expect(respelt(vocabulary, "traim")).toEqual(["train", "trail", "tram"]);
    expect(respelt(vocabulary, "dorr")).toEqual(["door"]);
    expect(respelt(vocabulary, "lokomotvie")).toEqual(["locomotive"]);
    expect(respelt(vocabulary, "whaal")).toEqual([]);
  });

  it("keeps the words it knows and the excluded ones, and tries both misspelt words respelt before either alone", () => {
    expect(respelt(vocabulary, "red trian -dorr")).toEqual(["red train -dorr"]);
    expect(respelt(vocabulary, "traim dorr")).toEqual([
      "train door",
      "trail door",
      "tram door",
      "train dorr",
      "trail dorr",
      "tram dorr",
      "traim door",
    ]);
  });

  it("respells each of three or more misspelt words with its nearest word only", () => {
    expect(respelt(vocabulary, "trian wheal dorr")).toEqual(["train wheel door"]);
  });

  it("keeps the larger count for a word given twice", () => {
    const counted = new Vocabulary([
      ["trail", 1],
      ["train", 2],
      ["trail", 3],
    ]);

    expect(respelt(counted, "traim")).toEqual(["trail", "train"]);
  });
});
