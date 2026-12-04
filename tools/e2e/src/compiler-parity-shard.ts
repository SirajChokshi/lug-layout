import { BrickCompiler, type CompileLod, type CompileRequest } from "@brr/import";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as v from "valibot";

const SHARD_ROLE = "compiler-parity-shard";
const LIBRARY_KEY = "parity";
const WHOLE_NUMBER = /^[0-9]+$/u;
const UNANSWERED_NAMED = 5;

const ThirdPartyTrack = v.object({
  sources: v.array(v.object({ id: v.string(), namespace: v.string() })),
});

export interface PartCompileJob {
  readonly lod: CompileLod;
  readonly wasm: string;
  readonly ldraw: string;
  readonly thirdParty: string;
  readonly thirdPartyRoot: string;
  readonly request: Omit<CompileRequest, "lod" | "parts">;
}

export interface PartOutcome {
  readonly reference: string;
  readonly status: string;
  readonly sha256: string | null;
  readonly rounds: number;
}

export async function libraryFiles(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(
      relative(root, path).replaceAll("\\", "/").toLowerCase(),
      await readFile(path, "utf8"),
    );
  }
  return files;
}

export async function withThirdPartyFiles(
  files: Map<string, string>,
  config: string,
  root: string,
): Promise<ReadonlyArray<string>> {
  const { sources } = decodedOrThrow(
    decode(ThirdPartyTrack, JSON.parse(await readFile(config, "utf8"))),
    config,
  );
  const vendorFiles: string[] = [];
  for (const { id, namespace } of sources) {
    for (const [file, text] of await libraryFiles(join(root, namespace))) {
      if (files.has(file))
        throw new Error(`${id}: ${file} would shadow the LDraw file of the same name`);
      files.set(file, text);
      vendorFiles.push(file);
    }
  }
  return vendorFiles.toSorted();
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function workerCount(argument: string): number {
  const workers = Number(argument);
  if (!WHOLE_NUMBER.test(argument) || !Number.isSafeInteger(workers) || workers < 1) {
    throw new Error(`--workers takes a whole number of at least 1, not "${argument}"`);
  }
  return workers;
}

export async function compileAcrossWorkers(
  references: ReadonlyArray<string>,
  job: PartCompileJob,
  workers: number,
): Promise<PartOutcome[]> {
  if (!Number.isSafeInteger(workers) || workers < 1) {
    throw new Error(`compiling across ${workers} workers compares nothing; it takes at least 1`);
  }
  const queue = [...references];
  const unanswered = new Set(references);
  const outcomes: PartOutcome[] = [];
  const shard = () =>
    new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { role: SHARD_ROLE, job },
      });
      let asked: string | null = null;
      worker.on("message", (outcome: PartOutcome | null) => {
        if (outcome && asked !== null) {
          unanswered.delete(asked);
          outcomes.push(outcome);
        }
        asked = queue.shift() ?? null;
        worker.postMessage(asked, []);
      });
      worker.on("error", reject);
      worker.on("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`a compile worker exited with ${code}`)),
      );
    });
  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, shard));
  if (unanswered.size > 0) {
    const named = [...unanswered].slice(0, UNANSWERED_NAMED).join(", ");
    throw new Error(
      `${unanswered.size} of ${references.length} queued parts got no outcome (${named}${unanswered.size > UNANSWERED_NAMED ? ", …" : ""})`,
    );
  }
  return outcomes;
}

async function serveCompiles(job: PartCompileJob): Promise<void> {
  const port = parentPort;
  if (!port) throw new Error("a compile worker has no parent port");
  const compiler = new BrickCompiler(new WebAssembly.Module(await readFile(job.wasm)));
  const files = await libraryFiles(job.ldraw);
  const vendorFiles = await withThirdPartyFiles(files, job.thirdParty, job.thirdPartyRoot);
  const absent = new Set<string>();
  const request = {
    ...job.request,
    unofficialAllowlist: [...job.request.unofficialAllowlist, ...vendorFiles],
  };
  port.on("message", (reference: string | null) => {
    if (reference === null) {
      port.close();
      return;
    }
    let rounds = 0;
    for (;;) {
      rounds++;
      const [outcome] = compiler.compile(
        { ...request, lod: job.lod, parts: [reference] },
        { key: LIBRARY_KEY, files, absent },
      ).parts;
      if (!outcome) throw new Error(`no outcome for ${reference}`);
      if (outcome.status === "need") {
        for (const path of outcome.paths) {
          if (files.has(path)) throw new Error(`compiler asked for ${path}, which it was given`);
          absent.add(path);
        }
        continue;
      }
      port.postMessage({
        reference: outcome.reference,
        status: outcome.status,
        sha256: outcome.status === "compiled" ? sha256(outcome.glb) : null,
        rounds,
      } satisfies PartOutcome);
      return;
    }
  });
  port.postMessage(null);
}

if (!isMainThread && (workerData as { role?: unknown } | null)?.role === SHARD_ROLE) {
  await serveCompiles((workerData as { job: PartCompileJob }).job);
}
