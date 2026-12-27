import { describe, expect, it } from "vitest";
import { typoCost, Vocabulary } from "./spelling.ts";

const ONE_TYPO = 2;
const TWO_TYPOS = 4;

describe("typo cost", () => {
  it("costs the same for a wrong, missing, extra or swapped letter, and half that for a letter doubled or left single", () => {
    expect(typoCost("locomotive", "locomotive", TWO_TYPOS)).toBe(0);
    expect(typoCost("lokomotive", "locomotive", TWO_TYPOS)).toBe(ONE_TYPO);
    expect(typoCost("locmotive", "locomotive", TWO_TYPOS)).toBe(ONE_TYPO);
    expect(typoCost("locaomotive", "locomotive", TWO_TYPOS)).toBe(ONE_TYPO);
    expect(typoCost("locomotvie", "locomotive", TWO_TYPOS)).toBe(ONE_TYPO);
    expect(typoCost("lokomotvie", "locomotive", TWO_TYPOS)).toBe(TWO_TYPOS);
    expect(typoCost("locommotive", "locomotive", TWO_TYPOS)).toBe(ONE_TYPO / 2);
    expect(typoCost("wheell", "wheel", ONE_TYPO)).toBe(ONE_TYPO / 2);
    expect(typoCost("whel", "wheel", ONE_TYPO)).toBe(ONE_TYPO / 2);
  });

  it("answers one past the limit for words further apart than it", () => {
    expect(typoCost("lokomotvie", "locomotive", ONE_TYPO)).toBe(ONE_TYPO + 1);
    expect(typoCost("train", "locomotive", TWO_TYPOS)).toBe(TWO_TYPOS + 1);
    expect(typoCost("brick", "plate", ONE_TYPO)).toBe(ONE_TYPO + 1);
  });
});

describe("vocabulary", () => {
  const vocabulary = new Vocabulary([
    ["wheel", 900],
    ["whale", 60],
    ["wheal", 2],
    ["train", 800],
    ["trail", 90],
    ["tram", 80],
    ["locomotive", 300],
    ["door", 700],
    ["fire", 200],
    ["truck", 300],
    ["2x4", 5000],
    ["red", 100],
    ["sun", 40],
    ["set", 60],
    ["sunset", 5],
    ["gate", 90],
    ["mate", 1],
  ]);
  const near = (typed: string) => vocabulary.near(typed).map(({ word }) => word);

  it("offers the words one typo away, two from eight letters, nearest first and then most used", () => {
    expect(near("traim")).toEqual(["train", "trail", "tram"]);
    expect(near("dorr")).toEqual(["door"]);
    expect(near("lokomotvie")).toEqual(["locomotive"]);
    expect(near("whaal")).toEqual(["wheal"]);
  });

  it("offers nothing for a word under four letters or one with a digit", () => {
    expect(near("rad")).toEqual([]);
    expect(near("2x5")).toEqual([]);
  });

  it("offers nothing for a word it knows, unless a word one typo away that starts alike is used far more", () => {
    expect(near("train")).toEqual([]);
    expect(near("trail")).toEqual([]);
    expect(near("wheal")).toEqual(["wheel"]);
    expect(near("mate")).toEqual([]);
  });

  it("offers a word with another first letter after one that starts alike, unless the first two letters are only swapped", () => {
    const started = new Vocabulary([
      ["seat", 900],
      ["boat", 2],
      ["train", 800],
      ["rain", 9],
    ]);
    const words = (typed: string) => started.near(typed).map(({ word }) => word);

    expect(words("beat")).toEqual(["boat", "seat"]);
    expect(words("rtain")).toEqual(["train", "rain"]);
  });

  it("keeps the larger count for a word given twice", () => {
    const counted = new Vocabulary([
      ["trail", 1],
      ["train", 2],
      ["trail", 3],
    ]);

    expect(counted.near("traim").map(({ word }) => word)).toEqual(["trail", "train"]);
  });

  it("splits words run together into the fewest it knows, and takes a number off the end of a word or a unit off the end of a number", () => {
    expect(vocabulary.split("firetruck")).toEqual(["fire", "truck"]);
    expect(vocabulary.split("sunsetgate")).toEqual(["sunset", "gate"]);
    expect(vocabulary.split("traindoor2x4")).toEqual(["train", "door", "2x4"]);
    expect(vocabulary.split("wheel2x4")).toEqual(["wheel", "2x4"]);
    expect(vocabulary.split("9l")).toEqual(["9"]);
    expect(vocabulary.split("train")).toBeNull();
    expect(vocabulary.split("firetrucks")).toBeNull();
    expect(vocabulary.split("redtrain")).toEqual(["red", "train"]);
    expect(vocabulary.split("2x4")).toBeNull();
  });
});
