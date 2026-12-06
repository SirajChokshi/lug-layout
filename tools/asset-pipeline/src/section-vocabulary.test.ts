import { createHash } from "node:crypto";
import { mkdtemp, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { tarGz } from "./catalog/tar-gz.test-support.ts";
import { extractShadowArchive } from "./section-vocabulary.ts";

const ARCHIVE_ROOT = "ldcad-shadow-test";
const SHADOW_FILES = 100;
const APPLE_DOUBLE = "\u0000\u0005\u0016\u0007Mac OS X        ";
const PERMISSION_BITS = 0o777;
const TREE_MODE = 0o755;
const roots: string[] = [];
const bodies: Promise<unknown>[] = [];

afterEach(async () => {
  await Promise.allSettled(bodies.splice(0));
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function settledBeforeCleanup(body: () => Promise<void>): () => Promise<void> {
  return () => {
    const running = body();
    bodies.push(running);
    return running;
  };
}

async function scratch(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function shadowEntries(files: ReadonlyArray<string>): Record<string, string> {
  return Object.fromEntries(files.map((file) => [`${ARCHIVE_ROOT}/${file}`, `0 ${file}\n`]));
}

async function archiveOf(
  entries: Readonly<Record<string, string>>,
): Promise<{ readonly path: string; readonly sha256: string }> {
  const bytes = tarGz(entries);
  const path = join(await scratch("brr-shadow-archive-"), "shadow.tar.gz");
  await writeFile(path, bytes);
  return { path, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function fulfilledOrThrow<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "fulfilled") return result.value;
  throw result.reason instanceof Error ? result.reason : new Error(String(result.reason));
}

async function listed(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .toSorted();
}

it(
  "extracts a pinned shadow archive into a tree that a reader finds whole whenever it finds it, however many extractions race or follow",
  settledBeforeCleanup(async () => {
    const files = Array.from({ length: SHADOW_FILES }, (_, index) => `parts/s/${index}s01.dat`);
    const archive = await archiveOf(shadowEntries(files));
    const cache = await scratch("brr-shadow-cache-");
    const directory = join(cache, "ldcad-shadow-library");
    const tree = `ldcad-shadow-library-${archive.sha256.slice(0, 16)}`;
    const whole = files.toSorted().join();

    const seen: string[][] = [];
    const reading = { again: true };
    const reader = (async () => {
      while (reading.again) seen.push(await listed(directory));
    })();
    let raced: number[];
    let afterRace: string[];
    let again: number;
    try {
      const settled = await Promise.allSettled([
        extractShadowArchive(archive.path, archive.sha256, directory),
        extractShadowArchive(archive.path, archive.sha256, directory),
      ]);
      raced = settled.map(fulfilledOrThrow);
      afterRace = await listed(directory);
      again = await extractShadowArchive(archive.path, archive.sha256, directory);
    } finally {
      reading.again = false;
      await reader;
    }

    expect({
      raced,
      again,
      whole: afterRace.join() === whole,
      readerStartedBeforeTheTree: seen[0]?.length === 0,
      partial: seen.filter((listing) => listing.length > 0 && listing.join() !== whole).length,
      cache: (await readdir(cache)).toSorted(),
      link: await readlink(directory),
      mode: (await stat(join(cache, tree))).mode & PERMISSION_BITS,
    }).toEqual({
      raced: [SHADOW_FILES, SHADOW_FILES],
      again: SHADOW_FILES,
      whole: true,
      readerStartedBeforeTheTree: true,
      partial: 0,
      cache: ["ldcad-shadow-library", tree],
      link: tree,
      mode: TREE_MODE,
    });
  }),
);

it(
  "extracts and counts only a shadow archive's own files when it was made on a Mac, leaving out its AppleDouble and __MACOSX entries",
  settledBeforeCleanup(async () => {
    const files = ["parts/3001.dat", "parts/s/3001s01.dat"];
    const archive = await archiveOf({
      ...shadowEntries(files),
      [`${ARCHIVE_ROOT}/parts/._3001.dat`]: APPLE_DOUBLE,
      [`${ARCHIVE_ROOT}/parts/s/._3001s01.dat`]: APPLE_DOUBLE,
      [`__MACOSX/${ARCHIVE_ROOT}/parts/3001.dat`]: APPLE_DOUBLE,
    });
    const directory = join(await scratch("brr-shadow-cache-"), "ldcad-shadow-library");

    const extracted = await extractShadowArchive(archive.path, archive.sha256, directory);

    expect({ extracted, files: await listed(directory) }).toEqual({
      extracted: files.length,
      files,
    });
  }),
);

it(
  "leaves no staging behind when a shadow archive holds no shadow files",
  settledBeforeCleanup(async () => {
    const archive = await archiveOf({ [`${ARCHIVE_ROOT}/README.md`]: "no parts\n" });
    const cache = await scratch("brr-shadow-cache-");

    await expect(
      extractShadowArchive(archive.path, archive.sha256, join(cache, "ldcad-shadow-library")),
    ).rejects.toThrow(`${archive.path} holds no shadow files`);
    expect(await readdir(cache)).toEqual([]);
  }),
);
