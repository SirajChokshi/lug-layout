import { dirname, isAbsolute, relative, resolve } from "node:path";

export type RustFileRole = "build-script" | "source" | "test";

export interface RustFile {
  readonly path: string;
  readonly crateDir: string;
  readonly role: RustFileRole;
  readonly source: string;
}

export type ReadThrough = "build script" | "include" | "CARGO_MANIFEST_DIR";

export interface BoundaryViolation {
  readonly path: string;
  readonly line: number;
  readonly reads: string;
  readonly through: ReadThrough;
}

interface Literal {
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

const CHAR_LITERAL = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|.)|[^\\'])'/su;
const INCLUDE = /\binclude(?:_str|_bytes)?!\s*\(/gu;
const RERUN = "cargo:rerun-if-changed=";
const TEST_MODULE = "#[cfg(test)]";
const MANIFEST_DIR = "CARGO_MANIFEST_DIR";
const OUT_DIR = "OUT_DIR";

function decode(body: string): string {
  return body.replace(/\\(.)/gu, (_, escaped: string) =>
    escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped,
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

export function stringLiterals(source: string): Literal[] {
  const found: Literal[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const previous = i > 0 ? source[i - 1] : "";
    const identifierBefore = previous !== undefined && /[A-Za-z0-9_]/u.test(previous);
    if (source.startsWith("//", i)) {
      const newline = source.indexOf("\n", i);
      i = newline === -1 ? source.length : newline;
    } else if (source.startsWith("/*", i)) {
      i = blockCommentEnd(source, i);
    } else if ((ch === "r" || ch === "b") && !identifierBefore && rawLiteral(source, i)) {
      const raw = rawLiteral(source, i);
      if (raw) found.push(raw);
      i = raw ? raw.end : i + 1;
    } else if (ch === "b" && !identifierBefore && source[i + 1] === '"') {
      const end = quotedEnd(source, i + 1);
      found.push({ start: i, end, value: decode(source.slice(i + 2, end - 1)) });
      i = end;
    } else if (ch === '"') {
      const end = quotedEnd(source, i);
      found.push({ start: i, end, value: decode(source.slice(i + 1, end - 1)) });
      i = end;
    } else if (ch === "'") {
      const literal = CHAR_LITERAL.exec(source.slice(i, i + 12));
      i += literal ? literal[0].length : 1;
    } else {
      i++;
    }
  }
  return found;
}

function codeOnly(source: string, literals: ReadonlyArray<Literal>): string {
  let code = source;
  for (const literal of literals) {
    code =
      code.slice(0, literal.start) +
      " ".repeat(literal.end - literal.start) +
      code.slice(literal.end);
  }
  return code;
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function pathLike(value: string): boolean {
  return value.includes("/") || value === "..";
}

function argumentEnd(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length;
}

function statementEnd(code: string, from: number): number {
  const semicolon = code.indexOf(";", from);
  return semicolon === -1 ? code.length : semicolon;
}

function manifestLiterals(code: string, literals: ReadonlyArray<Literal>): Literal[] {
  return literals.filter(
    (literal) =>
      literal.value === MANIFEST_DIR && /env!\s*\(\s*$/u.test(code.slice(0, literal.start)),
  );
}

function outDirLiteral(
  code: string,
  literals: ReadonlyArray<Literal>,
  from: number,
  to: number,
): boolean {
  return literals.some(
    (literal) =>
      literal.start >= from &&
      literal.end <= to &&
      literal.value === OUT_DIR &&
      /env!\s*\(\s*$/u.test(code.slice(0, literal.start)),
  );
}

function manifestPath(
  file: RustFile,
  code: string,
  literals: ReadonlyArray<Literal>,
  manifest: Literal,
  until: number,
): string {
  let path = file.crateDir;
  let concatenated = "";
  for (const literal of literals) {
    if (literal.start <= manifest.start || literal.start >= until) continue;
    const before = code.slice(manifest.end, literal.start);
    if (/\.join\s*\(\s*$/u.test(before)) path = resolve(path, literal.value);
    else if (/,\s*$/u.test(before)) concatenated += literal.value;
  }
  return concatenated.length > 0 ? resolve(`${path}${concatenated}`) : path;
}

export function boundaryViolations(file: RustFile, cratesRoot: string): BoundaryViolation[] {
  if (file.role === "test") return [];
  const literals = stringLiterals(file.source);
  const code = codeOnly(file.source, literals);
  const testsAt = code.indexOf(TEST_MODULE);
  const cutoff = testsAt === -1 ? code.length : testsAt;
  const violations: BoundaryViolation[] = [];
  const reported = new Set<string>();
  const report = (offset: number, reads: string, through: ReadThrough): void => {
    const line = lineAt(file.source, offset);
    const key = `${line}:${reads}`;
    if (!inside(reads, cratesRoot) && !reported.has(key)) {
      reported.add(key);
      violations.push({ path: file.path, line, reads, through });
    }
  };
  const includeRanges: Array<readonly [number, number]> = [];

  for (const match of code.matchAll(INCLUDE)) {
    const open = match.index + match[0].length - 1;
    if (open >= cutoff) continue;
    const close = argumentEnd(code, open);
    includeRanges.push([open, close]);
    const first = literals.find((literal) => literal.start > open && literal.start < close);
    const manifest = manifestLiterals(code, literals).find(
      (literal) => literal.start > open && literal.start < close,
    );
    if (manifest) {
      report(match.index, manifestPath(file, code, literals, manifest, close), "include");
    } else if (first && !outDirLiteral(code, literals, open, close)) {
      report(match.index, resolve(dirname(file.path), first.value), "include");
    }
  }

  for (const manifest of manifestLiterals(code, literals)) {
    if (manifest.start >= cutoff) continue;
    if (includeRanges.some(([open, close]) => manifest.start > open && manifest.start < close))
      continue;
    const until = statementEnd(code, manifest.end);
    report(
      manifest.start,
      manifestPath(file, code, literals, manifest, until),
      "CARGO_MANIFEST_DIR",
    );
  }

  if (file.role === "build-script") {
    for (const literal of literals) {
      const candidate = literal.value.startsWith(RERUN)
        ? literal.value.slice(RERUN.length)
        : literal.value;
      if (!pathLike(candidate) || literal.value === MANIFEST_DIR) continue;
      report(
        literal.start,
        isAbsolute(candidate) ? candidate : resolve(file.crateDir, candidate),
        "build script",
      );
    }
  }
  return violations;
}
