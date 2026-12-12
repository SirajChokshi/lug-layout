import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { byCodePoints } from "./code-point-order.ts";
import { pinsReference, type InputLock, type UserFile } from "./fetch-ldraw.ts";
import { scriptTokens, type ScriptToken, type ScriptTokenKind } from "./script-tokens.ts";

const SPEC_SOURCE = ".ts";
const LIBRARY_PART = "libraryPart";
const LIBRARY_PART_TYPE = "LibraryPart";
const LIBRARY_PART_MODULE = "library-part.ts";
const LIBRARY_PART_SPECIFIER = /(?:^|\/)library-part(?:\.ts)?$/u;
const IMPORTED_FILE = /^(?:\.\.\/)*(packages\/\S+\.(?:ldr|mpd))$/u;
const DAT_NAME = /[\w\\/.-]+\.dat\b/giu;
const OWN_SECTION = /^\s*0\s+FILE\s+(\S+\.dat)\s*$/gimu;
const LEADING_RELATIVE = /^(?:\.{0,2}\/)+/u;
const LIBRARY_DIRECTORIES = ["parts/", "p/"] as const;
const LINE_BREAK = "\n";

export interface LibraryPick {
  readonly spec: string;
  readonly line: number;
  readonly part: string;
}

export interface WrittenName {
  readonly spec: string;
  readonly line: number;
  readonly name: string;
}

export interface SpecImports {
  readonly picks: ReadonlyArray<LibraryPick>;
  readonly written: ReadonlyArray<WrittenName>;
  readonly files: ReadonlyArray<string>;
  readonly refused: ReadonlyArray<string>;
}

export interface E2eImports {
  readonly picks: ReadonlyArray<LibraryPick>;
  readonly written: ReadonlyArray<WrittenName>;
  readonly files: ReadonlyArray<UserFile>;
  readonly refused: ReadonlyArray<string>;
}

type Shape = ReadonlyArray<readonly [ScriptTokenKind, string?]>;

const PICK_ARGUMENT: Shape = [["punctuator", "("], ["string"], ["punctuator", ")"]];
const PICK_IMPORT_BEFORE: Shape = [
  ["identifier", "import"],
  ["punctuator", "{"],
];
const PICK_IMPORT_AFTER: Shape = [["punctuator", "}"], ["identifier", "from"], ["string"]];
const DEFINITION_BEFORE: Shape = [
  ["identifier", "export"],
  ["identifier", "function"],
];
const MODULE_IMPORTS: ReadonlyArray<Shape> = [
  [
    ["identifier", "import"],
    ["punctuator", "{"],
    ["identifier", LIBRARY_PART],
    ["punctuator", "}"],
    ["identifier", "from"],
  ],
  [
    ["identifier", "import"],
    ["identifier", "type"],
    ["punctuator", "{"],
    ["identifier", LIBRARY_PART_TYPE],
    ["punctuator", "}"],
    ["identifier", "from"],
  ],
];

function fits(tokens: ReadonlyArray<ScriptToken>, start: number, shape: Shape): boolean {
  return (
    start >= 0 &&
    shape.every(([kind, text], offset) => {
      const token = tokens[start + offset];
      return token?.kind === kind && (text === undefined || token.text === text);
    })
  );
}

function isStatic(token: ScriptToken): boolean {
  return (
    token.kind === "string" ||
    (token.kind === "template" && !token.afterExpression && !token.beforeExpression)
  );
}

function isLibraryPartImport(tokens: ReadonlyArray<ScriptToken>, at: number): boolean {
  const module = tokens[at + PICK_IMPORT_AFTER.length];
  return (
    fits(tokens, at - PICK_IMPORT_BEFORE.length, PICK_IMPORT_BEFORE) &&
    fits(tokens, at + 1, PICK_IMPORT_AFTER) &&
    LIBRARY_PART_SPECIFIER.test(module?.text ?? "")
  );
}

function linesBefore(text: string, offset: number): number {
  return text.slice(0, offset).split(LINE_BREAK).length - 1;
}

function writtenNames(spec: string, tokens: ReadonlyArray<ScriptToken>): WrittenName[] {
  const texts = tokens.filter((token) => token.kind === "string" || token.kind === "template");
  const ownSections = new Set(
    texts.flatMap((token) =>
      [...token.text.matchAll(OWN_SECTION)].map(([, name = ""]) => name.toLowerCase()),
    ),
  );
  const written = new Map<string, WrittenName>();
  for (const token of texts) {
    for (const match of token.text.matchAll(DAT_NAME)) {
      if (token.afterExpression && match.index === 0) continue;
      const name = match[0].replaceAll("\\", "/").replace(LEADING_RELATIVE, "").toLowerCase();
      if (ownSections.has(name) || written.has(name)) continue;
      written.set(name, { spec, line: token.line + linesBefore(token.text, match.index), name });
    }
  }
  return [...written.values()];
}

function libraryPartUse(spec: string, line: number): string {
  return `${spec}:${line} uses ${LIBRARY_PART} other than as ${LIBRARY_PART}("<part number>") or in import { ${LIBRARY_PART} } from "./${LIBRARY_PART_MODULE}", so verify-ldraw can't see which part it picks`;
}

function libraryPartModuleUse(spec: string, line: number, specifier: string): string {
  return `${spec}:${line} refers to ${specifier} other than in import { ${LIBRARY_PART} } or import type { ${LIBRARY_PART_TYPE} }, so verify-ldraw can't see which parts it picks`;
}

export function specImports(
  spec: string,
  source: string,
  definesLibraryPart: boolean,
): SpecImports {
  const tokens = scriptTokens(spec, source);
  const picks = new Map<string, LibraryPick>();
  const files = new Set<string>();
  const refused: string[] = [];
  tokens.forEach((token, at) => {
    if (token.kind === "identifier" && token.text === LIBRARY_PART) {
      const argument = tokens[at + 2];
      const isPick = tokens[at - 1]?.text !== "." && fits(tokens, at + 1, PICK_ARGUMENT);
      const isDefinition =
        definesLibraryPart &&
        fits(tokens, at - DEFINITION_BEFORE.length, DEFINITION_BEFORE) &&
        tokens[at + 1]?.text === "(";
      if (isPick && argument !== undefined) {
        if (!picks.has(argument.text)) {
          picks.set(argument.text, { spec, line: token.line, part: argument.text });
        }
      } else if (!isDefinition && !isLibraryPartImport(tokens, at)) {
        refused.push(libraryPartUse(spec, token.line));
      }
    }
    if (!isStatic(token)) return;
    if (
      LIBRARY_PART_SPECIFIER.test(token.text) &&
      !MODULE_IMPORTS.some((shape) => fits(tokens, at - shape.length, shape))
    ) {
      refused.push(libraryPartModuleUse(spec, token.line, token.text));
    }
    const file = IMPORTED_FILE.exec(token.text)?.[1];
    if (file !== undefined) files.add(file);
  });
  return {
    picks: [...picks.values()],
    written: writtenNames(spec, tokens),
    files: [...files],
    refused,
  };
}

async function specSources(repoRoot: string, directory: string): Promise<string[]> {
  const entries = await readdir(join(repoRoot, directory), { withFileTypes: true });
  const sources: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) sources.push(...(await specSources(repoRoot, path)));
    else if (entry.name.endsWith(SPEC_SOURCE)) sources.push(path);
  }
  return sources.toSorted(byCodePoints);
}

export async function readE2eImports(repoRoot: string, directory: string): Promise<E2eImports> {
  const picks: LibraryPick[] = [];
  const written: WrittenName[] = [];
  const refused: string[] = [];
  const paths = new Set<string>();
  const definition = join(directory, LIBRARY_PART_MODULE);
  for (const spec of await specSources(repoRoot, directory)) {
    const source = await readFile(join(repoRoot, spec), "utf8");
    const found = specImports(spec, source, spec === definition);
    picks.push(...found.picks);
    written.push(...found.written);
    refused.push(...found.refused);
    for (const path of found.files) paths.add(path);
  }
  const files = await Promise.all(
    [...paths].toSorted(byCodePoints).map(async (path) => ({
      path,
      source: await readFile(join(repoRoot, path), "utf8"),
    })),
  );
  return { picks, written, files, refused };
}

export function unpinnedLibraryPicks(lock: InputLock, picks: ReadonlyArray<LibraryPick>): string[] {
  return picks
    .filter(({ part }) => !pinsReference(lock, `${part}.dat`))
    .map(
      ({ spec, line, part }) =>
        `${spec}:${line} picks ${part} from the part library, but ldraw.lock.json doesn't pin ${part}.dat; run fetch-ldraw`,
    );
}

function libraryFileOf(name: string, library: ReadonlySet<string>): string | undefined {
  const candidates = LIBRARY_DIRECTORIES.some((directory) => name.startsWith(directory))
    ? [name]
    : LIBRARY_DIRECTORIES.map((directory) => `${directory}${name}`);
  return candidates.find((candidate) => library.has(candidate));
}

export function writtenLibraryReferences(
  written: ReadonlyArray<WrittenName>,
  library: ReadonlySet<string>,
): string[] {
  return written.flatMap(({ name }) => {
    const path = libraryFileOf(name, library);
    const directory = LIBRARY_DIRECTORIES.find((prefix) => path?.startsWith(prefix));
    return path === undefined || directory === undefined ? [] : [path.slice(directory.length)];
  });
}

export function unpinnedWrittenNames(
  lock: InputLock,
  written: ReadonlyArray<WrittenName>,
  library: ReadonlySet<string>,
): string[] {
  return written.flatMap(({ spec, line, name }) => {
    const path = libraryFileOf(name, library);
    return path === undefined || path in lock.files
      ? []
      : [
          `${spec}:${line} writes ${name}, which the LDraw library has as ${path}, but ldraw.lock.json doesn't pin it; run fetch-ldraw`,
        ];
  });
}
