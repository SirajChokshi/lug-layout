import { BrickCompiler } from "@brr/import";
import type { TrackGeometryQuery } from "@brr/schema/bundle";
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as v from "valibot";

const LIBRARY_KEY = "track-geometry-parity";
const PART_FOLDER = "parts/";
const SEARCH_FOLDERS = [PART_FOLDER, "p/"];
const PART_EXTENSION = ".dat";
const BUNDLE_PART_PREFIX = "ldraw:";
const NATIVE_BATCH_PARTS = 100;
const WASM_BATCH_PARTS = 16;
const MISMATCHES_SHOWN = 20;
const PER_PART_OPS = ["ends", "gate-candidates", "rail-profiles"] as const;

type PerPartOp = (typeof PER_PART_OPS)[number];

const PartRows = v.array(v.looseObject({ part: v.string() }));
const EndsRows = v.array(
  v.union([
    v.looseObject({ part: v.string(), ends: v.array(v.unknown()) }),
    v.object({ part: v.string(), error: v.string() }),
  ]),
);
const CatalogReport = v.object({
  pieces: v.array(v.looseObject({ part: v.string() })),
});

type PartRow = v.InferOutput<typeof PartRows>[number];

interface ShardJob {
  readonly wasm: string;
  readonly ldraw: string;
  readonly ops: ReadonlyArray<{ readonly op: PerPartOp; readonly parts: ReadonlyArray<string> }>;
}

interface ShardResult {
  readonly rows: Readonly<Record<PerPartOp, ReadonlyArray<PartRow>>>;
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

async function inBatches<T>(
  parts: ReadonlyArray<string>,
  size: number,
  concurrency: number,
  run: (batch: ReadonlyArray<string>) => Promise<ReadonlyArray<T>>,
): Promise<ReadonlyArray<T>> {
  const batches: string[][] = [];
  for (let start = 0; start < parts.length; start += size)
    batches.push(parts.slice(start, start + size));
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

async function answerShard(job: ShardJob): Promise<ShardResult> {
  const compiler = new BrickCompiler(new WebAssembly.Module(await readFile(job.wasm)));
  const geometry = new WasmTrackGeometry(compiler, await libraryPaths(job.ldraw));
  const rows: Record<PerPartOp, PartRow[]> = {
    ends: [],
    "gate-candidates": [],
    "rail-profiles": [],
  };
  for (const { op, parts } of job.ops) {
    for (let start = 0; start < parts.length; start += WASM_BATCH_PARTS) {
      const query = { op, parts: parts.slice(start, start + WASM_BATCH_PARTS) };
      rows[op].push(...decodedRows(await geometry.answer(query), `WASM ${op}`));
    }
  }
  return { rows };
}

function decodedRows(value: unknown, what: string): ReadonlyArray<PartRow> {
  const decoded = v.safeParse(PartRows, value);
  if (!decoded.success) throw new Error(`${what} doesn't answer with a row per part`);
  return decoded.output;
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
        default: "../../target/wasm32-wasip1/release/brick_compile_wasm.wasm",
      },
      native: { type: "string", default: "../../target/release/track-geometry" },
      ldraw: { type: "string", default: "../../.cache/ldraw-library" },
      catalog: { type: "string", default: "../../docs/verified-facts/track-catalog.json" },
      workers: { type: "string", default: String(availableParallelism()) },
    },
  });
  const workers = Number(values.workers);
  const roots = [values.ldraw];
  const paths = await libraryPaths(values.ldraw);
  const parts = libraryParts(paths);

  const nativeStarted = performance.now();
  const endsRows = await inBatches(parts, NATIVE_BATCH_PARTS, workers, async (batch) =>
    v.parse(EndsRows, await native(values.native, { op: "ends", roots, parts: batch })),
  );
  const faceEndRows = endsRows.filter((row) => "ends" in row && row.ends.length > 0);
  const unreadableRows = endsRows.filter((row) => "error" in row);
  const faceEndParts = faceEndRows.map((row) => row.part);
  if (faceEndParts.length === 0) throw new Error("the face rule found no ends in the library");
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
  };
  const nativeSeconds = (performance.now() - nativeStarted) / 1000;

  const wasmStarted = performance.now();
  const shards = Array.from({ length: workers }, () =>
    PER_PART_OPS.map((op) => ({ op, parts: [] as string[] })),
  );
  for (const [o, op] of PER_PART_OPS.entries()) {
    for (const [i, row] of expected[op].entries()) shards[i % workers]?.[o]?.parts.push(row.part);
  }
  const results = await Promise.all(
    shards.map((ops) => runWorker({ wasm: values.wasm, ldraw: values.ldraw, ops })),
  );
  const wasmSeconds = (performance.now() - wasmStarted) / 1000;

  const catalogParts = v
    .parse(CatalogReport, JSON.parse(await readFile(values.catalog, "utf8")))
    .pieces.map((piece) => piece.part)
    .filter((part) => part.startsWith(BUNDLE_PART_PREFIX))
    .map((part) => part.slice(BUNDLE_PART_PREFIX.length));
  const catalogQuery = { op: "catalog", parts: catalogParts } as const;
  const nativeCatalog = await native(values.native, { ...catalogQuery, roots, curves: [] });
  const wasmCatalog = await new WasmTrackGeometry(
    new BrickCompiler(new WebAssembly.Module(await readFile(values.wasm))),
    paths,
  ).answer(catalogQuery);

  const mismatches: string[] = [];
  const counts = PER_PART_OPS.map((op) => {
    const result = compared(
      op,
      expected[op],
      results.flatMap((shard) => shard.rows[op]),
    );
    mismatches.push(...result.mismatches);
    return `${result.identical} of ${expected[op].length} ${op}`;
  });
  const catalogIdentical = isDeepStrictEqual(nativeCatalog, wasmCatalog);
  if (!catalogIdentical) mismatches.push(`catalog of ${catalogParts.join(", ")}: differs`);

  process.stdout.write(
    `track geometry parity: the face rule finds ends on ${faceEndParts.length} of ${parts.length} library parts (${unreadableRows.length} unreadable); identical natively and in the shipped WASM compiler: ${counts.join(", ")}, and the catalog of ${catalogParts.length} pieces${catalogIdentical ? "" : " differs"}; native ${nativeSeconds.toFixed(0)} s on ${workers} processes, WASM ${wasmSeconds.toFixed(0)} s on ${workers} workers\n`,
  );
  for (const mismatch of mismatches.slice(0, MISMATCHES_SHOWN))
    process.stdout.write(`  ${mismatch}\n`);
  if (mismatches.length > MISMATCHES_SHOWN)
    process.stdout.write(`  and ${mismatches.length - MISMATCHES_SHOWN} more\n`);
  if (mismatches.length > 0) process.exitCode = 1;
}

if (isMainThread) {
  await main();
} else {
  parentPort?.postMessage(await answerShard(workerData as ShardJob), []);
}
