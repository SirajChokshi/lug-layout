import { BrickCompiler } from "@brr/import";
import { TrackInterlock, type TrackGeometryQuery } from "@brr/schema/bundle";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as v from "valibot";
import { bakedRolling } from "./library-bake-rolling.ts";
import {
  comparesWholeLibrary,
  dealtTo,
  shardName,
  sweepShard,
  wholeLibraryShard,
  type SweepShard,
} from "./sweep-shard.ts";

const LIBRARY_KEY = "track-geometry-parity";
const PART_FOLDER = "parts/";
const SEARCH_FOLDERS = [PART_FOLDER, "p/"];
const PART_EXTENSION = ".dat";
const BUNDLE_PART_PREFIX = "ldraw:";
const NATIVE_BATCH_PARTS = 100;
const WASM_BATCH_PARTS = 16;
const MISMATCHES_SHOWN = 20;
const PER_PART_OPS = ["ends", "gate-candidates", "rail-profiles", "library-survey"] as const;
const WHEELSET_MARK = "#";

type PerPartOp = (typeof PER_PART_OPS)[number];
type ImportPiecesQuery = Extract<TrackGeometryQuery, { readonly op: "import-pieces" }>;
type ImportRequest = Omit<ImportPiecesQuery, "op" | "parts">;

const PartRows = v.array(v.looseObject({ part: v.string() }));
const EndsRows = v.array(
  v.union([
    v.looseObject({ part: v.string(), ends: v.array(v.unknown()) }),
    v.object({ part: v.string(), error: v.string() }),
  ]),
);
const CatalogReport = v.object({
  pieces: v.array(v.looseObject({ part: v.string() })),
  interlock: TrackInterlock,
  contactColors: v.array(v.number()),
});
const GatePool = v.object({ pool: v.object({ railway: v.array(v.string()) }) });
const GeometryRails = v.object({
  rails: v.array(
    v.object({
      part: v.string(),
      railHeads: v.array(v.object({ from: v.string(), to: v.string() })),
    }),
  ),
});
const SurveyRows = v.array(
  v.looseObject({
    part: v.string(),
    faceEnds: v.optional(v.number()),
    error: v.optional(v.string()),
  }),
);
const ThirdPartyTrack = v.object({
  sources: v.array(v.looseObject({ namespace: v.string(), track: v.array(v.string()) })),
});
const MeasuredRows = v.array(v.looseObject({ part: v.string(), piece: v.optional(v.unknown()) }));

type PartRow = v.InferOutput<typeof PartRows>[number];

interface WasmTask {
  readonly query: TrackGeometryQuery;
  readonly root: string;
  readonly isolated?: boolean;
}

async function libraryPaths(root: string): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
  for (const path of files) {
    const key = relative(root, path).replaceAll("\\", "/").toLowerCase();
    const indexed =
      SEARCH_FOLDERS.some((folder) => key.startsWith(folder)) && key.endsWith(PART_EXTENSION);
    if (indexed && !paths.has(key)) paths.set(key, path);
  }
  return paths;
}

function libraryParts(paths: ReadonlyMap<string, string>): ReadonlyArray<string> {
  return [...paths.keys()]
    .filter((key) => key.startsWith(PART_FOLDER) && !key.slice(PART_FOLDER.length).includes("/"))
    .map((key) => key.slice(PART_FOLDER.length, -PART_EXTENSION.length))
    .toSorted();
}

function native(binary: string, request: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(JSON.parse(Buffer.concat(out).toString("utf8")));
      else reject(new Error(`${binary}: ${Buffer.concat(err).toString("utf8")}`));
    });
    child.stdin.end(JSON.stringify(request));
  });
}

function batchesOf(
  parts: ReadonlyArray<string>,
  size: number,
): ReadonlyArray<ReadonlyArray<string>> {
  const batches: string[][] = [];
  for (let start = 0; start < parts.length; start += size)
    batches.push(parts.slice(start, start + size));
  return batches;
}

async function inBatches<T>(
  parts: ReadonlyArray<string>,
  size: number,
  concurrency: number,
  run: (batch: ReadonlyArray<string>) => Promise<ReadonlyArray<T>>,
): Promise<ReadonlyArray<T>> {
  return eachBatch(batchesOf(parts, size), concurrency, run);
}

async function eachBatch<T>(
  batches: ReadonlyArray<ReadonlyArray<string>>,
  concurrency: number,
  run: (batch: ReadonlyArray<string>, index: number) => Promise<ReadonlyArray<T>>,
): Promise<ReadonlyArray<T>> {
  const results = Array.from({ length: batches.length }, (): ReadonlyArray<T> => []);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < batches.length; i = next++) {
      const batch = batches[i];
      if (batch !== undefined) results[i] = await run(batch, i);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results.flat();
}

function subfilePaths(text: string): ReadonlyArray<string> {
  const paths: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("1")) continue;
    const tokens = trimmed.split(/\s+/u);
    if (tokens[0] !== "1" || tokens.length < 15) continue;
    const reference = tokens.slice(14).join(" ").replaceAll("\\", "/").toLowerCase();
    paths.push(`parts/${reference}`, `p/${reference}`, reference);
  }
  return paths;
}

class WasmTrackGeometry {
  private readonly library = {
    key: LIBRARY_KEY,
    files: new Map<string, string>(),
    absent: new Set<string>(),
  };

  constructor(
    private readonly compiler: BrickCompiler,
    private readonly paths: ReadonlyMap<string, string>,
  ) {}

  async answer(query: TrackGeometryQuery): Promise<unknown> {
    for (;;) {
      const reply = this.compiler.trackGeometry(query, this.library);
      if (reply.status === "geometry") return reply.result;
      const pending = [...reply.paths];
      while (pending.length > 0) {
        const level = [
          ...new Set(
            pending
              .splice(0)
              .filter((path) => !this.library.files.has(path) && !this.library.absent.has(path)),
          ),
        ];
        for (const chunk of batchesOf(level, 64)) {
          await Promise.all(
            chunk.map(async (path) => {
              const file = this.paths.get(path);
              if (file === undefined) {
                this.library.absent.add(path);
              } else {
                const text = await readFile(file, "utf8");
                this.library.files.set(path, text);
                for (const child of subfilePaths(text)) pending.push(child);
              }
            }),
          );
        }
      }
    }
  }
}

function perPartQuery(
  op: PerPartOp,
  parts: ReadonlyArray<string>,
  catalogParts: ReadonlyArray<string>,
): TrackGeometryQuery {
  return op === "library-survey"
    ? { op, parts: [...parts], catalogParts: [...catalogParts] }
    : { op, parts: [...parts] };
}

function importQuery(request: ImportRequest, parts: ReadonlyArray<string>): ImportPiecesQuery {
  return { ...request, op: "import-pieces", parts: [...parts] };
}

async function serveWorker(wasm: string): Promise<void> {
  const port = parentPort;
  if (port === null) throw new Error("parity worker has no parent");
  const module = new WebAssembly.Module(await readFile(wasm));
  const libraries = new Map<string, WasmTrackGeometry>();
  port.on("message", (task: WasmTask | null) => {
    if (task === null) {
      port.close();
      return;
    }
    void (async () => {
      let geometry = libraries.get(task.root);
      if (geometry === undefined) {
        geometry = new WasmTrackGeometry(new BrickCompiler(module), await libraryPaths(task.root));
        libraries.set(task.root, geometry);
      }
      port.postMessage({ result: await geometry.answer(task.query) });
    })();
  });
  port.postMessage({ result: null });
}

async function importRequest(
  values: { readonly bake: string; readonly gate: string; readonly geometry: string },
  catalogParts: ReadonlyArray<string>,
  interlock: TrackInterlock,
  contactColors: ReadonlyArray<number>,
): Promise<ImportRequest> {
  const pool = v
    .parse(GatePool, JSON.parse(await readFile(values.gate, "utf8")))
    .pool.railway.map((entry) => {
      const at = entry.lastIndexOf(WHEELSET_MARK);
      return { part: entry.slice(0, at), wheelset: Number(entry.slice(at + 1)) };
    });
  const rolling = await bakedRolling(values.bake, new Set(pool.map(({ part }) => part)));
  const wheelsets = pool.map(({ part, wheelset }) => {
    const found = rolling.get(part);
    if (found === undefined)
      throw new Error(`the library bake has no rolling surfaces for ${part}`);
    return { surfaces: [...found.surfaces], wheelset };
  });
  const rails = v
    .parse(GeometryRails, JSON.parse(await readFile(values.geometry, "utf8")))
    .rails.map((rail) => ({
      part: rail.part,
      heads: rail.railHeads.map(({ from, to }): [string, string] => [from, to]),
    }));
  return {
    catalogParts: [...catalogParts],
    contactColors: [...contactColors],
    rails,
    wheelsets,
    interlock,
  };
}

function decodedRows(value: unknown, what: string): ReadonlyArray<PartRow> {
  const decoded = v.safeParse(PartRows, value);
  if (!decoded.success) throw new Error(`${what} doesn't answer with a row per part`);
  return decoded.output;
}

async function runWasm(
  wasm: string,
  tasks: ReadonlyArray<WasmTask>,
  workers: number,
): Promise<ReadonlyArray<unknown>> {
  const results: unknown[] = Array.from({ length: tasks.length });
  let next = 0;
  const active = new Set<Worker>();
  const run = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: wasm,
        execArgv: process.execArgv,
      });
      active.add(worker);
      let current = -1;
      let replace = false;
      worker.on("message", (message: { readonly result: unknown }) => {
        if (current >= 0) {
          results[current] = message.result;
          if (tasks[current]?.isolated === true) {
            current = -1;
            replace = next < tasks.length;
            worker.postMessage(null, []);
            return;
          }
        }
        const index = next++;
        const task = tasks[index];
        if (task === undefined) {
          current = -1;
          worker.postMessage(null, []);
        } else {
          current = index;
          worker.postMessage(task, []);
        }
      });
      worker.once("error", reject);
      worker.once("exit", (code) => {
        active.delete(worker);
        if (code !== 0) reject(new Error(`parity worker exited with ${code}`));
        else if (current >= 0) reject(new Error("parity worker exited before answering"));
        else if (replace) run().then(resolve, reject);
        else resolve();
      });
    });
  try {
    await Promise.all(Array.from({ length: Math.min(workers, tasks.length) }, run));
  } finally {
    await Promise.all([...active].map((worker) => worker.terminate()));
  }
  return results;
}

function compared(
  what: string,
  expected: ReadonlyArray<PartRow>,
  actual: ReadonlyArray<PartRow>,
): { readonly identical: number; readonly mismatches: ReadonlyArray<string> } {
  const byPart = new Map(actual.map((row) => [row.part, row]));
  const mismatches: string[] = [];
  let identical = 0;
  for (const row of expected) {
    const other = byPart.get(row.part);
    if (other === undefined) mismatches.push(`${row.part}: no WASM ${what}`);
    else if (isDeepStrictEqual(row, other)) identical++;
    else mismatches.push(`${row.part}: ${what} differ`);
  }
  return { identical, mismatches };
}

function balancedParts(
  shard: SweepShard | null,
  library: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const original = dealtTo(shard, library, (part) => part, "library parts");
  if (shard === null || shard.count === 1 || library.length < shard.count * 5) return original;
  const weights = Array.from({ length: shard.count }, (_, i) => (i === 0 ? 4 : 5));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const current = weights.map(() => 0);
  const result: string[] = [];
  for (const part of library) {
    let chosen = 0;
    for (let i = 0; i < shard.count; i++) {
      current[i] = (current[i] ?? 0) + (weights[i] ?? 0);
      if ((current[i] ?? 0) > (current[chosen] ?? 0)) chosen = i;
    }
    current[chosen] = (current[chosen] ?? 0) - total;
    if (chosen === shard.index - 1) result.push(part);
  }
  return result;
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

class Dependencies {
  private readonly files = new Map<
    string,
    { readonly hash: string; readonly children: ReadonlyArray<string> } | null
  >();
  private readonly closures = new Map<string, string>();

  constructor(private readonly paths: ReadonlyMap<string, string>) {}

  private file(
    path: string,
  ): { readonly hash: string; readonly children: ReadonlyArray<string> } | null {
    if (!this.files.has(path)) {
      const file = this.paths.get(path);
      if (file === undefined) {
        this.files.set(path, null);
      } else {
        const bytes = readFileSync(file);
        this.files.set(path, {
          hash: digest(bytes),
          children: subfilePaths(bytes.toString("utf8")),
        });
      }
    }
    return this.files.get(path) ?? null;
  }

  of(parts: ReadonlyArray<string>): string {
    const memo = JSON.stringify(parts);
    const known = this.closures.get(memo);
    if (known !== undefined) return known;
    const pending = parts.flatMap((part) => {
      const reference = `${part}${PART_EXTENSION}`.toLowerCase();
      return [`parts/${reference}`, `p/${reference}`, reference];
    });
    const seen = new Set<string>();
    const entries: string[] = [];
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
      if (seen.has(path)) continue;
      seen.add(path);
      const file = this.file(path);
      entries.push(`${path}\0${file?.hash ?? "-"}`);
      if (file !== null) pending.push(...file.children);
    }
    const result = digest(entries.toSorted().join("\n"));
    this.closures.set(memo, result);
    return result;
  }
}

const CACHE_SOURCE_INPUTS = [
  "package.json",
  "packages/catalog",
  "packages/domain",
  "packages/engine-wasm",
  "packages/import",
  "packages/math",
  "packages/schema",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tools/e2e/package.json",
  "tools/e2e/src/library-bake-rolling.ts",
  "tools/e2e/src/sweep-shard.ts",
  "tools/e2e/src/track-geometry-parity.ts",
] as const;

const CacheFile = v.object({
  identity: v.string(),
  entries: v.array(v.tuple([v.string(), v.unknown()])),
});

class VerifiedCache {
  readonly next = new Map<string, unknown>();
  reused = 0;

  private constructor(
    private readonly path: string,
    private readonly identity: string,
    private readonly previous: ReadonlyMap<string, unknown>,
  ) {}

  static async open(
    path: string | undefined,
    reuse: boolean,
    nativeBinary: string,
    wasm: string,
  ): Promise<VerifiedCache | null> {
    if (path === undefined || path === "") return null;
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const sources = execFileSync(
      "git",
      ["ls-files", "-z", "--", ...CACHE_SOURCE_INPUTS.map((input) => `:(top,literal)${input}`)],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter((source) => source !== "")
      .toSorted();
    const sourceHash = createHash("sha256");
    for (const source of sources) {
      sourceHash.update(`${source}\0${digest(readFileSync(join(root, source)))}\n`);
    }
    const identity = digest(
      [
        "track-geometry-parity-v2",
        process.version,
        digest(await readFile(nativeBinary)),
        digest(await readFile(wasm)),
        sourceHash.digest("hex"),
      ].join("\0"),
    );
    let previous = new Map<string, unknown>();
    if (reuse) {
      try {
        const parsed = v.parse(
          CacheFile,
          JSON.parse(gunzipSync(await readFile(path)).toString("utf8")),
        );
        if (parsed.identity === identity) previous = new Map(parsed.entries);
      } catch {
        previous = new Map();
      }
    }
    return new VerifiedCache(path, identity, previous);
  }

  get(key: string): { readonly value: unknown } | null {
    if (!this.previous.has(key)) return null;
    const value = this.previous.get(key);
    this.next.set(key, value);
    this.reused++;
    return { value };
  }

  set(key: string, value: unknown): void {
    this.next.set(key, value);
  }

  async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(
      this.path,
      gzipSync(JSON.stringify({ identity: this.identity, entries: [...this.next] })),
    );
  }
}

function background<T>(promise: Promise<T>): Promise<T> {
  void promise.catch(() => undefined);
  return promise;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      wasm: {
        type: "string",
        default: "../../packages/engine-wasm/dist/brick-compile.wasm",
      },
      native: { type: "string", default: "../../target/release/track-geometry" },
      ldraw: { type: "string", default: "../../.cache/ldraw-library" },
      catalog: { type: "string", default: "../../docs/verified-facts/track-catalog.json" },
      bake: { type: "string", default: "../../.cache/library-bake" },
      gate: { type: "string", default: "../../docs/verified-facts/track-gate.json" },
      geometry: { type: "string", default: "../../docs/verified-facts/geometry.json" },
      thirdParty: { type: "string", default: "../../tools/asset-pipeline/third-party-track.json" },
      vendors: { type: "string", default: "../../.cache/third-party" },
      workers: { type: "string", default: String(availableParallelism()) },
      shard: { type: "string" },
    },
  });
  const workers = Number(values.workers);
  const runShard = sweepShard(values.shard);
  const wholeLibraryLeftTo =
    runShard === null || comparesWholeLibrary(runShard) ? null : wholeLibraryShard(runShard.count);
  const wholeLibrary = wholeLibraryLeftTo === null;
  const roots = [values.ldraw];
  const paths = await libraryPaths(values.ldraw);
  const library = libraryParts(paths);
  const parts = balancedParts(runShard, library);
  const share =
    runShard === null
      ? ""
      : ` shard ${shardName(runShard)} (${parts.length} of ${library.length} library parts)`;
  const catalogReport = v.parse(CatalogReport, JSON.parse(await readFile(values.catalog, "utf8")));
  const catalogParts = catalogReport.pieces
    .map((piece) => piece.part)
    .filter((part) => part.startsWith(BUNDLE_PART_PREFIX))
    .map((part) => part.slice(BUNDLE_PART_PREFIX.length));
  const catalogQuery = {
    op: "catalog",
    parts: catalogParts,
    contactColors: catalogReport.contactColors,
  } as const;

  const nativeStarted = performance.now();
  const sources = wholeLibrary
    ? v.parse(ThirdPartyTrack, JSON.parse(await readFile(values.thirdParty, "utf8"))).sources
    : [];
  const request = await importRequest(
    values,
    catalogParts,
    catalogReport.interlock,
    catalogReport.contactColors,
  );
  const cache = await VerifiedCache.open(
    process.env["TRACK_GEOMETRY_PARITY_CACHE"],
    process.env["TRACK_GEOMETRY_PARITY_REUSE"] === "true",
    values.native,
    values.wasm,
  );
  const dependencies = new Dependencies(paths);
  const catalogDependency = cache === null ? "" : dependencies.of(catalogParts);
  const partDependency = (part: string, withCatalog: boolean): string =>
    withCatalog ? `${dependencies.of([part])}:${catalogDependency}` : dependencies.of([part]);
  const pendingCache: Array<readonly [string, () => unknown]> = [];
  const remember = (key: string | null, value: () => unknown): void => {
    if (cache !== null && key !== null) pendingCache.push([key, value]);
  };

  const cachedParts = new Map<PerPartOp, ReadonlyMap<string, ReadonlyArray<PartRow>>>();
  const perPart = async <T extends { readonly part: string }>(
    op: PerPartOp,
    selected: ReadonlyArray<string>,
    size: number,
    decode: (value: unknown) => ReadonlyArray<T>,
    compute: (batch: ReadonlyArray<string>) => Promise<ReadonlyArray<T>>,
  ): Promise<ReadonlyArray<T>> => {
    if (cache === null) return inBatches(selected, size, workers, compute);
    const hits = new Map<string, ReadonlyArray<T>>();
    const keys = new Map<string, string>();
    const missing: string[] = [];
    for (const part of selected) {
      const key = digest(
        JSON.stringify([
          "library",
          perPartQuery(op, [part], catalogParts),
          partDependency(part, op === "library-survey"),
        ]),
      );
      keys.set(part, key);
      const hit = cache.get(key);
      if (hit === null) missing.push(part);
      else hits.set(part, decode(hit.value));
    }
    cachedParts.set(op, hits);
    const computed = await inBatches(missing, size, workers, compute);
    const byPart = Map.groupBy(computed, (row) => row.part);
    for (const part of missing) {
      remember(keys.get(part) ?? null, () => byPart.get(part) ?? []);
    }
    return selected.flatMap((part) => hits.get(part) ?? byPart.get(part) ?? []);
  };

  const catalogKey =
    cache !== null && wholeLibrary
      ? digest(JSON.stringify(["library", catalogQuery, catalogDependency]))
      : null;
  const cachedCatalog = catalogKey === null || cache === null ? null : cache.get(catalogKey);
  const nativeCatalogPending = background(
    !wholeLibrary
      ? Promise.resolve(null)
      : cachedCatalog !== null
        ? Promise.resolve(cachedCatalog.value)
        : native(values.native, { ...catalogQuery, roots, curves: [] }),
  );
  const thirdPartyQueries = await Promise.all(
    sources.map(async ({ namespace, track }) => {
      const root = join(values.vendors, namespace);
      const query = importQuery(request, track);
      const key =
        cache === null
          ? null
          : digest(
              JSON.stringify([
                `third-party:${namespace}`,
                query,
                new Dependencies(await libraryPaths(root)).of([...track, ...catalogParts]),
              ]),
            );
      const hit = key === null || cache === null ? null : cache.get(key);
      return { namespace, root, query, key, hit };
    }),
  );

  const endsRows = await perPart(
    "ends",
    parts,
    NATIVE_BATCH_PARTS,
    (value) => v.parse(EndsRows, value),
    async (batch) =>
      v.parse(EndsRows, await native(values.native, { op: "ends", roots, parts: batch })),
  );
  const faceEndRows = endsRows.filter((row) => "ends" in row && row.ends.length > 0);
  const unreadableRows = endsRows.filter((row) => "error" in row);
  const faceEndParts = faceEndRows.map((row) => row.part);
  if (faceEndParts.length === 0) throw new Error("the face rule found no ends in the library");
  const surveyRows = await perPart(
    "library-survey",
    parts,
    NATIVE_BATCH_PARTS,
    (value) => v.parse(SurveyRows, value),
    async (batch) =>
      v.parse(
        SurveyRows,
        await native(values.native, { op: "library-survey", roots, parts: batch, catalogParts }),
      ),
  );
  const expected: Record<PerPartOp, ReadonlyArray<PartRow>> = {
    ends: [...faceEndRows, ...unreadableRows],
    "gate-candidates": await perPart(
      "gate-candidates",
      faceEndParts,
      WASM_BATCH_PARTS,
      (value) => decodedRows(value, "cached gate-candidates"),
      async (batch) =>
        decodedRows(
          await native(values.native, { op: "gate-candidates", roots, parts: batch }),
          "native gate-candidates",
        ),
    ),
    "rail-profiles": await perPart(
      "rail-profiles",
      faceEndParts,
      WASM_BATCH_PARTS,
      (value) => decodedRows(value, "cached rail-profiles"),
      async (batch) =>
        decodedRows(
          await native(values.native, { op: "rail-profiles", roots, parts: batch }),
          "native rail-profiles",
        ),
    ),
    "library-survey": surveyRows,
  };
  const catalog = new Set(catalogParts);
  const importParts = surveyRows.map((row) => row.part).filter((part) => !catalog.has(part));
  const importBatches = batchesOf(importParts, WASM_BATCH_PARTS);
  const nativeThirdPartyPending = background(
    Promise.all(
      thirdPartyQueries.map(async ({ root, query, hit }) =>
        v.parse(
          MeasuredRows,
          hit !== null ? hit.value : await native(values.native, { ...query, roots: [root] }),
        ),
      ),
    ),
  );
  const importKeys = importBatches.map((batch) =>
    cache === null
      ? null
      : digest(
          JSON.stringify([
            "library",
            importQuery(request, batch),
            dependencies.of(batch),
            catalogDependency,
          ]),
        ),
  );
  const cachedImports = importKeys.map((key) =>
    key === null || cache === null ? null : cache.get(key),
  );
  const importResults: Array<ReadonlyArray<PartRow>> = [];
  const nativeImports = await eachBatch(importBatches, workers, async (batch, index) => {
    const hit = cachedImports[index] ?? null;
    const rows =
      hit !== null
        ? decodedRows(hit.value, "cached import-pieces")
        : decodedRows(
            await native(values.native, { ...importQuery(request, batch), roots }),
            "native import-pieces",
          );
    importResults[index] = rows;
    if (hit === null) remember(importKeys[index] ?? null, () => rows);
    return rows;
  });
  const nativeCatalog = await nativeCatalogPending;
  const nativeThirdParty = await nativeThirdPartyPending;
  const nativeSeconds = (performance.now() - nativeStarted) / 1000;

  const wasmStarted = performance.now();
  const tasks: WasmTask[] = [];
  const addTask = (
    query: TrackGeometryQuery,
    root: string = values.ldraw,
    isolated = false,
  ): number => {
    tasks.push({ query, root, isolated });
    return tasks.length - 1;
  };
  const catalogTask =
    wholeLibrary && cachedCatalog === null ? addTask(catalogQuery, values.ldraw, true) : -1;
  const thirdPartyTasks = thirdPartyQueries.map(({ query, root, hit }) =>
    hit === null ? addTask(query, root, true) : -1,
  );
  const importTasks = importBatches.map((batch, index) =>
    (cachedImports[index] ?? null) === null ? addTask(importQuery(request, batch)) : -1,
  );
  const opTasks = Object.fromEntries(
    PER_PART_OPS.map((op) => {
      const hits = cachedParts.get(op);
      return [
        op,
        batchesOf(
          expected[op].map((row) => row.part).filter((part) => hits?.has(part) !== true),
          WASM_BATCH_PARTS,
        ).map((batch) => addTask(perPartQuery(op, batch, catalogParts))),
      ];
    }),
  ) as Record<PerPartOp, number[]>;
  const answers = await runWasm(values.wasm, tasks, workers);
  const wasmSeconds = (performance.now() - wasmStarted) / 1000;
  const wasmCatalog =
    cachedCatalog !== null ? cachedCatalog.value : wholeLibrary ? answers[catalogTask] : null;
  if (cachedCatalog === null) remember(catalogKey, () => nativeCatalog);

  const mismatches: string[] = [];
  const wholeLibraryCompared = (): string => {
    const catalogIdentical = isDeepStrictEqual(nativeCatalog, wasmCatalog);
    if (!catalogIdentical) mismatches.push(`catalog of ${catalogParts.join(", ")}: differs`);
    let identical = 0;
    let rows = 0;
    let measured = 0;
    for (const [i, { namespace }] of thirdPartyQueries.entries()) {
      const nativeRows = nativeThirdParty[i] ?? [];
      const source = thirdPartyQueries[i];
      const result = compared(
        `${namespace} import-pieces`,
        nativeRows,
        decodedRows(
          source?.hit != null ? source.hit.value : answers[thirdPartyTasks[i] ?? -1],
          "WASM import-pieces",
        ),
      );
      if (source !== undefined && source.hit === null) remember(source.key, () => nativeRows);
      identical += result.identical;
      rows += nativeRows.length;
      measured += nativeRows.filter((row) => row.piece !== undefined).length;
      mismatches.push(...result.mismatches);
    }
    if (measured === 0) mismatches.push("no third-party curve imports as a measured curve");
    return `${identical} of ${rows} third-party curves imported as a user's own part (${measured} measured as curves), and the catalog of ${catalogParts.length} pieces${catalogIdentical ? "" : " differs"}`;
  };
  const counts = PER_PART_OPS.map((op) => {
    const result = compared(op, expected[op], [
      ...opTasks[op].flatMap((index) => decodedRows(answers[index], `WASM ${op}`)),
      ...[...(cachedParts.get(op)?.values() ?? [])].flat(),
    ]);
    mismatches.push(...result.mismatches);
    return `${result.identical} of ${expected[op].length} ${op}`;
  });
  const imports = compared(
    "import-pieces",
    nativeImports,
    importTasks.flatMap((index, batch) =>
      index === -1
        ? (importResults[batch] ?? [])
        : decodedRows(answers[index], "WASM import-pieces"),
    ),
  );
  mismatches.push(...imports.mismatches);
  const whole =
    wholeLibraryLeftTo === null
      ? wholeLibraryCompared()
      : `the third-party curves and the catalog of ${catalogParts.length} pieces left to shard ${shardName(wholeLibraryLeftTo)}`;

  process.stdout.write(
    `track geometry parity${share}: the face rule finds ends on ${faceEndParts.length} of ${parts.length} library parts (${unreadableRows.length} unreadable); identical natively and in the shipped WASM compiler: ${counts.join(", ")}, ${imports.identical} of ${nativeImports.length} import-pieces in ${importBatches.length} batches against the bundle's ${request.wheelsets.length} pool wheelsets, ${whole}; native ${nativeSeconds.toFixed(0)} s on ${workers} processes, WASM ${wasmSeconds.toFixed(0)} s on ${workers} workers\n`,
  );
  for (const mismatch of mismatches.slice(0, MISMATCHES_SHOWN))
    process.stdout.write(`  ${mismatch}\n`);
  if (mismatches.length > MISMATCHES_SHOWN)
    process.stdout.write(`  and ${mismatches.length - MISMATCHES_SHOWN} more\n`);
  if (mismatches.length > 0 || imports.identical === 0) process.exitCode = 1;
  else if (cache !== null) {
    for (const [key, value] of pendingCache) cache.set(key, value());
    await cache.save();
    process.stdout.write(`track geometry parity cache: reused ${cache.reused} verified results\n`);
  }
}

if (isMainThread) {
  await main();
} else {
  await serveWorker(workerData as string);
}
