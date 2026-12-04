import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { extractShadowArchive } from "./section-vocabulary.ts";

const runFile = promisify(execFile);
const ARCHIVE_ROOT = "ldcad-shadow-test";
const SHADOW_FILES = 4000;
const SHADOW_FILE_BYTES = 2048;
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function scratch(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function shadowArchive(): Promise<{ readonly path: string; readonly files: string[] }> {
  const source = await scratch("brr-shadow-archive-");
  const files = Array.from({ length: SHADOW_FILES }, (_, index) => `parts/s/${index}s01.dat`);
  await mkdir(join(source, ARCHIVE_ROOT, "parts", "s"), { recursive: true });
  for (const file of files) {
    await writeFile(join(source, ARCHIVE_ROOT, file), randomBytes(SHADOW_FILE_BYTES));
  }
  const path = join(source, "shadow.tar.gz");
  await runFile("tar", ["-czf", path, "-C", source, ARCHIVE_ROOT]);
  return { path, files: files.toSorted() };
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

it("extracts a pinned shadow archive into a tree that a reader finds whole whenever it finds it, however many extractions race or follow", async () => {
  const archive = await shadowArchive();
  const sha256 = createHash("sha256")
    .update(await readFile(archive.path))
    .digest("hex");
  const cache = await scratch("brr-shadow-cache-");
  const directory = join(cache, "ldcad-shadow-library");

  const raced = await Promise.all([
    extractShadowArchive(archive.path, sha256, directory),
    extractShadowArchive(archive.path, sha256, directory),
  ]);
  const afterRace = await listed(directory);
  const seen: string[][] = [];
  const extracting = { again: true };
  const reader = (async () => {
    while (extracting.again) seen.push(await listed(directory));
  })();
  const again = await extractShadowArchive(archive.path, sha256, directory);
  extracting.again = false;
  await reader;

  expect({
    raced,
    again,
    afterRace: afterRace.length,
    whole: afterRace.join() === archive.files.join(),
    partial: seen.filter((files) => files.join() !== archive.files.join()).length,
    cache: (await readdir(cache)).toSorted(),
  }).toEqual({
    raced: [SHADOW_FILES, SHADOW_FILES],
    again: SHADOW_FILES,
    afterRace: SHADOW_FILES,
    whole: true,
    partial: 0,
    cache: ["ldcad-shadow-library", `ldcad-shadow-library-${sha256.slice(0, 16)}`],
  });
});
