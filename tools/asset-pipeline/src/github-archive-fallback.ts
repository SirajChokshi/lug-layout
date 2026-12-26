import { createHash } from "node:crypto";
import { createReadStream, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CatalogLocation } from "@brr/schema/bundle";
import { readTarGz } from "./catalog/tar.ts";
import type { InputLock } from "./fetch-ldraw.ts";
import { fetchWithRetry, RetryLimitError, type RetryingFetch } from "./fetch-retry.ts";
import { libraryPathIn } from "./library-files.ts";
import { writeFileAtomically } from "./write-file-atomically.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const unavailable = new WeakMap<RetryingFetch, Set<string>>();

interface CatalogArchive {
  readonly path: string;
  readonly sha256: string;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fileHash(path: string): Promise<string | undefined> {
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

async function catalogArchive(source: CatalogLocation): Promise<CatalogArchive | undefined> {
  const lock = JSON.parse(
    await readFile(join(repoRoot, "tools", "asset-pipeline", "ldraw.lock.json"), "utf8"),
  ) as InputLock;
  for (const [name, entry] of Object.entries(lock.catalog ?? {})) {
    const [file, ...others] = Object.keys(entry.files);
    if (
      file !== undefined &&
      others.length === 0 &&
      entry.source.kind === "github-archive" &&
      entry.source.repo === source.repo &&
      entry.source.commit === source.commit
    ) {
      const expected = entry.files[file];
      if (expected !== undefined)
        return { path: join(repoRoot, ".cache", "catalog", name, file), sha256: expected };
    }
  }
  return undefined;
}

interface ExtractedFiles {
  readonly files: ReadonlyMap<string, string>;
}

async function extractFiles(
  archive: string,
  source: CatalogLocation,
  paths: ReadonlyArray<string>,
  temporary: string,
): Promise<ExtractedFiles> {
  const wanted = new Map(paths.map((path, index) => [path, join(temporary, String(index))]));
  const found = new Map<string, string>();
  await readTarGz(
    archive,
    (entry) => {
      const path = libraryPathIn(entry, source.root);
      return path !== undefined && wanted.has(path);
    },
    (entry, bytes) => {
      const path = libraryPathIn(entry, source.root);
      const target = path === undefined ? undefined : wanted.get(path);
      if (path !== undefined && target !== undefined) {
        writeFileSync(target, bytes);
        found.set(path, target);
      }
    },
  );
  return { files: found };
}

async function archiveFiles(
  source: CatalogLocation,
  paths: ReadonlyArray<string>,
  network: RetryingFetch,
  temporary: string,
): Promise<ExtractedFiles> {
  const catalog = await catalogArchive(source);
  if (catalog !== undefined && (await fileHash(catalog.path)) === catalog.sha256) {
    network.log(`Reading ${source.repo}@${source.commit} from cached archive ${catalog.path}`);
    return extractFiles(catalog.path, source, paths, temporary);
  }
  const url = `https://codeload.github.com/${source.repo}/tar.gz/${source.commit}`;
  network.log(`Reading ${source.repo}@${source.commit} from ${url}`);
  const { status, bytes } = await fetchWithRetry(url, network);
  if (bytes === null) throw new Error(`GET ${url} failed with ${status}`);
  if (catalog !== undefined && sha256(bytes) !== catalog.sha256)
    throw new Error(`hash mismatch ${url}`);
  const archive = join(temporary, "source.tar.gz");
  await writeFile(archive, bytes);
  const files = await extractFiles(archive, source, paths, temporary);
  if (catalog !== undefined) await writeFileAtomically(catalog.path, bytes);
  await rm(archive);
  return files;
}

function pinnedLineEndings(bytes: Buffer, expected: string): Buffer {
  if (sha256(bytes) === expected) return bytes;
  const lf = bytes.toString("latin1").replaceAll("\r\n", "\n");
  for (const text of [lf, lf.replaceAll("\n", "\r\n")]) {
    const candidate = Buffer.from(text, "latin1");
    if (sha256(candidate) === expected) return candidate;
  }
  return bytes;
}

export interface PinnedDownloader {
  read(path: string, expected: string): Promise<Uint8Array | undefined>;
  close(): Promise<void>;
}

export function pinnedDownloader(
  source: CatalogLocation,
  paths: () => ReadonlyArray<string>,
  network: RetryingFetch,
  primary: (path: string) => Promise<Uint8Array | undefined>,
): PinnedDownloader {
  let fallback: Promise<ExtractedFiles> | undefined;
  let temporary: Promise<string> | undefined;
  const key = JSON.stringify([source.repo, source.commit]);
  const readFallback = async (path: string, expected: string): Promise<Uint8Array | undefined> => {
    fallback ??= (async () => {
      temporary = mkdtemp(join(tmpdir(), "ldraw-archive-"));
      return archiveFiles(source, paths(), network, await temporary);
    })();
    const file = (await fallback).files.get(path);
    return file === undefined ? undefined : pinnedLineEndings(await readFile(file), expected);
  };
  return {
    async read(path, expected) {
      if (source.kind !== "github-mirror") return primary(path);
      if (fallback !== undefined || unavailable.get(network)?.has(key))
        return readFallback(path, expected);
      try {
        return await primary(path);
      } catch (error) {
        if (!(error instanceof RetryLimitError)) throw error;
        let sources = unavailable.get(network);
        if (sources === undefined) {
          sources = new Set();
          unavailable.set(network, sources);
        }
        if (!sources.has(key)) network.log(`${error.message}; falling back to the pinned archive`);
        sources.add(key);
        try {
          return await readFallback(path, expected);
        } catch (fallbackError) {
          throw new AggregateError(
            [error, fallbackError],
            `${error.message}; archive fallback failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
            { cause: fallbackError },
          );
        }
      }
    },
    async close() {
      await fallback?.catch(() => undefined);
      if (temporary !== undefined) await rm(await temporary, { recursive: true, force: true });
    },
  };
}
