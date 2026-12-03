import { expect, it } from "vitest";
import { namesMils } from "./mils-words.ts";

const NAMING = [
  String.raw`export const word = /\bmils\b/i;`,
  String.raw`export const spaced = /\smils/;`,
  String.raw`export const source = new RegExp("\\bmils\\b", "iu");`,
  String.raw`export const line = "\nmils";`,
  String.raw`export const escaped = "\smils";`,
];
const ONLY_THE_LETTERS = [
  String.raw`export const plural = /\bfamilies\b/;`,
  String.raw`export const source = new RegExp("\\bsimilar\\b", "u");`,
];

it("reads a backslash before a letter in a source file's raw text as a word break, so a regex or string that names MILS after one is caught, and words that only contain the letters aren't", () => {
  expect({
    naming: NAMING.filter(namesMils),
    onlyTheLetters: ONLY_THE_LETTERS.filter(namesMils),
  }).toEqual({ naming: NAMING, onlyTheLetters: [] });
});
