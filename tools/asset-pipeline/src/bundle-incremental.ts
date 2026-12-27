import { createHash, type Hash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import * as v from "valibot";
import { bundleInputFiles, untrackedBundleInputs } from "./bundle-key.ts";
import { writeFileAtomically } from "./write-file-atomically.ts";

export function incrementalCacheRoot(repoRoot: string): string {
  return join(repoRoot, ".cache", "part-bundle-incremental");
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function hashPath(hash: Hash, path: string, repoRoot: string): Promise<void> {
  const files = (await stat(path)).isDirectory()
    ? (await readdir(path, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .toSorted()
    : [path];
  for (const file of files) {
    const name = relative(repoRoot, file).split(sep).join("/");
    hash.update(`${name}\0${sha256(await readFile(file))}\n`);
  }
}

export async function visibilityCacheDirectory(repoRoot: string): Promise<string> {
  const root = join(incrementalCacheRoot(repoRoot), "visibility");
  const compiler = sha256(await readFile(join(repoRoot, "target", "release", "brick-compile")));
  await mkdir(root, { recursive: true });
  for (const entry of await readdir(root)) {
    if (entry !== compiler) await rm(join(root, entry), { recursive: true, force: true });
  }
  return join(root, compiler);
}

const RUST_BUILD_FILES = new Set([
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "tools/cargo-reproducible.sh",
]);

export async function outlineCacheKey(
  repoRoot: string,
  dataDirectories: ReadonlyArray<string>,
): Promise<string | undefined> {
  if (untrackedBundleInputs(repoRoot).length > 0) return undefined;
  const hash = createHash("sha256");
  for (const file of bundleInputFiles(repoRoot)) {
    if (RUST_BUILD_FILES.has(file)) continue;
    if (file.startsWith("crates/") && file.endsWith(".rs")) continue;
    hash.update(`${file}\0${sha256(await readFile(join(repoRoot, file)))}\n`);
  }
  for (const path of [
    join(repoRoot, "pnpm-lock.yaml"),
    join(repoRoot, "target", "release", "track-geometry"),
    ...dataDirectories,
  ]) {
    await hashPath(hash, path, repoRoot);
  }
  return hash.digest("hex");
}

const Stored = v.object({
  key: v.string(),
  payload: v.string(),
  sha256: v.string(),
});

export async function readCachedJson(path: string, key: string | undefined): Promise<unknown> {
  if (key === undefined) return undefined;
  try {
    const stored = v.parse(Stored, JSON.parse(await readFile(path, "utf8")));
    if (stored.key !== key || stored.sha256 !== sha256(stored.payload)) return undefined;
    return JSON.parse(stored.payload) as unknown;
  } catch {
    return undefined;
  }
}

export async function writeCachedJson(
  path: string,
  key: string | undefined,
  value: unknown,
): Promise<void> {
  if (key === undefined) return;
  const payload = JSON.stringify(value);
  await writeFileAtomically(path, JSON.stringify({ key, payload, sha256: sha256(payload) }));
}
