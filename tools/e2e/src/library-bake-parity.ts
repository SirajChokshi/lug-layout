import { BrickCompiler } from "@brr/import";
import {
  decodePlanGlyph,
  libraryBakeBucket,
  SectionVocabularyFile,
  type CompilerConnectorInputs,
  type CompilerColor,
  type LibraryBakeOptions,
  type LibraryBakePart,
} from "@brr/schema/bundle";
import { issueText } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import * as v from "valibot";
import { libraryPaths, printMismatches, runWorker, sameBytes } from "./parity-harness.ts";
import { decodedFile } from "./decoded-file.ts";
import {
  LIBRARY_BAKE_INDEX_FILE,
  libraryBakeBucket as libraryBakeBucketFile,
  libraryBakeIndex,
} from "./library-bake-rolling.ts";
import { dealtTo, shardName, sweepShard } from "./sweep-shard.ts";

const PART_ID_PREFIX = "ldraw:";
const PART_EXTENSION = ".dat";
const LIBRARY_KEY = "library-bake-parity";
const BATCH_PARTS = 64;

const InferredConnectors = v.object({ cavityProbe: v.string() });

type InferenceInputs = Pick<CompilerConnectorInputs, "sectionVocabulary" | "cavityProbe">;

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
  for (let start = 0; start < job.expected.length; start += BATCH_PARTS) {
    const batch = job.expected.slice(start, start + BATCH_PARTS);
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
    let output = compiler.compile(request, library);
    for (;;) {
      const requested = output.parts.flatMap((outcome) =>
        outcome.status === "need" ? outcome.paths : [],
      );
      if (requested.length === 0) break;
      for (const path of requested) {
        const file = paths.get(path);
        if (file === undefined) library.absent.add(path);
        else library.files.set(path, await readFile(file, "utf8"));
      }
      output = compiler.compile(request, library);
    }
    for (const [i, expected] of batch.entries()) {
      const outcome = output.parts[i];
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
  const index = await libraryBakeIndex(records);
  const expected: Expected[] = Object.entries(index.failed).map(([id, failed]) => ({ id, failed }));
  for (const [bucket, file] of index.buckets.entries()) {
    const listed = await libraryBakeBucketFile(records, file);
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
  const vocabulary = await decodedFile(SectionVocabularyFile, vocabularyPath);
  const inferred = await decodedFile(InferredConnectors, inferredPath);
  return {
    sectionVocabulary: { sizes: vocabulary.sizes, lengths: vocabulary.lengths },
    cavityProbe: inferred.cavityProbe,
  };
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
  const expected = dealtTo(runShard, pinned, (part) => part.id, "pinned parts");
  const share =
    runShard === null
      ? ""
      : ` shard ${shardName(runShard)} (${expected.length} of ${pinned.length} pinned parts)`;
  const { colors } = options;
  if (colors === undefined) throw new Error(`${LIBRARY_BAKE_INDEX_FILE} records no colours`);
  const inference = await inferenceInputs(values.vocabulary, values.inferred);
  const shards = Array.from({ length: workers }, (): Expected[] => []);
  for (const [i, part] of expected.entries()) shards[i % workers]?.push(part);
  const results = await Promise.all(
    shards.map((shard) =>
      runWorker<ShardResult>(import.meta.url, {
        records: values.records,
        wasm: values.wasm,
        ldraw: values.ldraw,
        options,
        colors,
        inference,
        expected: shard,
      }),
    ),
  );
  const identical = results.reduce((sum, result) => sum + result.identical, 0);
  const glyphs = results.reduce((sum, result) => sum + result.glyphs, 0);
  const mismatches = results.flatMap((result) => result.mismatches).toSorted();
  const seconds = ((performance.now() - started) / 1000).toFixed(0);
  process.stdout.write(
    `library bake parity${share}: ${identical} of ${expected.length} parts identical between the native pipeline and the shipped WASM compiler (records, standard GLBs, plan glyphs and failures), ${glyphs} glyphs decoded by @brr/schema, in ${seconds} s on ${workers} workers\n`,
  );
  printMismatches(mismatches);
  if (identical !== expected.length) process.exitCode = 1;
}

if (isMainThread) {
  await main();
} else {
  parentPort?.postMessage(await compareShard(workerData as ShardJob), []);
}
