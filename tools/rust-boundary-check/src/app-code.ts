import { type KernelPolicy } from "./crate-graph.ts";
import { type Literal } from "./scan.ts";

export interface AppRatchet {
  readonly appLines: Readonly<Record<string, number>>;
  readonly files: Readonly<Record<string, number>>;
}

export interface ScannedFile {
  readonly path: string;
  readonly code: string;
  readonly literals: ReadonlyArray<Literal>;
}

export interface ScannedCrate {
  readonly name: string;
  readonly files: ReadonlyArray<ScannedFile>;
}

export interface AppLine {
  readonly path: string;
  readonly line: number;
  readonly words: ReadonlyArray<string>;
}

export type AppCodeViolation =
  | {
      readonly kind: "part-number";
      readonly path: string;
      readonly line: number;
      readonly text: string;
    }
  | {
      readonly kind: "app-words";
      readonly crate: string;
      readonly allowed: number;
      readonly found: ReadonlyArray<AppLine>;
    }
  | {
      readonly kind: "app-words-lower";
      readonly crate: string;
      readonly allowed: number;
      readonly count: number;
    }
  | { readonly kind: "unknown-crate"; readonly crate: string }
  | { readonly kind: "frozen-missing"; readonly path: string }
  | {
      readonly kind: "frozen-over" | "frozen-under";
      readonly path: string;
      readonly lines: number;
      readonly budget: number;
    };

const APP_WORDS: ReadonlySet<string> = new Set([
  "mils",
  "track",
  "tracks",
  "rail",
  "rails",
  "train",
  "trains",
  "wagon",
  "wagons",
  "bogie",
  "bogies",
  "wheelset",
  "wheelsets",
  "locomotive",
  "locomotives",
  "vehicle",
  "vehicles",
  "rolling",
  "road",
  "roads",
  "pier",
  "piers",
  "turnout",
  "turnouts",
  "bluebrick",
  "glyph",
  "glyphs",
]);

const PART_OR_SET_NUMBER = [
  /\bldraw:\d/u,
  /\b\d{3,7}(?:[a-z]{1,3}\d{0,3})*\.dat\b/iu,
  /^\d{4,7}-\d{1,2}$/u,
  /^\d{4,6}(?:[a-z]\d{0,3}|[a-z]{2,3}\d{1,3})?$/iu,
];
const TOKEN = /[A-Za-z0-9_]+/gu;
const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu;

export function appWordsIn(text: string): ReadonlyArray<string> {
  const found = new Set<string>();
  for (const [token] of text.matchAll(TOKEN)) {
    const words = (token.match(WORD) ?? []).map((word) => word.toLowerCase());
    words.forEach((word, i) => {
      const pair = `${word}${words[i + 1] ?? ""}`;
      if (APP_WORDS.has(word)) found.add(word);
      if (i + 1 < words.length && APP_WORDS.has(pair)) found.add(pair);
    });
  }
  return [...found];
}

function namesPartNumber(text: string): boolean {
  return PART_OR_SET_NUMBER.some((pattern) => pattern.test(text));
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function codeLineCount(code: string): number {
  return code.split("\n").filter((line) => line.trim() !== "").length;
}

function appLinesOf(file: ScannedFile): AppLine[] {
  const byLine = new Map<number, Set<string>>();
  const note = (line: number, words: ReadonlyArray<string>) => {
    if (words.length === 0) return;
    const known = byLine.get(line) ?? new Set<string>();
    for (const word of words) known.add(word);
    byLine.set(line, known);
  };
  file.code.split("\n").forEach((text, i) => note(i + 1, appWordsIn(text)));
  for (const literal of file.literals) {
    note(lineAt(file.code, literal.start), appWordsIn(literal.value));
  }
  return [...byLine]
    .toSorted(([a], [b]) => a - b)
    .map(([line, words]) => ({ path: file.path, line, words: [...words].toSorted() }));
}

export function appCodeViolations(
  policy: Pick<KernelPolicy, "app" | "partNumbers">,
  ratchet: AppRatchet,
  crates: ReadonlyArray<ScannedCrate>,
): AppCodeViolation[] {
  const app = new Set(policy.app);
  const partNumbers = new Set(policy.partNumbers);
  const frozen = new Map(Object.entries(ratchet.files));
  const violations: AppCodeViolation[] = [];
  const names = new Set(crates.map((crate) => crate.name));
  for (const crate of Object.keys(ratchet.appLines)) {
    if (!names.has(crate)) violations.push({ kind: "unknown-crate", crate });
  }
  const scannedPaths = new Map<string, ScannedFile>();
  for (const crate of crates) {
    const found: AppLine[] = [];
    for (const file of crate.files) {
      scannedPaths.set(file.path, file);
      if (!partNumbers.has(crate.name)) {
        for (const literal of file.literals) {
          if (namesPartNumber(literal.value)) {
            const line = lineAt(file.code, literal.start);
            violations.push({ kind: "part-number", path: file.path, line, text: literal.value });
          }
        }
      }
      if (!app.has(crate.name) && !frozen.has(file.path)) found.push(...appLinesOf(file));
    }
    if (app.has(crate.name)) continue;
    const allowed = ratchet.appLines[crate.name] ?? 0;
    if (found.length > allowed) {
      violations.push({ kind: "app-words", crate: crate.name, allowed, found });
    } else if (found.length < allowed) {
      violations.push({ kind: "app-words-lower", crate: crate.name, allowed, count: found.length });
    }
  }
  for (const [path, budget] of frozen) {
    const file = scannedPaths.get(path);
    if (file === undefined) {
      violations.push({ kind: "frozen-missing", path });
      continue;
    }
    const lines = codeLineCount(file.code);
    if (lines > budget) violations.push({ kind: "frozen-over", path, lines, budget });
    else if (lines < budget) violations.push({ kind: "frozen-under", path, lines, budget });
  }
  return violations;
}
