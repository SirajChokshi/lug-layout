import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { argv, cwd, stderr } from "node:process";
import { crateViolations, type BoundaryViolation } from "./scan.ts";

const IGNORED_DIRECTORIES = new Set(["target", "node_modules"]);
const BUILD_KEY = /^\s*build\s*=\s*"([^"]+)"/mu;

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

async function buildScript(crateDir: string): Promise<string> {
  const manifest = await readFile(join(crateDir, "Cargo.toml"), "utf8");
  const declared = BUILD_KEY.exec(manifest)?.[1];
  return resolve(crateDir, declared ?? "build.rs");
}

function message(violation: BoundaryViolation): string {
  const at = `${relative(cwd(), violation.path)}:${violation.line}`;
  const shown = relative(cwd(), violation.reads) || ".";
  return isAbsolute(violation.reads)
    ? `${at} reads ${shown} through ${violation.through}, which isn't inside a crate under crates/\n`
    : `${at} builds ${violation.reads} (${violation.through}), which the check can't prove stays inside a crate under crates/\n`;
}

const cratesRoot = resolve(argv[2] ?? "crates");
let reported = 0;
for (const entry of await readdir(cratesRoot, { withFileTypes: true })) {
  const dir = join(cratesRoot, entry.name);
  if (!entry.isDirectory() || !(await isFile(join(dir, "Cargo.toml")))) continue;
  const files = new Map<string, string>();
  for (const path of await rustFiles(dir)) files.set(path, await readFile(path, "utf8"));
  for (const violation of crateViolations(
    { dir, buildScript: await buildScript(dir), files },
    cratesRoot,
  )) {
    stderr.write(message(violation));
    reported++;
  }
}
if (reported > 0) process.exitCode = 1;
