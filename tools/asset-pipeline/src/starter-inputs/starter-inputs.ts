import { GithubMirror, Sha256Hex } from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import * as v from "valibot";
import { byCodePoints } from "../code-point-order.ts";
import type { RecordPackGroups } from "../library-bake/record-packs.ts";
import { modelStructure, parseLdraw, subfileReferences } from "../ldraw/parse.ts";

export const STARTER_INPUTS_PIN = "tools/asset-pipeline/starter-inputs.json";
export const STARTER_OUTSIDE_PARTS = "tools/asset-pipeline/starter-outside-parts.json";
export const STARTERS_DIRECTORY = "apps/web/starters";

const IMPORTS_DIRECTORY = "imports";
const SEARCH_DIRECTORIES = ["parts/", "p/"] as const;
const PART_DIRECTORY = "parts/";
const LDRAW_NAMESPACE = "ldraw:";
const DAT_SUFFIX = /\.dat$/iu;

export const StarterInputsPin = v.strictObject({
  source: GithubMirror,
  files: v.record(v.string(), Sha256Hex),
});
export type StarterInputsPin = v.InferOutput<typeof StarterInputsPin>;

export const StarterOutsideParts = v.record(v.string(), v.array(v.string()));
export type StarterOutsideParts = v.InferOutput<typeof StarterOutsideParts>;

export interface StarterImport {
  readonly path: string;
  readonly text: string;
}

export type LibraryFile = (path: string) => Promise<Uint8Array | undefined>;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sortedRecord(files: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).toSorted(([a], [b]) => byCodePoints(a, b)));
}

function libraryPaths(reference: string): ReadonlyArray<string> {
  return SEARCH_DIRECTORIES.map((directory) => directory + reference);
}

export async function starterImports(startersRoot: string): Promise<ReadonlyArray<StarterImport>> {
  const found: StarterImport[] = [];
  for (const starter of await readdir(startersRoot, { withFileTypes: true })) {
    if (!starter.isDirectory()) continue;
    const imports = join(startersRoot, starter.name, IMPORTS_DIRECTORY);
    const entries = await readdir(imports, { recursive: true, withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      found.push({
        path: relative(startersRoot, file).replaceAll("\\", "/"),
        text: await readFile(file, "utf8"),
      });
    }
  }
  return found.toSorted((a, b) => byCodePoints(a.path, b.path));
}

function starterReferences(imports: ReadonlyArray<StarterImport>): ReadonlyArray<string> {
  const references = new Set<string>();
  for (const { text } of imports) {
    const structure = modelStructure(text);
    for (const reference of [...structure.parts, ...structure.inlinePartReferences]) {
      references.add(reference);
    }
  }
  return [...references].toSorted(byCodePoints);
}

export function starterOutsideParts(
  imports: ReadonlyArray<StarterImport>,
  libraryFiles: ReadonlySet<string>,
  bundleParts: ReadonlySet<string>,
): StarterOutsideParts {
  const outside: Record<string, string[]> = {};
  for (const { path, text } of imports) {
    const parts = modelStructure(text)
      .parts.filter((reference) => libraryFiles.has(PART_DIRECTORY + reference))
      .map((reference) => LDRAW_NAMESPACE + reference.replace(DAT_SUFFIX, ""))
      .filter((part) => !bundleParts.has(part));
    if (parts.length > 0) outside[path] = [...new Set(parts)].toSorted(byCodePoints);
  }
  return outside;
}

export function starterRecordPacks(
  imports: ReadonlyArray<StarterImport>,
  libraryFiles: ReadonlySet<string>,
  bundleParts: ReadonlySet<string>,
): RecordPackGroups {
  const placed = new Map<string, Set<string>>();
  for (const { path, text } of imports) {
    const starter = path.slice(0, path.indexOf("/"));
    const parts = placed.get(starter) ?? new Set();
    placed.set(starter, parts);
    const { parts: references, inlinePartReferences } = modelStructure(text);
    for (const reference of [...references, ...inlinePartReferences]) {
      if (reference.includes("/") || !libraryFiles.has(PART_DIRECTORY + reference)) continue;
      parts.add(LDRAW_NAMESPACE + reference.replace(DAT_SUFFIX, ""));
    }
  }
  return Object.fromEntries(
    [...placed].map(([starter, found]) => {
      const parts = [...found].toSorted(byCodePoints);
      return [starter, { parts, outsideBundle: parts.filter((part) => !bundleParts.has(part)) }];
    }),
  );
}

interface Closure {
  readonly files: Readonly<Record<string, string>>;
  readonly unresolved: ReadonlyArray<string>;
}

async function closure(
  seeds: ReadonlyArray<string>,
  bundleFiles: Readonly<Record<string, string>>,
  read: LibraryFile,
): Promise<Closure> {
  const files: Record<string, string> = {};
  const unresolved: string[] = [];
  const seen = new Set<string>(seeds);
  const queue = [...seeds];
  for (let reference = queue.shift(); reference !== undefined; reference = queue.shift()) {
    const paths = libraryPaths(reference);
    if (paths.some((path) => Object.hasOwn(bundleFiles, path))) continue;
    let found: { readonly path: string; readonly bytes: Uint8Array } | null = null;
    for (const path of paths) {
      const bytes = await read(path);
      if (bytes) {
        found = { path, bytes };
        break;
      }
    }
    if (!found) {
      unresolved.push(reference);
      continue;
    }
    files[found.path] = sha256(found.bytes);
    for (const child of subfileReferences(parseLdraw(new TextDecoder().decode(found.bytes)))) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return { files: sortedRecord(files), unresolved: unresolved.toSorted(byCodePoints) };
}

export async function pinStarterInputs(
  source: GithubMirror,
  imports: ReadonlyArray<StarterImport>,
  bundleFiles: Readonly<Record<string, string>>,
  download: LibraryFile,
  directory: string,
): Promise<StarterInputsPin> {
  const stored: LibraryFile = async (path) => {
    const bytes = await download(path);
    if (!bytes) return undefined;
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    return bytes;
  };
  const { files, unresolved } = await closure(starterReferences(imports), bundleFiles, stored);
  if (unresolved.length > 0) {
    throw new Error(
      `the starters place LDraw files the pinned library lacks: ${unresolved.join(", ")}`,
    );
  }
  return { source, files };
}

export async function starterInputProblems(
  pin: StarterInputsPin,
  bundleSource: GithubMirror,
  imports: ReadonlyArray<StarterImport>,
  bundleFiles: Readonly<Record<string, string>>,
  directory: string,
): Promise<ReadonlyArray<string>> {
  const problems: string[] = [];
  if (JSON.stringify(pin.source) !== JSON.stringify(bundleSource)) {
    problems.push(
      `starter-inputs.json pins ${pin.source.repo}@${pin.source.commit}, but the bundle reads ${bundleSource.repo}@${bundleSource.commit}; run starter-inputs fetch`,
    );
  }
  const pinned: LibraryFile = async (path) =>
    Object.hasOwn(pin.files, path)
      ? new Uint8Array(await readFile(join(directory, path)).catch(() => new Uint8Array()))
      : undefined;
  const reached = await closure(starterReferences(imports), bundleFiles, pinned);
  for (const reference of reached.unresolved) {
    problems.push(`a starter places ${reference}, which no pin holds; run starter-inputs fetch`);
  }
  for (const [path, expected] of Object.entries(pin.files)) {
    if (!Object.hasOwn(reached.files, path)) {
      problems.push(
        `starter-inputs.json pins ${path}, which no starter places; run starter-inputs fetch`,
      );
    } else if (reached.files[path] !== expected) {
      problems.push(
        `${join(directory, path)} is missing or isn't the pinned file; run starter-inputs restore`,
      );
    }
  }
  return problems;
}
