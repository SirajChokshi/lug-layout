import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { namesMils } from "./mils-words.ts";

const REPO_ROOT = new URL("../../../../", import.meta.url);
const SCAN_COPY = "tools/e2e/src/held-out/mils-words.ts";
const LINT_COPY = "tools/oxlint-plugin/src/mils-words.ts";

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

it("keeps the scan's matcher byte-identical to the copy brr/no-mils lints with, since the package boundaries keep them from sharing one module", async () => {
  const scan = await readFile(new URL(SCAN_COPY, REPO_ROOT));
  const lint = await readFile(new URL(LINT_COPY, REPO_ROOT));

  expect(
    scan.equals(lint),
    `${SCAN_COPY} and ${LINT_COPY} differ: change both copies together, so lint and the held-out acceptance scan read MILS the same way`,
  ).toBe(true);
});
