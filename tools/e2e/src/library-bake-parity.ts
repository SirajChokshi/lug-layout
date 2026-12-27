import { BrickCompiler, type PartOutcome } from "@brr/import";
import {
  decodePlanGlyph,
  LibraryBakeBucket,
  LibraryBakeIndex,
  libraryBakeBucket,
  SectionVocabularyFile,
  type CompilerConnectorInputs,
  type CompilerColor,
  type LibraryBakeOptions,
  type LibraryBakePart,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow, issueText } from "@brr/schema/decode";
import { readdir, readFile, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as v from "valibot";
import { dealtTo, shardName, sweepShard } from "./sweep-shard.ts";

const INDEX_FILE = "library-bake.json";
const PART_ID_PREFIX = "ldraw:";
const PART_EXTENSION = ".dat";
const LIBRARY_KEY = "library-bake-parity";
const BATCH_PARTS = 64;
const MISMATCHES_SHOWN = 20;

const InferredConnectors = v.object({ cavityProbe: v.string(), axleProbe: v.string() });

type InferenceInputs = Pick<
  CompilerConnectorInputs,
  "sectionVocabulary" | "cavityProbe" | "axleProbe"
>;

type Expected =
  | { readonly id: string; readonly part: LibraryBakePart }
  | { readonly id: string; readonly failed: string };

interface ShardJob {
  readonly records: string;
  readonly wasm: string;
  readonly ldraw: string;
  readonly options: LibraryBakeOptions;
  readonly colors: ReadonlyArray<CompilerColor>;
  readonly inference: InferenceInputs;
  readonly expected: ReadonlyArray<Expected>;
}

interface ShardResult {
  readonly identical: number;
  readonly glyphs: number;
  readonly mismatches: ReadonlyArray<string>;
}

function json(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return (
    a.length === b.length &&
    Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(
      Buffer.from(b.buffer, b.byteOffset, b.byteLength),
    )
  );
}

async function libraryPaths(root: string): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    paths.set(relative(root, path).replaceAll("\\", "/").toLowerCase(), path);
  }
  return paths;
}

function reference(id: string): string {
  return `${id.slice(PART_ID_PREFIX.length)}${PART_EXTENSION}`;
}

async function compareShard(job: ShardJob): Promise<ShardResult> {
  const compiler = new BrickCompiler(new WebAssembly.Module(await readFile(job.wasm)));
  const paths = await libraryPaths(job.ldraw);
  const library = { key: LIBRARY_KEY, files: new Map<string, string>(), absent: new Set<string>() };
  let identical = 0;
  let glyphs = 0;
  const mismatches: string[] = [];
  for (
    let batch: ReadonlyArray<Expected> | null = job.expected;
    batch !== null;
    batch = await nextBatch()
  ) {
    const request = {
      lod: "standard" as const,
      studPrimitives: job.options.studPrimitives,
      unofficialAllowlist: job.options.unofficialAllowlist,
      connectors: {
        primitives: job.options.primitives,
        ...job.inference,
        infer: [],
        shadowPatchManifest: null,
      },
      parts: batch.map(({ id }) => reference(id)),
      model: "",
      inlineChecks: [],
      records: true,
      glyphs: { colors: job.colors },
    };
    const outcomes: Array<PartOutcome | undefined> = [];
    let pending = batch.map((_, i) => i);
    for (;;) {
      const output = compiler.compile(
        pending.length === batch.length
          ? request
          : { ...request, parts: pending.map((i) => request.parts[i] ?? "") },
        library,
      );
      const requested = new Set<string>();
      const next: number[] = [];
      for (const [j, i] of pending.entries()) {
        const outcome = output.parts[j];
        outcomes[i] = outcome;
        if (outcome === undefined || outcome.status === "need") {
          next.push(i);
          if (outcome !== undefined) for (const path of outcome.paths) requested.add(path);
        }
      }
      if (requested.size === 0) break;
      for (const path of requested) {
        const file = paths.get(path);
        if (file === undefined) library.absent.add(path);
        else if (!library.files.has(path)) library.files.set(path, await readFile(file, "utf8"));
      }
      pending = next;
    }
    for (const [i, expected] of batch.entries()) {
      const outcome = outcomes[i];
      if (outcome === undefined) {
        mismatches.push(`${expected.id}: no outcome`);
        continue;
      }
      if ("failed" in expected) {
        if (outcome.status === "failed" && outcome.message === expected.failed) identical++;
        else
          mismatches.push(
            `${expected.id}: native failed (${expected.failed}), WASM ${outcome.status}`,
          );
        continue;
      }
      if (outcome.status !== "compiled" || outcome.record === null) {
        mismatches.push(`${expected.id}: WASM ${outcome.status}`);
        continue;
      }
      const { part } = expected;
      const [record, glb, glyph] = await Promise.all([
        readFile(join(job.records, part.record)),
        readFile(join(job.records, part.glb)),
        part.glyph === undefined ? null : readFile(join(job.records, part.glyph)),
      ]);
      const differing = [
        sameBytes(outcome.record, record) ? null : "record",
        sameBytes(outcome.glb, glb) ? null : "GLB",
        sameGlyph(outcome, glyph, part.glyphIssue),
      ].filter((difference) => difference !== null);
      if (glyph !== null) {
        const decoded = decodePlanGlyph(glyph);
        if (decoded.ok) glyphs++;
        else differing.push(`glyph (${issueText(decoded.issues)})`);
      }
      if (differing.length === 0) identical++;
      else mismatches.push(`${expected.id}: ${differing.join(" and ")} differ`);
    }
  }
  return { identical, glyphs, mismatches };
}

function sameGlyph(
  outcome: { readonly glyph: Uint8Array | null; readonly glyphIssue?: string },
  glyph: Uint8Array | null,
  issue: string | undefined,
): string | null {
  if (glyph === null)
    return outcome.glyph === null && outcome.glyphIssue === issue ? null : "glyph";
  return outcome.glyph !== null && sameBytes(outcome.glyph, glyph) ? null : "glyph";
}

async function expectedParts(records: string): Promise<{
  readonly options: LibraryBakeOptions;
  readonly expected: ReadonlyArray<Expected>;
}> {
  const index = decodedOrThrow(
    decode(LibraryBakeIndex, json(await readFile(join(records, INDEX_FILE)))),
    INDEX_FILE,
  );
  const expected: Expected[] = Object.entries(index.failed).map(([id, failed]) => ({ id, failed }));
  for (const [bucket, file] of index.buckets.entries()) {
    const listed = decodedOrThrow(
      decode(LibraryBakeBucket, json(await readFile(join(records, file)))),
      file,
    );
    if (listed.bucket !== bucket)
      throw new Error(`${file} holds bucket ${listed.bucket}, not ${bucket}`);
    for (const [id, part] of Object.entries(listed.parts)) {
      if (libraryBakeBucket(id) !== bucket) throw new Error(`${id} is filed in bucket ${bucket}`);
      expected.push({ id, part });
    }
  }
  return {
    options: index.options,
    expected: expected.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

async function inferenceInputs(
  vocabularyPath: string,
  inferredPath: string,
): Promise<InferenceInputs> {
  const vocabulary = decodedOrThrow(
    decode(SectionVocabularyFile, json(await readFile(vocabularyPath))),
    vocabularyPath,
  );
  const inferred = decodedOrThrow(
    decode(InferredConnectors, json(await readFile(inferredPath))),
    inferredPath,
  );
  return {
    sectionVocabulary: { sizes: vocabulary.sizes, lengths: vocabulary.lengths },
    cavityProbe: inferred.cavityProbe,
    ...(inferred.axleProbe !== undefined ? { axleProbe: inferred.axleProbe } : {}),
  };
}

function nextBatch(): Promise<ReadonlyArray<Expected> | null> {
  return new Promise((resolve) => {
    const port = parentPort;
    if (port === null) {
      resolve(null);
      return;
    }
    port.once("message", (batch: ReadonlyArray<Expected> | null) => resolve(batch));
    port.postMessage({ next: true }, []);
  });
}

function runWorker(
  job: ShardJob,
  take: () => ReadonlyArray<Expected> | null,
): Promise<ShardResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: job,
      execArgv: process.execArgv,
    });
    worker.on("message", (message: ShardResult | { readonly next: true }) => {
      if ("next" in message) worker.postMessage(take(), []);
      else resolve(message);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) reject(new Error(`parity worker exited with ${code}`));
    });
  });
}

async function partWeights(
  records: string,
  parts: ReadonlyArray<Expected>,
): Promise<ReadonlyMap<string, number>> {
  const weights = new Map<string, number>();
  const size = async (file: string): Promise<number> => {
    try {
      return (await stat(join(records, file))).size;
    } catch {
      return 0;
    }
  };
  for (let start = 0; start < parts.length; start += 256) {
    await Promise.all(
      parts.slice(start, start + 256).map(async (entry) => {
        if ("failed" in entry) {
          weights.set(entry.id, 1);
          return;
        }
        const [record, glb] = await Promise.all([size(entry.part.record), size(entry.part.glb)]);
        weights.set(entry.id, record + glb + 20_000);
      }),
    );
  }
  return weights;
}

function heaviestFirst(
  parts: ReadonlyArray<Expected>,
  weights: ReadonlyMap<string, number>,
): ReadonlyArray<Expected> {
  return parts.toSorted((a, b) => (weights.get(b.id) ?? 0) - (weights.get(a.id) ?? 0));
}

function balanced(
  parts: ReadonlyArray<Expected>,
  count: number,
  weights: ReadonlyMap<string, number>,
): Expected[][] {
  const shares = Array.from({ length: count }, (): { weight: number; parts: Expected[] } => ({
    weight: 0,
    parts: [],
  }));
  for (const part of heaviestFirst(parts, weights)) {
    let lightest = shares[0];
    for (const share of shares) {
      if (lightest !== undefined && share.weight < lightest.weight) lightest = share;
    }
    if (lightest !== undefined) {
      lightest.parts.push(part);
      lightest.weight += weights.get(part.id) ?? 0;
    }
  }
  return shares.map(({ parts: share }) =>
    share.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      records: { type: "string", default: "../../.cache/library-bake" },
      vocabulary: { type: "string", default: "../asset-pipeline/section-vocabulary.json" },
      inferred: { type: "string", default: "../asset-pipeline/inferred-connectors.json" },
      wasm: {
        type: "string",
        default: "../../packages/engine-wasm/dist/brick-compile.wasm",
      },
      ldraw: { type: "string", default: "../../.cache/ldraw-library" },
      workers: { type: "string", default: String(availableParallelism()) },
      shard: { type: "string" },
    },
  });
  const workers = Number(values.workers);
  const runShard = sweepShard(values.shard);
  const started = performance.now();
  const { options, expected: pinned } = await expectedParts(values.records);
  const dealt = dealtTo(runShard, pinned, (part) => part.id, "pinned parts");
  const weights = await partWeights(values.records, runShard === null ? dealt : pinned);
  const expected =
    runShard === null
      ? dealt
      : (balanced(pinned, runShard.count, weights)[runShard.index - 1] ?? []);
  const share =
    runShard === null
      ? ""
      : ` shard ${shardName(runShard)} (${expected.length} of ${pinned.length} pinned parts)`;
  const { colors } = options;
  if (colors === undefined) throw new Error(`${INDEX_FILE} records no colours`);
  const inference = await inferenceInputs(values.vocabulary, values.inferred);
  const batches = Array.from(
    { length: Math.ceil(expected.length / BATCH_PARTS) },
    (): Expected[] => [],
  );
  for (const [i, part] of heaviestFirst(expected, weights).entries()) {
    batches[i % batches.length]?.push(part);
  }
  let next = 0;
  const take = (): ReadonlyArray<Expected> | null => batches[next++] ?? null;
  const initial = Array.from({ length: Math.min(workers, batches.length) }, () => take() ?? []);
  const results = await Promise.all(
    initial.map((shard) =>
      runWorker(
        {
          records: values.records,
          wasm: values.wasm,
          ldraw: values.ldraw,
          options,
          colors,
          inference,
          expected: shard,
        },
        take,
      ),
    ),
  );
  const identical = results.reduce((sum, result) => sum + result.identical, 0);
  const glyphs = results.reduce((sum, result) => sum + result.glyphs, 0);
  const mismatches = results.flatMap((result) => result.mismatches).toSorted();
  const seconds = ((performance.now() - started) / 1000).toFixed(0);
  process.stdout.write(
    `library bake parity${share}: ${identical} of ${expected.length} parts identical between the native pipeline and the shipped WASM compiler (records, standard GLBs, plan glyphs and failures), ${glyphs} glyphs decoded by @brr/schema, in ${seconds} s on ${workers} workers\n`,
  );
  for (const mismatch of mismatches.slice(0, MISMATCHES_SHOWN))
    process.stdout.write(`  ${mismatch}\n`);
  if (mismatches.length > MISMATCHES_SHOWN) {
    process.stdout.write(`  and ${mismatches.length - MISMATCHES_SHOWN} more\n`);
  }
  if (identical !== expected.length) process.exitCode = 1;
}

if (isMainThread) {
  await main();
} else {
  parentPort?.postMessage(await compareShard(workerData as ShardJob), []);
}
