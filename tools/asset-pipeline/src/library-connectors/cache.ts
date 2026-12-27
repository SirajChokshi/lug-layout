import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { arch, platform } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import * as v from "valibot";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
export const CACHE_ROOT = join(REPO_ROOT, ".cache", "library-connectors-results");
const VERSION = 1;
const READS = 64;
const MODEL_FILE = /\.(?:dat|ldr|mpd)$/iu;
const REFERENCE = /[^\s[\]=,;"<>]+\.(?:dat|ldr|mpd)/giu;
const SUBFILE = /^[ \t]*1[ \t]+(?:\S+[ \t]+){13}([^\r\n]+)/gmu;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/gu;

export type PackedFiles = Map<string, Buffer>;

const Metadata = v.object({
  version: v.literal(VERSION),
  global: v.string(),
  key: v.string(),
  files: v.record(v.string(), v.string()),
  checksum: v.string(),
});
type Metadata = v.InferOutput<typeof Metadata>;

export interface InputRoot {
  readonly name: string;
  readonly path: string;
}

export interface CacheInputs {
  readonly phase: string;
  readonly binary: string;
  readonly roots: ReadonlyArray<InputRoot>;
  readonly files: ReadonlyArray<string>;
  readonly extra?: unknown;
  readonly globalParts?: ReadonlyArray<string>;
  readonly virtualFiles?: ReadonlyMap<string, string>;
}

export interface CacheState {
  readonly inputs: CacheInputs;
  readonly global: string;
  readonly key: string;
  readonly files: ReadonlyMap<string, string>;
  readonly previous: Metadata | null;
  readonly cached: PackedFiles | null;
  readonly hit: boolean;
}

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function listFiles(root: string): Promise<ReadonlyArray<string>> {
  const found: string[] = [];
  const visit = async (folder: string): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) found.push(relative(root, path).replaceAll("\\", "/"));
      else if (entry.isSymbolicLink()) {
        const target = await stat(path);
        if (target.isDirectory()) await visit(path);
        else if (target.isFile()) found.push(relative(root, path).replaceAll("\\", "/"));
      }
    }
  };
  await visit(root);
  return found.toSorted();
}

async function parallel<T>(
  items: ReadonlyArray<T>,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(READS, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        if (item !== undefined) await work(item);
      }
    }),
  );
}

const snapshots = new Map<string, Promise<ReadonlyMap<string, string>>>();

function snapshot(root: InputRoot): Promise<ReadonlyMap<string, string>> {
  const id = `${root.name}\0${root.path}`;
  let found = snapshots.get(id);
  if (found === undefined) {
    found = (async () => {
      const files = new Map<string, string>();
      const names = await listFiles(root.path);
      await parallel(names, async (name) => {
        files.set(`${root.name}/${name}`, sha256(await readFile(join(root.path, name))));
      });
      return files;
    })();
    snapshots.set(id, found);
  }
  return found;
}

function modelName(path: string): string {
  return basename(path.replaceAll("\\", "/")).toLowerCase();
}

export function partFile(part: string): string {
  return `${modelName(part)}.dat`;
}

function references(text: string): ReadonlySet<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(REFERENCE)) found.add(modelName(match[0]));
  for (const match of text.matchAll(SUBFILE)) {
    const reference = match[1]?.trim();
    if (reference !== undefined && reference !== "") found.add(modelName(reference));
  }
  return found;
}

interface Graph {
  readonly forward: ReadonlyMap<string, ReadonlySet<string>>;
  readonly reverse: ReadonlyMap<string, ReadonlySet<string>>;
}

function addEdge(map: Map<string, Set<string>>, from: string, to: string): void {
  let edges = map.get(from);
  if (edges === undefined) {
    edges = new Set();
    map.set(from, edges);
  }
  edges.add(to);
}

async function graphOf(roots: ReadonlyArray<InputRoot>): Promise<Graph> {
  const forward = new Map<string, Set<string>>();
  const reverse = new Map<string, Set<string>>();
  const link = (from: string, to: string): void => {
    addEdge(forward, from, to);
    addEdge(reverse, to, from);
  };
  for (const root of roots) {
    const names = await listFiles(root.path);
    await parallel(names, async (name) => {
      const file = modelName(name);
      if (!MODEL_FILE.test(file)) return;
      if (file.endsWith(".faces.dat")) link(file.replace(/\.faces\.dat$/u, ".dat"), file);
      const text = await readFile(join(root.path, name), "utf8");
      for (const reference of references(text)) link(file, reference);
    });
  }
  return { forward, reverse };
}

function closure(
  edges: ReadonlyMap<string, ReadonlySet<string>>,
  start: Iterable<string>,
): Set<string> {
  const seen = new Set(start);
  const pending = [...seen];
  while (pending.length > 0) {
    const next = pending.pop();
    if (next === undefined) break;
    for (const edge of edges.get(next) ?? []) {
      if (!seen.has(edge)) {
        seen.add(edge);
        pending.push(edge);
      }
    }
  }
  return seen;
}

const graphs = new Map<string, Promise<Graph>>();

function graph(roots: ReadonlyArray<InputRoot>): Promise<Graph> {
  const id = JSON.stringify(roots);
  let found = graphs.get(id);
  if (found === undefined) {
    found = graphOf(roots);
    graphs.set(id, found);
  }
  return found;
}

let code: Promise<string> | undefined;

async function resolveImport(from: string, specifier: string): Promise<string | null> {
  let path: string | null = null;
  if (specifier.startsWith(".")) path = resolve(dirname(from), specifier);
  else if (specifier.startsWith("@brr/")) {
    const [, name = "", ...rest] = specifier.split("/");
    const folder = join(REPO_ROOT, "packages", name);
    const manifest = join(folder, "package.json");
    if (!existsSync(manifest)) throw new Error(`${from} imports unknown package ${specifier}`);
    const parsed: unknown = JSON.parse(await readFile(manifest, "utf8"));
    const exports = v.parse(
      v.object({ exports: v.optional(v.record(v.string(), v.unknown())) }),
      parsed,
    ).exports;
    const target = exports?.[rest.length === 0 ? "." : `./${rest.join("/")}`];
    if (typeof target !== "string")
      throw new Error(`${from} imports ${specifier}, which has no source export`);
    path = resolve(folder, target);
  }
  if (path === null) return null;
  for (const candidate of [path, `${path}.ts`, join(path, "index.ts")]) {
    if (existsSync(candidate) && (await stat(candidate)).isFile()) return candidate;
  }
  throw new Error(`${from} imports ${specifier}, which cannot be resolved`);
}

function codeKey(): Promise<string> {
  code ??= (async () => {
    const pending = [fileURLToPath(new URL("./cli.ts", import.meta.url))];
    const seen = new Map<string, string>();
    while (pending.length > 0) {
      const path = pending.pop();
      if (path === undefined) break;
      const name = relative(REPO_ROOT, path);
      if (seen.has(name)) continue;
      const content = await readFile(path);
      seen.set(name, sha256(content));
      if (!path.endsWith(".ts")) continue;
      for (const match of content.toString("utf8").matchAll(IMPORT)) {
        const specifier = match[1];
        if (specifier === undefined) continue;
        const resolved = await resolveImport(path, specifier);
        if (resolved !== null) pending.push(resolved);
      }
    }
    seen.set("pnpm-lock.yaml", sha256(await readFile(join(REPO_ROOT, "pnpm-lock.yaml"))));
    return sha256(JSON.stringify([...seen].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  })();
  return code;
}

function sortedEntries(
  files: ReadonlyMap<string, string>,
): ReadonlyArray<readonly [string, string]> {
  return [...files].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function pack(files: PackedFiles): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, content] of files) {
    const encoded = Buffer.from(name, "utf8");
    const header = Buffer.allocUnsafe(8);
    header.writeUInt32LE(encoded.length, 0);
    header.writeUInt32LE(content.length, 4);
    chunks.push(header, encoded, content);
  }
  return gzipSync(Buffer.concat(chunks), { level: 1 });
}

export function unpack(data: Buffer): PackedFiles {
  const bytes = gunzipSync(data);
  const files: PackedFiles = new Map();
  let at = 0;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) throw new Error("truncated cache entry");
    const nameLength = bytes.readUInt32LE(at);
    const length = bytes.readUInt32LE(at + 4);
    at += 8;
    if (at + nameLength + length > bytes.length) throw new Error("truncated cache entry");
    const name = bytes.toString("utf8", at, at + nameLength);
    at += nameLength;
    files.set(name, bytes.subarray(at, at + length));
    at += length;
  }
  return files;
}

export function jsonFiles(value: unknown): PackedFiles {
  return new Map([["result.json", Buffer.from(JSON.stringify(value))]]);
}

export function jsonResult(files: PackedFiles): unknown {
  const result = files.get("result.json");
  if (result === undefined) throw new Error("cache has no result");
  return JSON.parse(result.toString("utf8")) as unknown;
}

export async function readTree(root: string, prefix = ""): Promise<PackedFiles> {
  const files: PackedFiles = new Map();
  await parallel(await listFiles(root), async (name) => {
    files.set(`${prefix}${name}`, await readFile(join(root, name)));
  });
  return files;
}

export async function writeTree(root: string, files: PackedFiles, prefix = ""): Promise<void> {
  const selected = [...files].filter(([name]) => name.startsWith(prefix));
  const folders = new Set(selected.map(([name]) => dirname(join(root, name.slice(prefix.length)))));
  await mkdir(root, { recursive: true });
  for (const folder of folders) await mkdir(folder, { recursive: true });
  await parallel(selected, async ([name, content]) => {
    await writeFile(join(root, name.slice(prefix.length)), content);
  });
}

export async function openCache(inputs: CacheInputs): Promise<CacheState> {
  const files = new Map<string, string>();
  for (const root of inputs.roots) {
    for (const [name, digest] of await snapshot(root)) files.set(name, digest);
  }
  for (const [name, digest] of inputs.virtualFiles ?? []) files.set(name, digest);
  const globalParts: unknown[] = [
    VERSION,
    inputs.phase,
    platform(),
    arch(),
    sha256(await readFile(join(REPO_ROOT, "target", "release", inputs.binary))),
    await codeKey(),
    inputs.extra ?? null,
  ];
  for (const file of inputs.files)
    globalParts.push([relative(REPO_ROOT, file), sha256(await readFile(file))]);
  const global = sha256(JSON.stringify(globalParts));
  const key = sha256(JSON.stringify([global, sortedEntries(files)]));
  let previous: Metadata | null = null;
  let cached: PackedFiles | null = null;
  try {
    const metadata = v.parse(
      Metadata,
      JSON.parse(await readFile(join(CACHE_ROOT, `${inputs.phase}.json`), "utf8")),
    );
    if (metadata.global === global) {
      const data = await readFile(join(CACHE_ROOT, `${inputs.phase}.gz`));
      const { checksum, ...stored } = metadata;
      if (cacheChecksum(stored, data) === checksum) {
        cached = unpack(data);
        previous = metadata;
      }
    }
  } catch {
    previous = null;
    cached = null;
  }
  const hit = previous !== null && cached !== null && previous.key === key;
  if (hit) process.stdout.write(`${inputs.phase}: reused the cached result of identical inputs\n`);
  return { inputs, global, key, files, previous, cached, hit };
}

export async function changedParts(state: CacheState): Promise<ReadonlySet<string> | null> {
  if (state.previous === null || state.cached === null) return null;
  const previous = state.previous.files;
  const changed = new Set<string>();
  for (const [name, digest] of state.files) {
    if (previous[name] !== digest) changed.add(name);
  }
  for (const name of Object.keys(previous)) {
    if (!state.files.has(name)) changed.add(name);
  }
  const start: string[] = [];
  for (const name of changed) {
    const file = modelName(name);
    if (!MODEL_FILE.test(file)) return null;
    start.push(file);
  }
  const dependencies = await graph(state.inputs.roots);
  const globalParts = state.inputs.globalParts ?? [];
  if (globalParts.length > 0) {
    const global = closure(dependencies.forward, globalParts.map(modelName));
    if (start.some((name) => global.has(name))) return null;
  }
  return closure(dependencies.reverse, start);
}

function cacheChecksum(metadata: Omit<Metadata, "checksum">, data: Buffer): string {
  return createHash("sha256").update(JSON.stringify(metadata)).update(data).digest("hex");
}

export async function saveCache(state: CacheState, files: PackedFiles): Promise<void> {
  if (state.hit) return;
  await mkdir(CACHE_ROOT, { recursive: true });
  const phase = state.inputs.phase;
  const metadataPath = join(CACHE_ROOT, `${phase}.json`);
  const dataPath = join(CACHE_ROOT, `${phase}.gz`);
  const data = pack(files);
  const stored = {
    version: VERSION,
    global: state.global,
    key: state.key,
    files: Object.fromEntries(sortedEntries(state.files)),
  } as const;
  const metadata: Metadata = { ...stored, checksum: cacheChecksum(stored, data) };
  await rm(metadataPath, { force: true });
  const temporary = `${dataPath}.${process.pid}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, dataPath);
  await writeFile(metadataPath, JSON.stringify(metadata));
  const output = process.env["GITHUB_OUTPUT"];
  if (output !== undefined && output !== "") {
    await appendFile(output, "connector-cache-updated=true\n");
  }
}
