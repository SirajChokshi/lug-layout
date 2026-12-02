import { readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { argv, cwd, stderr } from "node:process";
import { boundaryViolations, type RustFileRole } from "./scan.ts";

const IGNORED_DIRECTORIES = new Set(["target", "node_modules"]);
const TEST_DIRECTORIES = ["tests", "benches", "examples"];
const BUILD_KEY = /^\s*build\s*=\s*"([^"]+)"/mu;
const TEST_ONLY_MODULE =
  /#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gu;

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

function childModuleDirectory(path: string): string {
  const name = basename(path);
  return name === "lib.rs" || name === "main.rs" || name === "mod.rs"
    ? dirname(path)
    : join(dirname(path), name.slice(0, -".rs".length));
}

function testOnlyModules(path: string, source: string): string[] {
  const directory = childModuleDirectory(path);
  return [...source.matchAll(TEST_ONLY_MODULE)].flatMap((match) =>
    match[1] === undefined ? [] : [join(directory, `${match[1]}.rs`), join(directory, match[1])],
  );
}

function role(
  path: string,
  crateDir: string,
  script: string,
  testOnly: ReadonlyArray<string>,
): RustFileRole {
  if (path === script) return "build-script";
  const first = relative(crateDir, path).split(sep)[0];
  if (first !== undefined && TEST_DIRECTORIES.includes(first)) return "test";
  return testOnly.some((module) => path === module || path.startsWith(`${module}${sep}`))
    ? "test"
    : "source";
}

const cratesRoot = resolve(argv[2] ?? "crates");
let reported = 0;
for (const entry of await readdir(cratesRoot, { withFileTypes: true })) {
  const crateDir = join(cratesRoot, entry.name);
  if (!entry.isDirectory() || !(await isFile(join(crateDir, "Cargo.toml")))) continue;
  const script = await buildScript(crateDir);
  const sources = new Map<string, string>();
  for (const path of await rustFiles(crateDir)) sources.set(path, await readFile(path, "utf8"));
  const testOnly = [...sources].flatMap(([path, source]) => testOnlyModules(path, source));
  for (const [path, source] of sources) {
    for (const violation of boundaryViolations(
      { path, crateDir, role: role(path, crateDir, script, testOnly), source },
      cratesRoot,
    )) {
      stderr.write(
        `${relative(cwd(), violation.path)}:${violation.line} reads ${relative(cwd(), violation.reads)} through ${violation.through}, outside crates/\n`,
      );
      reported++;
    }
  }
}
if (reported > 0) process.exitCode = 1;
