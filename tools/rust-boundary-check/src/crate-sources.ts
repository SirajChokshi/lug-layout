import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CrateSources } from "./scan.ts";

const IGNORED_DIRECTORIES = new Set(["target", "node_modules"]);
const BUILD_KEY = /^\s*build\s*=\s*"([^"]+)"/mu;
const PACKAGE_NAME = /^\s*name\s*=\s*"([^"]+)"/mu;

export interface NamedCrate extends CrateSources {
  readonly name: string;
}

async function rustFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !IGNORED_DIRECTORIES.has(entry.name)) {
      files.push(...(await rustFiles(path)));
    } else if (entry.isFile() && entry.name.endsWith(".rs")) {
      files.push(path);
    }
  }
  return files;
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isFile(),
    () => false,
  );
}

export async function readCrates(cratesRoot: string): Promise<NamedCrate[]> {
  const crates: NamedCrate[] = [];
  for (const entry of await readdir(cratesRoot, { withFileTypes: true })) {
    const dir = join(cratesRoot, entry.name);
    const manifestPath = join(dir, "Cargo.toml");
    if (!entry.isDirectory() || !(await isFile(manifestPath))) continue;
    const manifest = await readFile(manifestPath, "utf8");
    const files = new Map<string, string>();
    for (const path of await rustFiles(dir)) files.set(path, await readFile(path, "utf8"));
    crates.push({
      name: PACKAGE_NAME.exec(manifest)?.[1] ?? entry.name,
      dir,
      buildScript: resolve(dir, BUILD_KEY.exec(manifest)?.[1] ?? "build.rs"),
      files,
    });
  }
  return crates;
}
