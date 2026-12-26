import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type RustFileRole = "build-script" | "source" | "test";

export interface RustFile {
  readonly path: string;
  readonly crateDir: string;
  readonly role: RustFileRole;
  readonly source: string;
}

export interface CrateSources {
  readonly dir: string;
  readonly buildScript: string;
  readonly files: ReadonlyMap<string, string>;
}

type ReadThrough =
  | "build script"
  | "include"
  | "path literal"
  | "CARGO_MANIFEST_DIR"
  | "OUT_DIR"
  | "path attribute"
  | "macro alias"
  | "environment";

export interface BoundaryViolation {
  readonly path: string;
  readonly line: number;
  readonly reads: string;
  readonly through: ReadThrough;
}

export interface Literal {
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

interface Lexed {
  readonly code: string;
  readonly literals: ReadonlyArray<Literal>;
}

interface MacroCall {
  readonly name: string;
  readonly start: number;
  readonly open: number;
  readonly close: number;
}

type PathValue =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "manifest" | "out"; readonly rest: string }
  | { readonly kind: "unknown" };

interface Analysis {
  readonly violations: BoundaryViolation[];
  readonly includes: string[];
}

const CHAR_LITERAL = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|.)|[^\\'])'/su;
const ESCAPE = /\\(?:\r?\n[ \t\r\n]*|x([0-9a-fA-F]{2})|u\{([0-9a-fA-F_]+)\}|(.))/gu;
const TEST_ATTRIBUTE = /#\s*\[\s*(?:cfg\s*\(\s*test\s*\)|test)\s*\]/gu;
const CFG_OPEN = /#\s*\[\s*cfg\s*\(/gu;
const CFG_ALL = /^\s*all\s*\((.*)\)\s*$/su;
const ATTRIBUTE_OPEN = /^#\s*\[/u;
const PATH_ATTRIBUTE = /#\s*\[\s*path\s*=/gu;
const HAS_PATH_ATTRIBUTE = /#\s*\[\s*path\s*=/u;
const ITEM_KEYWORD =
  /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:unsafe|async|const|default|extern(?:\s+[A-Za-z]*)?)\s+)*(?:fn|mod|impl|struct|enum|union|trait|type|const|static|use|extern|macro_rules)\b/u;
const MODULE_DECLARATION = /^(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;$/u;
const MACRO_CALL = /\b([A-Za-z_][A-Za-z0-9_]*)\s*!\s*([([{])/gu;
const STD_PREFIX = /^(?:::\s*)?(?:std|core)\s*::\s*/u;
const INCLUDE_ALIAS = /\binclude(?:_str|_bytes)?\s+as\s+[A-Za-z_][A-Za-z0-9_]*/gu;
const CLIMB = /\.\s*(parent|ancestors)\s*\(/gu;
const USE_STATEMENT = /\buse\s[^;]*;/gu;
const ENVIRONMENT_PATH = /\benv\s*::\s*(?:var|var_os|vars|vars_os)\b/gu;
const ENVIRONMENT_CALL = /(?<![\w:.])(?:var|var_os|vars|vars_os)\s*\(/gu;
const ENVIRONMENT_ALIAS = /\b(?:var|var_os|vars|vars_os)\s+as\s+[A-Za-z_][A-Za-z0-9_]*/gu;
const ENVIRONMENT_MACROS = new Set(["env", "option_env"]);
const RERUN = /^cargo::?rerun-if-changed=/u;
const INCLUDES = new Set(["include", "include_str", "include_bytes"]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
const MANIFEST_DIR = "CARGO_MANIFEST_DIR";
const OUT_DIR = "OUT_DIR";
const TEST_DIRECTORIES = ["tests", "benches", "examples"];
const EXPRESSION_PREVIEW = 80;

function decode(body: string): string {
  return body.replace(
    ESCAPE,
    (_, hex: string | undefined, unicode: string | undefined, escaped: string | undefined) => {
      const digits = hex ?? unicode?.replaceAll("_", "");
      if (digits !== undefined) return String.fromCodePoint(Number.parseInt(digits, 16));
      return escaped === "n" ? "\n" : escaped === "t" ? "\t" : (escaped ?? "");
    },
  );
}

function quotedEnd(source: string, open: number): number {
  let i = open + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") i += 2;
    else if (ch === '"') return i + 1;
    else i++;
  }
  return source.length;
}

function rawLiteral(source: string, start: number): Literal | undefined {
  let i = start;
  if (source[i] === "b") i++;
  if (source[i] !== "r") return undefined;
  i++;
  let hashes = 0;
  while (source[i] === "#") {
    hashes++;
    i++;
  }
  if (source[i] !== '"') return undefined;
  const terminator = `"${"#".repeat(hashes)}`;
  const close = source.indexOf(terminator, i + 1);
  const end = close === -1 ? source.length : close + terminator.length;
  return { start, end, value: source.slice(i + 1, close === -1 ? source.length : close) };
}

function blockCommentEnd(source: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < source.length) {
    if (source.startsWith("/*", i)) {
      depth++;
      i += 2;
    } else if (source.startsWith("*/", i)) {
      depth--;
      i += 2;
      if (depth === 0) return i;
    } else i++;
  }
  return i;
}

type Blank = readonly [start: number, end: number, literal: boolean];

function masked(text: string, literal: boolean): string {
  const blank = text.replace(/[^\n]/gu, literal ? "_" : " ");
  return literal && blank.length >= 2 ? `"${blank.slice(1, -1)}"` : blank;
}

function blankOut(source: string, ranges: ReadonlyArray<Blank>): string {
  let code = "";
  let from = 0;
  for (const [start, end, literal] of ranges) {
    code += source.slice(from, start) + masked(source.slice(start, end), literal);
    from = end;
  }
  return code + source.slice(from);
}

function lex(source: string): Lexed {
  const literals: Literal[] = [];
  const blanks: Blank[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const previous = i > 0 ? source[i - 1] : "";
    const identifierBefore = previous !== undefined && /[A-Za-z0-9_]/u.test(previous);
    const raw = (ch === "r" || ch === "b") && !identifierBefore ? rawLiteral(source, i) : undefined;
    if (source.startsWith("//", i)) {
      const newline = source.indexOf("\n", i);
      const end = newline === -1 ? source.length : newline;
      blanks.push([i, end, false]);
      i = end;
    } else if (source.startsWith("/*", i)) {
      const end = blockCommentEnd(source, i);
      blanks.push([i, end, false]);
      i = end;
    } else if (raw) {
      literals.push(raw);
      blanks.push([raw.start, raw.end, true]);
      i = raw.end;
    } else if (ch === "b" && !identifierBefore && source[i + 1] === '"') {
      const end = quotedEnd(source, i + 1);
      literals.push({ start: i, end, value: decode(source.slice(i + 2, end - 1)) });
      blanks.push([i, end, true]);
      i = end;
    } else if (ch === '"') {
      const end = quotedEnd(source, i);
      literals.push({ start: i, end, value: decode(source.slice(i + 1, end - 1)) });
      blanks.push([i, end, true]);
      i = end;
    } else if (ch === "'") {
      const literal = CHAR_LITERAL.exec(source.slice(i, i + 12));
      if (literal) blanks.push([i, i + literal[0].length, false]);
      i += literal ? literal[0].length : 1;
    } else {
      i++;
    }
  }
  return { code: blankOut(source, blanks), literals };
}

export function stringLiterals(source: string): Literal[] {
  return [...lex(source).literals];
}

function matchingClose(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i] ?? "";
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length - 1;
}

function skipSpace(code: string, from: number): number {
  let i = from;
  while (i < code.length && /\s/u.test(code[i] ?? "")) i++;
  return i;
}

function itemEnd(code: string, from: number): number {
  const isItem = ITEM_KEYWORD.test(code.slice(from, from + 120));
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const ch = code[i] ?? "";
    if (ch === "{" && depth === 0) return matchingClose(code, i) + 1;
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (ch === ";" || (ch === "," && !isItem))) return i + 1;
  }
  return code.length;
}

interface TestItem {
  readonly start: number;
  readonly itemStart: number;
  readonly end: number;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

function topLevelArguments(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i] ?? "";
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) depth--;
    else if (ch === "," && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...parts, list.slice(start).trim()];
}

function testAttributes(code: string, withAllTest: boolean): Span[] {
  const found = [...code.matchAll(TEST_ATTRIBUTE)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  if (!withAllTest) return found;
  for (const match of code.matchAll(CFG_OPEN)) {
    const open = match.index + match[0].length - 1;
    const close = matchingClose(code, open);
    const all = CFG_ALL.exec(code.slice(open + 1, close))?.[1];
    const end = code.indexOf("]", close);
    if (end !== -1 && all !== undefined && topLevelArguments(all).includes("test")) {
      found.push({ start: match.index, end: end + 1 });
    }
  }
  return found.toSorted((a, b) => a.start - b.start);
}

function testItems(code: string, withAllTest = false): TestItem[] {
  const items: TestItem[] = [];
  for (const match of testAttributes(code, withAllTest)) {
    let at = match.end;
    for (;;) {
      const next = skipSpace(code, at);
      const attribute = ATTRIBUTE_OPEN.exec(code.slice(next, next + 16));
      if (!attribute) {
        at = next;
        break;
      }
      at = matchingClose(code, next + attribute[0].length - 1) + 1;
    }
    items.push({ start: match.start, itemStart: at, end: itemEnd(code, at) });
  }
  return items;
}

export function testOnlyModules(source: string): string[] {
  const { code } = lex(source);
  return testItems(code).flatMap((item) => {
    if (HAS_PATH_ATTRIBUTE.test(code.slice(item.start, item.itemStart))) return [];
    const name = MODULE_DECLARATION.exec(code.slice(item.itemStart, item.end).trim())?.[1];
    return name === undefined ? [] : [name];
  });
}

function macroCalls(code: string): MacroCall[] {
  return [...code.matchAll(MACRO_CALL)].flatMap((match) => {
    const name = match[1];
    if (name === undefined) return [];
    const open = match.index + match[0].length - 1;
    return [{ name, start: match.index, open, close: matchingClose(code, open) }];
  });
}

function insideCrate(path: string, cratesRoot: string): boolean {
  const rel = relative(cratesRoot, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function climbs(path: string): boolean {
  return path.split(/[\\/]/u).includes("..");
}

function pathLike(value: string): boolean {
  return value.includes("/") || value === "." || value === "..";
}

class PathValues {
  private readonly code: string;
  private readonly literals: ReadonlyArray<Literal>;
  private readonly calls: ReadonlyArray<MacroCall>;

  constructor(code: string, literals: ReadonlyArray<Literal>, calls: ReadonlyArray<MacroCall>) {
    this.code = code;
    this.literals = literals;
    this.calls = calls;
  }

  arguments(from: number, to: number): Array<readonly [number, number]> {
    const parts: Array<readonly [number, number]> = [];
    let depth = 0;
    let start = from;
    for (let i = from; i < to; i++) {
      const ch = this.code[i] ?? "";
      if (OPENERS.has(ch)) depth++;
      else if (CLOSERS.has(ch)) depth--;
      else if (ch === "," && depth === 0) {
        parts.push([start, i]);
        start = i + 1;
      }
    }
    if (this.code.slice(start, to).trim() !== "") parts.push([start, to]);
    return parts;
  }

  value(from: number, to: number): PathValue {
    let start = skipSpace(this.code, from);
    let end = to;
    while (end > start && /\s/u.test(this.code[end - 1] ?? "")) end--;
    const literal = this.literals.find((l) => l.start === start && l.end === end);
    if (literal) return { kind: "text", text: literal.value };
    const prefix = STD_PREFIX.exec(this.code.slice(start, end));
    if (prefix) start += prefix[0].length;
    const call = this.calls.find((c) => c.start === start && c.close + 1 === end);
    if (call?.name === "concat") return this.concatenation(call);
    if (call?.name === "env") return this.environment(call);
    return { kind: "unknown" };
  }

  private concatenation(call: MacroCall): PathValue {
    let joined: PathValue = { kind: "text", text: "" };
    for (const [from, to] of this.arguments(call.open + 1, call.close)) {
      const part = this.value(from, to);
      if (part.kind === "unknown") return part;
      if (joined.kind === "text") {
        if (part.kind === "text") joined = { kind: "text", text: joined.text + part.text };
        else if (joined.text === "") joined = part;
        else return { kind: "unknown" };
      } else {
        if (part.kind !== "text") return { kind: "unknown" };
        joined = { kind: joined.kind, rest: joined.rest + part.text };
      }
    }
    return joined;
  }

  private environment(call: MacroCall): PathValue {
    const first = this.arguments(call.open + 1, call.close)[0];
    const name = first === undefined ? undefined : this.value(first[0], first[1]);
    if (name?.kind !== "text") return { kind: "unknown" };
    if (name.text === MANIFEST_DIR) return { kind: "manifest", rest: "" };
    if (name.text === OUT_DIR) return { kind: "out", rest: "" };
    return { kind: "unknown" };
  }
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

function preview(source: string, from: number, to: number): string {
  const text = source.slice(from, to).replace(/\s+/gu, " ").trim();
  return text.length > EXPRESSION_PREVIEW ? `${text.slice(0, EXPRESSION_PREVIEW)}…` : text;
}

function analyze(file: RustFile, cratesRoot: string): Analysis {
  if (file.role === "test") return { violations: [], includes: [] };
  const { code, literals } = lex(file.source);
  const exempt = testItems(code);
  const scanned = (offset: number): boolean =>
    !exempt.some((item) => offset >= item.start && offset < item.end);
  const calls = macroCalls(code);
  const values = new PathValues(code, literals, calls);
  const consumed = new Set<Literal>();
  const consume = (call: MacroCall): void => {
    for (const literal of literals) {
      if (literal.start > call.open && literal.end <= call.close) consumed.add(literal);
    }
  };
  const found: Array<{ readonly offset: number; readonly violation: BoundaryViolation }> = [];
  const seen = new Set<string>();
  const report = (offset: number, through: ReadThrough, reads: string): void => {
    const line = lineAt(file.source, offset);
    const key = `${line}\n${through}\n${reads}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ offset, violation: { path: file.path, line, reads, through } });
  };
  const outside = (path: string): boolean => !insideCrate(path, cratesRoot);
  const includes: string[] = [];

  for (const call of calls) {
    if (!INCLUDES.has(call.name) || !scanned(call.start)) continue;
    consume(call);
    const value = values.value(call.open + 1, call.close);
    if (value.kind === "text" || value.kind === "manifest") {
      const target =
        value.kind === "text"
          ? resolve(dirname(file.path), value.text)
          : resolve(`${file.crateDir}${value.rest}`);
      if (outside(target)) report(call.start, "include", target);
      else if (call.name === "include") includes.push(target);
    } else if (value.kind === "out") {
      if (climbs(value.rest))
        report(call.start, "OUT_DIR", `a path that climbs out of OUT_DIR: ${value.rest}`);
    } else {
      report(
        call.start,
        "include",
        `a path it can't resolve: ${preview(file.source, call.open + 1, call.close)}`,
      );
    }
  }

  for (const call of calls) {
    if (call.name !== "concat" || !scanned(call.start)) continue;
    const parts = literals.filter((l) => l.start > call.open && l.end <= call.close);
    if (parts.some((l) => consumed.has(l))) continue;
    if (
      parts
        .map((l) => l.value)
        .join("")
        .includes(MANIFEST_DIR)
    ) {
      report(
        call.start,
        "CARGO_MANIFEST_DIR",
        `${MANIFEST_DIR} outside include!, include_str! and include_bytes!`,
      );
    }
    if (file.role !== "build-script") continue;
    const value = values.value(call.start, call.close + 1);
    if (value.kind === "text") {
      consume(call);
      const target = resolve(file.crateDir, value.text);
      if (pathLike(value.text) && outside(target)) report(call.start, "build script", target);
    } else if (value.kind === "out") {
      consume(call);
      if (climbs(value.rest))
        report(call.start, "OUT_DIR", `a path that climbs out of OUT_DIR: ${value.rest}`);
    }
  }

  let usesOutDir = false;
  for (const literal of literals) {
    if (consumed.has(literal) || !scanned(literal.start)) continue;
    if (literal.value === OUT_DIR) usesOutDir = true;
    if (literal.value.includes(MANIFEST_DIR)) {
      report(
        literal.start,
        "CARGO_MANIFEST_DIR",
        `${MANIFEST_DIR} outside include!, include_str! and include_bytes!`,
      );
    }
    if (file.role === "build-script") {
      const candidate = literal.value.replace(RERUN, "");
      const target = resolve(file.crateDir, candidate);
      if (pathLike(candidate) && outside(target)) report(literal.start, "build script", target);
    } else if (climbs(literal.value)) {
      const target = resolve(file.crateDir, literal.value);
      if (outside(target)) report(literal.start, "path literal", target);
    }
  }

  if (file.role === "build-script" || usesOutDir) {
    const statements = [...code.matchAll(USE_STATEMENT)].map(
      (match) => [match.index, match.index + match[0].length] as const,
    );
    const inUse = (offset: number): boolean =>
      statements.some(([start, end]) => offset >= start && offset < end);
    const lookup = (offset: number, open: number | undefined, end: number): void => {
      const argument =
        open === undefined ? undefined : values.arguments(open + 1, matchingClose(code, open))[0];
      const name = argument === undefined ? undefined : values.value(argument[0], argument[1]);
      if (name?.kind === "text" && (name.text === OUT_DIR || name.text === MANIFEST_DIR)) return;
      const shown =
        name?.kind === "text"
          ? `a lookup of ${name.text}`
          : `a lookup it can't follow: ${preview(file.source, offset, open === undefined ? end : matchingClose(code, open) + 1)}`;
      report(offset, "environment", shown);
    };
    for (const match of code.matchAll(ENVIRONMENT_PATH)) {
      if (!scanned(match.index) || inUse(match.index)) continue;
      const end = match.index + match[0].length;
      const next = skipSpace(code, end);
      lookup(match.index, code[next] === "(" ? next : undefined, end);
    }
    for (const match of code.matchAll(ENVIRONMENT_CALL)) {
      if (!scanned(match.index) || inUse(match.index)) continue;
      const open = match.index + match[0].length - 1;
      lookup(match.index, open, open);
    }
    for (const call of calls) {
      if (!ENVIRONMENT_MACROS.has(call.name) || !scanned(call.start)) continue;
      const first = literals.find((l) => l.start > call.open && l.end <= call.close);
      if (first && consumed.has(first)) continue;
      lookup(call.start, call.open, call.close + 1);
    }
    for (const match of code.matchAll(ENVIRONMENT_ALIAS)) {
      if (scanned(match.index))
        report(match.index, "environment", `a renamed environment lookup: ${match[0]}`);
    }
    for (const match of code.matchAll(CLIMB)) {
      if (!scanned(match.index)) continue;
      report(
        match.index,
        file.role === "build-script" ? "build script" : "OUT_DIR",
        `a climb with .${match[1] ?? ""}()`,
      );
    }
  }
  for (const match of code.matchAll(PATH_ATTRIBUTE)) {
    if (scanned(match.index)) report(match.index, "path attribute", "a module placed with #[path]");
  }
  for (const match of code.matchAll(INCLUDE_ALIAS)) {
    if (scanned(match.index))
      report(match.index, "macro alias", `a renamed include macro: ${match[0]}`);
  }

  found.sort((a, b) => a.offset - b.offset);
  return { violations: found.map((entry) => entry.violation), includes };
}

export function boundaryViolations(file: RustFile, cratesRoot: string): BoundaryViolation[] {
  return analyze(file, cratesRoot).violations;
}

function childModuleDirectory(path: string): string {
  const name = path.slice(path.lastIndexOf(sep) + 1);
  return name === "lib.rs" || name === "main.rs" || name === "mod.rs"
    ? dirname(path)
    : join(dirname(path), name.slice(0, -".rs".length));
}

function baseRole(
  crate: CrateSources,
  path: string,
  testOnly: ReadonlyArray<string>,
): RustFileRole {
  if (path === crate.buildScript) return "build-script";
  const first = relative(crate.dir, path).split(sep)[0];
  if (first !== undefined && TEST_DIRECTORIES.includes(first)) return "test";
  return testOnly.some((module) => path === module || path.startsWith(`${module}${sep}`))
    ? "test"
    : "source";
}

function rolesAndAnalyses(crate: CrateSources, cratesRoot: string) {
  const testOnly = [...crate.files].flatMap(([path, source]) =>
    testOnlyModules(source).flatMap((name) => {
      const directory = childModuleDirectory(path);
      return [join(directory, `${name}.rs`), join(directory, name)];
    }),
  );
  const roles = new Map<string, RustFileRole>();
  for (const path of crate.files.keys()) roles.set(path, baseRole(crate, path, testOnly));
  const analyses = new Map<string, Analysis>();
  const analysis = (path: string, source: string, role: RustFileRole): Analysis => {
    const key = `${role}\n${path}`;
    const cached = analyses.get(key);
    if (cached) return cached;
    const fresh = analyze({ path, crateDir: crate.dir, role, source }, cratesRoot);
    analyses.set(key, fresh);
    return fresh;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [path, source] of crate.files) {
      const role = roles.get(path) ?? "source";
      if (role === "test") continue;
      for (const target of analysis(path, source, role).includes) {
        if (roles.get(target) === "test") {
          roles.set(target, "source");
          changed = true;
        }
      }
    }
  }
  return { roles, analysis };
}

export function crateViolations(crate: CrateSources, cratesRoot: string): BoundaryViolation[] {
  const { roles, analysis } = rolesAndAnalyses(crate, cratesRoot);
  return [...crate.files].flatMap(
    ([path, source]) => analysis(path, source, roles.get(path) ?? "source").violations,
  );
}

export function crateRoles(
  crate: CrateSources,
  cratesRoot: string,
): ReadonlyMap<string, RustFileRole> {
  return rolesAndAnalyses(crate, cratesRoot).roles;
}

export interface NonTestCode {
  readonly code: string;
  readonly literals: ReadonlyArray<Literal>;
}

export function nonTestCode(source: string): NonTestCode {
  const { code, literals } = lex(source);
  const tests: Blank[] = [];
  for (const item of testItems(code, true)) {
    const last = tests.at(-1);
    if (last === undefined || item.start >= last[1]) tests.push([item.start, item.end, false]);
  }
  const inTest = (offset: number): boolean =>
    tests.some(([start, end]) => offset >= start && offset < end);
  return {
    code: blankOut(code, tests),
    literals: literals.filter((literal) => !inTest(literal.start)),
  };
}
