import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES, FIXTURES_DIRECTORY } from "./bundle-data.ts";
import { bundleInputFiles } from "./bundle-key.ts";
import { readFixtureModels, readPalette } from "./palette.ts";

const pipelineSource = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(pipelineSource, "..", "..", "..");
const cli = join(pipelineSource, "cli.ts");

const RECORD_LOADED_FILES = `
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) process.stdout.write(url + "\\n");
    return nextLoad(url, context);
  },
});
`;

interface LoadedFiles {
  readonly files: ReadonlyArray<string>;
  readonly stderr: string;
}

function repoPath(path: string): string {
  return relative(repoRoot, path).split(sep).join("/");
}

function filesLoadedBy(entry: string): LoadedFiles {
  const run = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(RECORD_LOADED_FILES)}`, entry],
    { encoding: "utf8" },
  );
  const files = run.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((url) => repoPath(fileURLToPath(url)))
    .filter((path) => !path.split("/").includes("node_modules"));
  return { files, stderr: run.stderr };
}

describe("bundle inputs", () => {
  it("hash every repository file the pipeline CLI loads", () => {
    const { files, stderr } = filesLoadedBy(cli);
    expect(stderr, "the CLI loaded all its modules and ran").toContain("usage: cli.ts");
    expect(files).toContain("tools/asset-pipeline/src/cli.ts");
    const inputs = new Set(bundleInputFiles(repoRoot));
    expect(files.filter((file) => !inputs.has(file))).toEqual([]);
  });

  it("hash every data file the bundle command reads and every generated model it compiles", async () => {
    const palette = await readPalette(join(repoRoot, BUNDLE_DATA_FILES.palette));
    const fixtures = await readFixtureModels(join(repoRoot, BUNDLE_DATA_FILES.fixtureModels));
    const generatedModels = [...palette.models, ...fixtures.models]
      .filter((model) => model.origin === "generated")
      .map((model) => repoPath(join(repoRoot, FIXTURES_DIRECTORY, model.file)));
    expect(generatedModels.length).toBeGreaterThan(0);
    const inputs = new Set(bundleInputFiles(repoRoot));
    const read = [...Object.values(BUNDLE_DATA_FILES), ...generatedModels];
    expect(read.filter((file) => !inputs.has(file))).toEqual([]);
  });

  it.each(Object.entries(BUNDLE_DATA_DIRECTORIES))(
    "hash every tracked file in the %s directory the bundle command reads",
    (_, directory) => {
      const tracked = execFileSync("git", ["ls-files", "-z", "--", directory], {
        cwd: repoRoot,
        encoding: "utf8",
      })
        .split("\0")
        .filter((path) => path !== "");
      expect(tracked.length).toBeGreaterThan(0);
      const inputs = new Set(bundleInputFiles(repoRoot));
      expect(tracked.filter((file) => !inputs.has(file))).toEqual([]);
    },
  );
  it("hash every Rust source the bundle compiler and its dependencies build", () => {
    const metadata = v.parse(
      v.object({
        packages: v.array(
          v.object({
            name: v.string(),
            manifest_path: v.string(),
            dependencies: v.array(
              v.object({
                name: v.string(),
                path: v.optional(v.string()),
                kind: v.nullable(v.string()),
              }),
            ),
          }),
        ),
      }),
      JSON.parse(
        execFileSync("cargo", ["metadata", "--offline", "--no-deps", "--format-version", "1"], {
          cwd: repoRoot,
          encoding: "utf8",
        }),
      ),
    );
    const packages = new Map(metadata.packages.map((pkg) => [pkg.name, pkg]));
    const reached = new Set<string>();
    const pending = ["brick-compile-cli"];
    for (const name of pending) {
      if (reached.has(name)) continue;
      reached.add(name);
      const pkg = packages.get(name);
      if (pkg === undefined) throw new Error(`cargo lists no package ${name}`);
      for (const dependency of pkg.dependencies) {
        if (dependency.path !== undefined && dependency.kind !== "dev") {
          pending.push(dependency.name);
        }
      }
    }
    const inputs = new Set(bundleInputFiles(repoRoot));
    const tracked = new Set(
      execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" }).split("\0"),
    );
    const required = new Set<string>();
    for (const name of reached) {
      const pkg = packages.get(name);
      if (pkg === undefined) throw new Error(`cargo lists no package ${name}`);
      const directory = repoPath(dirname(pkg.manifest_path));
      for (const file of tracked) {
        if (!file.startsWith(`${directory}/`)) continue;
        const inside = file.slice(directory.length + 1);
        if (/^(tests|examples|benches)\//.test(inside) || inside === "README.md") continue;
        required.add(file);
      }
    }
    const testOnlyFiles = new Set<string>();
    for (const file of required) {
      if (!file.endsWith(".rs")) continue;
      const source = readFileSync(join(repoRoot, file), "utf8");
      const name = basename(file);
      const moduleDirectory =
        name === "lib.rs" || name === "main.rs" || name === "mod.rs"
          ? dirname(file)
          : file.slice(0, -".rs".length);
      for (const match of source.matchAll(
        /^#\[cfg\(test\)\]\s*(?:#\[path\s*=\s*"([^"]+)"\]\s*)?(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/gm,
      )) {
        const [, explicitPath, moduleName] = match;
        if (explicitPath !== undefined) {
          testOnlyFiles.add(repoPath(join(repoRoot, dirname(file), explicitPath)));
        } else if (moduleName !== undefined) {
          testOnlyFiles.add(`${moduleDirectory}/${moduleName}.rs`);
          testOnlyFiles.add(`${moduleDirectory}/${moduleName}/mod.rs`);
        }
      }
    }
    const includedFiles = new Set<string>();
    for (const file of required) {
      if (!file.endsWith(".rs") || testOnlyFiles.has(file)) continue;
      const source = readFileSync(join(repoRoot, file), "utf8").replace(
        /^#!\[doc = include_str!\("\.\.\/README\.md"\)\]/m,
        "",
      );
      for (const match of source.matchAll(
        /(?:include(?:_str|_bytes)?!\s*\(|#\[path\s*=)\s*"([^"]+)"/g,
      )) {
        const included = match[1];
        if (included !== undefined) {
          includedFiles.add(repoPath(join(repoRoot, dirname(file), included)));
        }
      }
    }
    for (const file of includedFiles) required.add(file);
    expect(required.size).toBeGreaterThan(0);
    expect(
      [...required].filter((file) => tracked.has(file) && !inputs.has(file)).toSorted(),
    ).toEqual([]);
    const excluded = [...tracked].filter((file) => file.startsWith("crates/") && !inputs.has(file));
    expect(excluded).toContain("crates/brick-compile/tests/compile.rs");
  });
});
