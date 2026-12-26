import {
  BrickCompiler,
  importStudioFile,
  LdrawMirror,
  ModelImportEngine,
  type FetchFunction,
  type IBakeHelper,
  type ImportResult,
} from "@brr/import";
import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import type { StudioRejection } from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Bundle } from "./bundle.ts";
import type { InputFormat } from "./corpus.ts";

const HTTP_NOT_FOUND = 404;
const NO_BAKE_HELPERS: ReadonlyArray<IBakeHelper> = [];
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_FIRST_SERVER_ERROR = 500;
const FETCH_ATTEMPTS = 10;
const FIRST_RETRY_DELAY_MS = 1000;
const LONGEST_RETRY_DELAY_MS = 30_000;
const NOT_FOUND_MARKER = ".absent";
const LDRAW_PATH = /\/ldraw\/(?<path>.+)$/u;
const PINNED_LDRAW: ReadonlyArray<URL> = [
  new URL("../../../../.cache/ldraw/", import.meta.url),
  new URL("../../../../.cache/ldraw-audit/", import.meta.url),
];

export interface HeldOutInput {
  readonly name: string;
  readonly format: InputFormat;
  readonly bytes: Uint8Array;
}

export type ImportOutcome =
  | { readonly kind: "imported"; readonly result: ImportResult; readonly compilerStartMs: number }
  | {
      readonly kind: "rejected";
      readonly rejection: StudioRejection;
      readonly surfacedMessage: string;
    }
  | { readonly kind: "threw"; readonly message: string };

function keyOf(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

async function pinnedFile(url: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const path = LDRAW_PATH.exec(decodeURIComponent(new URL(url).pathname))?.groups?.["path"];
  if (path === undefined) return null;
  for (const root of PINNED_LDRAW) {
    const bytes = await readFile(new URL(path, root)).catch(() => null);
    if (bytes !== null) return bytes;
  }
  return null;
}

async function fetchUnlessRefused(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url);
    const refused =
      response.status === HTTP_TOO_MANY_REQUESTS || response.status >= HTTP_FIRST_SERVER_ERROR;
    if (!refused || attempt + 1 === FETCH_ATTEMPTS) return response;
    await sleep(Math.min(FIRST_RETRY_DELAY_MS * 2 ** attempt, LONGEST_RETRY_DELAY_MS));
  }
}

export function cachingFetch(directory: string): FetchFunction {
  return async (url) => {
    const pinned = await pinnedFile(url);
    if (pinned) return new Response(pinned);
    const path = join(directory, keyOf(url));
    const hit = await readFile(path).catch(() => null);
    if (hit) return new Response(hit);
    if (await readFile(path + NOT_FOUND_MARKER).catch(() => null)) {
      return new Response(null, { status: HTTP_NOT_FOUND });
    }
    const response = await fetchUnlessRefused(url);
    await mkdir(directory, { recursive: true });
    if (response.status === HTTP_NOT_FOUND) {
      await writeFile(path + NOT_FOUND_MARKER, url);
      return new Response(null, { status: HTTP_NOT_FOUND });
    }
    if (!response.ok) return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    await writeFile(path, bytes);
    return new Response(bytes);
  };
}

function now(): number {
  return performance.now();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function studioArchive(
  compiler: BrickCompiler,
  bytes: Uint8Array,
): ReturnType<BrickCompiler["readStudio"]> | null {
  try {
    return compiler.readStudio(bytes);
  } catch {
    return null;
  }
}

export async function importThroughWorkerPath(
  bundle: Bundle,
  fetchUrl: FetchFunction,
  input: HeldOutInput,
): Promise<ImportOutcome> {
  const compilerStarting = now();
  const compiler = new BrickCompiler(bundle.compiler);
  const compilerStartMs = now() - compilerStarting;
  const mirror = new LdrawMirror(bundle.source, fetchUrl);
  const engine = new ModelImportEngine(
    compiler,
    mirror,
    bundle.connectors,
    bundle.records,
    now,
    NO_BAKE_HELPERS,
    null,
  );
  const job = { ...bundle.job, fileName: input.name };
  try {
    switch (input.format) {
      case "ldraw":
        return {
          kind: "imported",
          compilerStartMs,
          result: await engine.importText({
            ...job,
            text: ldrawFileText(input.bytes),
          }),
        };
      case "studio":
        return {
          kind: "imported",
          compilerStartMs,
          result: await importStudioFile(engine, compiler, mirror, {
            kind: "studio",
            job,
            bytes: input.bytes,
            bricklinkParts: bundle.bricklinkParts,
          }),
        };
      default: {
        const unhandled: never = input.format;
        throw new Error(`unhandled input format ${String(unhandled)}`);
      }
    }
  } catch (error) {
    const message = messageOf(error);
    if (input.format !== "studio") return { kind: "threw", message };
    const archive = studioArchive(compiler, input.bytes);
    if (archive?.status !== "rejected") return { kind: "threw", message };
    return { kind: "rejected", rejection: archive, surfacedMessage: message };
  }
}
