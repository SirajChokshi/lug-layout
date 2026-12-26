import { BrickCompiler } from "@brr/import";
import { TrackInterlock, type TrackGeometryQuery } from "@brr/schema/bundle";
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as v from "valibot";
import { bakedRolling } from "./library-bake-rolling.ts";
import {
  comparesWholeLibrary,
  dealtTo,
  shardName,
  sweepShard,
  wholeLibraryShard,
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

interface ShardJob {
  readonly wasm: string;
  readonly ldraw: string;
  readonly catalogParts: ReadonlyArray<string>;
  readonly ops: ReadonlyArray<{ readonly op: PerPartOp; readonly parts: ReadonlyArray<string> }>;
  readonly imports: {
    readonly request: ImportRequest;
    readonly batches: ReadonlyArray<ReadonlyArray<string>>;
  };
}

interface ShardResult {
  readonly rows: Readonly<Record<PerPartOp, ReadonlyArray<PartRow>>>;
  readonly imports: ReadonlyArray<PartRow>;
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
  run: (batch: ReadonlyArray<string>) => Promise<ReadonlyArray<T>>,
): Promise<ReadonlyArray<T>> {
  const results = Array.from({ length: batches.length }, (): ReadonlyArray<T> => []);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < batches.length; i = next++) {
      const batch = batches[i];
      if (batch !== undefined) results[i] = await run(batch);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results.flat();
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
      for (const path of reply.paths) {
        const file = this.paths.get(path);
        if (file === undefined) this.library.absent.add(path);
        else this.library.files.set(path, await readFile(file, "utf8"));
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

async function answerShard(job: ShardJob): Promise<ShardResult> {
  const compiler = new BrickCompiler(new WebAssembly.Module(await readFile(job.wasm)));
  const geometry = new WasmTrackGeometry(compiler, await libraryPaths(job.ldraw));
  const rows: Record<PerPartOp, PartRow[]> = {
    ends: [],
    "gate-candidates": [],
    "rail-profiles": [],
    "library-survey": [],
  };
  for (const { op, parts } of job.ops) {
    for (let start = 0; start < parts.length; start += WASM_BATCH_PARTS) {
      const query = perPartQuery(
        op,
        parts.slice(start, start + WASM_BATCH_PARTS),
        job.catalogParts,
      );
      rows[op].push(...decodedRows(await geometry.answer(query), `WASM ${op}`));
    }
  }
  const imports: PartRow[] = [];
  for (const batch of job.imports.batches) {
    const query = importQuery(job.imports.request, batch);
    imports.push(...decodedRows(await geometry.answer(query), "WASM import-pieces"));
  }
  return { rows, imports };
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

interface MeasuredImports {
  readonly identical: number;
  readonly rows: number;
  readonly measured: number;
  readonly mismatches: ReadonlyArray<string>;
}

async function measuredImports(
  values: {
    readonly wasm: string;
    readonly native: string;
    readonly thirdParty: string;
    readonly vendors: string;
  },
  request: ImportRequest,
): Promise<MeasuredImports> {
  const { sources } = v.parse(
    ThirdPartyTrack,
    JSON.parse(await readFile(values.thirdParty, "utf8")),
  );
  const module = new WebAssembly.Module(await readFile(values.wasm));
  const mismatches: string[] = [];
  let identical = 0;
  let rows = 0;
  let measured = 0;
  for (const { namespace, track } of sources) {
    const root = join(values.vendors, namespace);
    const query = importQuery(request, track);
    const nativeRows = v.parse(
      MeasuredRows,
      await native(values.native, { ...query, roots: [root] }),
    );
    const wasmRows = await new WasmTrackGeometry(
      new BrickCompiler(module),
      await libraryPaths(root),
    ).answer(query);
    const result = compared(
      `${namespace} import-pieces`,
      nativeRows,
      decodedRows(wasmRows, "WASM import-pieces"),
    );
    identical += result.identical;
    rows += nativeRows.length;
    measured += nativeRows.filter((row) => row.piece !== undefined).length;
    mismatches.push(...result.mismatches);
  }
  return { identical, rows, measured, mismatches };
}

function runWorker(job: ShardJob): Promise<ShardResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: job,
      execArgv: process.execArgv,
    });
    worker.once("message", (result: ShardResult) => resolve(result));
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) reject(new Error(`parity worker exited with ${code}`));
    });
  });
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
  const parts = dealtTo(runShard, library, (part) => part, "library parts");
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
  const endsRows = await inBatches(parts, NATIVE_BATCH_PARTS, workers, async (batch) =>
    v.parse(EndsRows, await native(values.native, { op: "ends", roots, parts: batch })),
  );
  const faceEndRows = endsRows.filter((row) => "ends" in row && row.ends.length > 0);
  const unreadableRows = endsRows.filter((row) => "error" in row);
  const faceEndParts = faceEndRows.map((row) => row.part);
  if (faceEndParts.length === 0) throw new Error("the face rule found no ends in the library");
  const surveyRows = await inBatches(parts, NATIVE_BATCH_PARTS, workers, async (batch) =>
    v.parse(
      SurveyRows,
      await native(values.native, { op: "library-survey", roots, parts: batch, catalogParts }),
    ),
  );
  const expected: Record<PerPartOp, ReadonlyArray<PartRow>> = {
    ends: [...faceEndRows, ...unreadableRows],
    "gate-candidates": await inBatches(faceEndParts, WASM_BATCH_PARTS, workers, async (batch) =>
      decodedRows(
        await native(values.native, { op: "gate-candidates", roots, parts: batch }),
        "native gate-candidates",
      ),
    ),
    "rail-profiles": await inBatches(faceEndParts, WASM_BATCH_PARTS, workers, async (batch) =>
      decodedRows(
        await native(values.native, { op: "rail-profiles", roots, parts: batch }),
        "native rail-profiles",
      ),
    ),
    "library-survey": surveyRows,
  };
  const nativeCatalog = wholeLibrary
    ? await native(values.native, { ...catalogQuery, roots, curves: [] })
    : null;
  const request = await importRequest(
    values,
    catalogParts,
    catalogReport.interlock,
    catalogReport.contactColors,
  );
  const catalog = new Set(catalogParts);
  const importParts = surveyRows.map((row) => row.part).filter((part) => !catalog.has(part));
  const importBatches = batchesOf(importParts, WASM_BATCH_PARTS);
  const nativeImports = await eachBatch(importBatches, workers, async (batch) =>
    decodedRows(
      await native(values.native, { ...importQuery(request, batch), roots }),
      "native import-pieces",
    ),
  );
  const nativeSeconds = (performance.now() - nativeStarted) / 1000;

  const wasmStarted = performance.now();
  const shards = Array.from({ length: workers }, () =>
    PER_PART_OPS.map((op) => ({ op, parts: [] as string[] })),
  );
  for (const [o, op] of PER_PART_OPS.entries()) {
    for (const [i, row] of expected[op].entries()) shards[i % workers]?.[o]?.parts.push(row.part);
  }
  const shardBatches = Array.from({ length: workers }, (): Array<ReadonlyArray<string>> => []);
  for (const [i, batch] of importBatches.entries()) shardBatches[i % workers]?.push(batch);
  const results = await Promise.all(
    shards.map((ops, shard) =>
      runWorker({
        wasm: values.wasm,
        ldraw: values.ldraw,
        catalogParts,
        ops,
        imports: { request, batches: shardBatches[shard] ?? [] },
      }),
    ),
  );
  const wasmSeconds = (performance.now() - wasmStarted) / 1000;

  const wasmCatalog = wholeLibrary
    ? await new WasmTrackGeometry(
        new BrickCompiler(new WebAssembly.Module(await readFile(values.wasm))),
        paths,
      ).answer(catalogQuery)
    : null;

  const mismatches: string[] = [];
  const wholeLibraryCompared = async (): Promise<string> => {
    const catalogIdentical = isDeepStrictEqual(nativeCatalog, wasmCatalog);
    if (!catalogIdentical) mismatches.push(`catalog of ${catalogParts.join(", ")}: differs`);
    const measured = await measuredImports(values, request);
    mismatches.push(...measured.mismatches);
    if (measured.measured === 0)
      mismatches.push("no third-party curve imports as a measured curve");
    return `${measured.identical} of ${measured.rows} third-party curves imported as a user's own part (${measured.measured} measured as curves), and the catalog of ${catalogParts.length} pieces${catalogIdentical ? "" : " differs"}`;
  };
  const counts = PER_PART_OPS.map((op) => {
    const result = compared(
      op,
      expected[op],
      results.flatMap((shard) => shard.rows[op]),
    );
    mismatches.push(...result.mismatches);
    return `${result.identical} of ${expected[op].length} ${op}`;
  });
  const imports = compared(
    "import-pieces",
    nativeImports,
    results.flatMap((shard) => shard.imports),
  );
  mismatches.push(...imports.mismatches);
  const whole =
    wholeLibraryLeftTo === null
      ? await wholeLibraryCompared()
      : `the third-party curves and the catalog of ${catalogParts.length} pieces left to shard ${shardName(wholeLibraryLeftTo)}`;

  process.stdout.write(
    `track geometry parity${share}: the face rule finds ends on ${faceEndParts.length} of ${parts.length} library parts (${unreadableRows.length} unreadable); identical natively and in the shipped WASM compiler: ${counts.join(", ")}, ${imports.identical} of ${nativeImports.length} import-pieces in ${importBatches.length} batches against the bundle's ${request.wheelsets.length} pool wheelsets, ${whole}; native ${nativeSeconds.toFixed(0)} s on ${workers} processes, WASM ${wasmSeconds.toFixed(0)} s on ${workers} workers\n`,
  );
  for (const mismatch of mismatches.slice(0, MISMATCHES_SHOWN))
    process.stdout.write(`  ${mismatch}\n`);
  if (mismatches.length > MISMATCHES_SHOWN)
    process.stdout.write(`  and ${mismatches.length - MISMATCHES_SHOWN} more\n`);
  if (mismatches.length > 0 || imports.identical === 0) process.exitCode = 1;
}

if (isMainThread) {
  await main();
} else {
  parentPort?.postMessage(await answerShard(workerData as ShardJob), []);
}
