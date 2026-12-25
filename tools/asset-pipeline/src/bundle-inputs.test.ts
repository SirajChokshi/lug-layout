import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES, FIXTURES_DIRECTORY } from "./bundle-data.ts";
import { bundleInputFiles, compilerSourcesOutsideTheKey } from "./bundle-key.ts";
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

  it("leave out a compiler source file only until the compiler is built from it", () => {
    const hashed = join(repoRoot, "crates/brick-solid/src/occlusion.rs");
    const leftOut = "crates/brick-compile/tests/bluebrick.rs";
    const generated = join(repoRoot, "target/release/build/brick-math-0/out/constants.rs");
    const elsewhere = "/root/.cargo/registry/src/some\\ crate/lib.rs";
    const rule = `${join(repoRoot, "target/release/brick-compile")}:`;
    const depInfo = (sources: ReadonlyArray<string>): string =>
      `${rule} ${sources.join(" ")}\n\n${hashed}:\n`;

    expect(bundleInputFiles(repoRoot)).not.toContain(leftOut);
    expect(compilerSourcesOutsideTheKey(repoRoot, depInfo([hashed, generated, elsewhere]))).toEqual(
      [],
    );
    expect(
      compilerSourcesOutsideTheKey(
        repoRoot,
        depInfo([hashed, join(repoRoot, leftOut), generated, elsewhere]),
      ),
    ).toEqual([leftOut]);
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
});
