import { posix } from "node:path";
import { type KernelPolicy } from "./crate-graph.ts";
import { type Literal } from "./scan.ts";

export interface AppRatchet {
  readonly appLines: Readonly<Record<string, number>>;
  readonly frozen: ReadonlyArray<string>;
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
      readonly kind: "app-lines";
      readonly crate: string;
      readonly allowed: number;
      readonly frozenLines: number;
      readonly found: ReadonlyArray<AppLine>;
    }
  | {
      readonly kind: "app-lines-lower";
      readonly crate: string;
      readonly allowed: number;
      readonly count: number;
    }
  | { readonly kind: "unknown-crate"; readonly crate: string }
  | { readonly kind: "frozen-missing"; readonly path: string };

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
  "rollingstock",
  "road",
  "roads",
  "pier",
  "piers",
  "turnout",
  "turnouts",
  "bluebrick",
  "planglyph",
  "planglyphs",
]);
const VERB_OBJECT = /ed$/u;
const IDENTIFIER = /[A-Za-z0-9_]+/gu;
const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu;
const PROSE = /[A-Za-z][ \t]+[A-Za-z]/u;
const ATTRIBUTE_OPEN = /#!?\s*\[/gu;
const INCLUDE_DATA = /\binclude_(?:str|bytes)\s*!\s*\(\s*/gu;

const LDRAW_ID = /\bldraw:[A-Za-z0-9][^\s"',;)\]}]*/gu;
const DAT_NAME = /[A-Za-z0-9_#\-./\\]*[A-Za-z0-9_#-]\.dat\b/giu;
const PRIMITIVE_FOLDER = /(?:^|[/\\])(?:p|48|8)$/iu;
const PART_FOLDER = /(?:^|[/\\])(?:parts|s)$/iu;
const FRACTION_PRIMITIVE = /^\d{1,2}-\d{1,2}[a-z]/iu;
const PART_STEM = /^(?:\d|u\d|ms\d|t\d{4}|s\d)/iu;
const NUMBER_TOKEN = /[A-Za-z0-9-]+/gu;
const SET_NUMBER = /^\d{3,7}-\d{1,2}$/u;
const BARE_PART = /^(?:\d{3,7}(?:[a-z]+\d*)+(?:-f\d+)?|\d{3,7}-f\d+|(?:u|ms|t)\d{4}[a-z0-9]*)$/u;

interface Found {
  readonly offset: number;
  readonly text: string;
}

function wordsOf(token: string): ReadonlyArray<string> {
  return (token.match(WORD) ?? []).map((word) => word.toLowerCase());
}

function appWordsIn(text: string): ReadonlyArray<string> {
  const found = new Set<string>();
  for (const [token] of text.matchAll(IDENTIFIER)) {
    const words = wordsOf(token);
    words.forEach((word, i) => {
      const next = words[i + 1];
      if (next !== undefined && APP_WORDS.has(`${word}${next}`)) found.add(`${word}${next}`);
      const verb = word === "track" && next !== undefined && VERB_OBJECT.test(next);
      if (APP_WORDS.has(word) && !verb) found.add(word);
    });
  }
  return [...found];
}

function partNumberName(name: string): boolean {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const folder = name.slice(0, Math.max(slash, 0));
  if (PRIMITIVE_FOLDER.test(folder)) return false;
  if (PART_FOLDER.test(folder)) return true;
  const stem = name.slice(slash + 1);
  return !FRACTION_PRIMITIVE.test(stem) && PART_STEM.test(stem);
}

function partNumbersIn(text: string): ReadonlyArray<Found> {
  const found: Found[] = [];
  for (const match of text.matchAll(LDRAW_ID)) found.push({ offset: match.index, text: match[0] });
  for (const match of text.matchAll(DAT_NAME)) {
    if (partNumberName(match[0])) found.push({ offset: match.index, text: match[0] });
  }
  const named = [...found];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const inName = named.some(
      ({ offset, text: name }) => match.index >= offset && match.index < offset + name.length,
    );
    if (!inName && (SET_NUMBER.test(match[0]) || BARE_PART.test(match[0]))) {
      found.push({ offset: match.index, text: match[0] });
    }
  }
  return found.toSorted((a, b) => a.offset - b.offset);
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function codeLineCount(code: string): number {
  return code.split("\n").filter((line) => line.trim() !== "").length;
}

function withoutAttributes(code: string): string {
  let out = "";
  let from = 0;
  for (const match of code.matchAll(ATTRIBUTE_OPEN)) {
    if (match.index < from) continue;
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < code.length; end++) {
      if (code[end] === "[") depth++;
      else if (code[end] === "]" && --depth === 0) break;
    }
    out += code.slice(from, match.index) + code.slice(match.index, end + 1).replace(/[^\n]/gu, " ");
    from = end + 1;
  }
  return out + code.slice(from);
}

function appLinesOf(file: ScannedFile, code: string): AppLine[] {
  const byLine = new Map<number, Set<string>>();
  const note = (line: number, words: ReadonlyArray<string>) => {
    if (words.length === 0) return;
    const known = byLine.get(line) ?? new Set<string>();
    for (const word of words) known.add(word);
    byLine.set(line, known);
  };
  code.split("\n").forEach((text, i) => note(i + 1, appWordsIn(text)));
  for (const literal of file.literals) {
    if (!PROSE.test(literal.value)) note(lineAt(code, literal.start), appWordsIn(literal.value));
  }
  return [...byLine]
    .toSorted(([a], [b]) => a - b)
    .map(([line, words]) => ({ path: file.path, line, words: [...words].toSorted() }));
}

function partNumberViolations(
  file: ScannedFile,
  code: string,
  read: (path: string) => string | null,
): AppCodeViolation[] {
  const violations: AppCodeViolation[] = [];
  for (const literal of file.literals) {
    for (const { text } of partNumbersIn(literal.value)) {
      violations.push({
        kind: "part-number",
        path: file.path,
        line: lineAt(code, literal.start),
        text,
      });
    }
  }
  for (const match of code.matchAll(INCLUDE_DATA)) {
    const at = match.index + match[0].length;
    const target = file.literals.find((literal) => literal.start === at)?.value;
    if (target === undefined || target.endsWith(".rs")) continue;
    const path = posix.normalize(posix.join(posix.dirname(file.path), target));
    const data = read(path);
    if (data === null) continue;
    for (const { offset, text } of partNumbersIn(data)) {
      violations.push({ kind: "part-number", path, line: lineAt(data, offset), text });
    }
  }
  return violations;
}

export function appCodeViolations(
  policy: Pick<KernelPolicy, "app" | "partNumbers">,
  ratchet: AppRatchet,
  crates: ReadonlyArray<ScannedCrate>,
  read: (path: string) => string | null,
): AppCodeViolation[] {
  const app = new Set(policy.app);
  const partNumbers = new Set(policy.partNumbers);
  const frozen = new Set(ratchet.frozen);
  const violations: AppCodeViolation[] = [];
  const names = new Set(crates.map((crate) => crate.name));
  for (const crate of Object.keys(ratchet.appLines)) {
    if (!names.has(crate)) violations.push({ kind: "unknown-crate", crate });
  }
  const scanned = new Set<string>();
  for (const crate of crates) {
    const found: AppLine[] = [];
    let frozenLines = 0;
    for (const file of crate.files) {
      scanned.add(file.path);
      const code = withoutAttributes(file.code);
      if (!partNumbers.has(crate.name)) violations.push(...partNumberViolations(file, code, read));
      if (app.has(crate.name)) continue;
      if (frozen.has(file.path)) frozenLines += codeLineCount(file.code);
      else found.push(...appLinesOf(file, code));
    }
    if (app.has(crate.name)) continue;
    const allowed = ratchet.appLines[crate.name] ?? 0;
    const count = frozenLines + found.length;
    if (count > allowed) {
      violations.push({ kind: "app-lines", crate: crate.name, allowed, frozenLines, found });
    } else if (count < allowed) {
      violations.push({ kind: "app-lines-lower", crate: crate.name, allowed, count });
    }
  }
  for (const path of frozen) {
    if (!scanned.has(path)) violations.push({ kind: "frozen-missing", path });
  }
  return violations;
}
