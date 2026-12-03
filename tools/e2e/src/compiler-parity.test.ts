import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./compiler-parity.ts", import.meta.url));
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SECTION_VOCABULARY = fileURLToPath(
  new URL("../../asset-pipeline/section-vocabulary.json", import.meta.url),
);
const RUN_TIMEOUT_MS = 180_000;

interface Run {
  readonly code: number | null;
  readonly stderr: string;
}

function compilerParity(args: ReadonlyArray<string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--experimental-transform-types", "--no-warnings", SCRIPT, ...args],
      { cwd: PACKAGE_ROOT, stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

async function bundleWithNoParts(root: string): Promise<ReadonlyArray<string>> {
  const tier = join(root, "bundle", "standard");
  await mkdir(tier, { recursive: true });
  await mkdir(join(root, "ldraw"));
  await mkdir(join(root, "third-party"));
  await copyFile(SECTION_VOCABULARY, join(tier, "section-vocabulary.json"));
  await writeFile(join(tier, "parts.json"), JSON.stringify({ parts: [] }));
  await writeFile(
    join(tier, "manifest.json"),
    JSON.stringify({
      bundleVersion: "no-parts",
      partTable: { file: "parts.json" },
      studPrimitives: [],
      compiler: {
        file: "brick-compile.wasm",
        unofficialAllowlist: [],
        sectionVocabulary: { file: "section-vocabulary.json" },
        cavityProbe: "",
      },
    }),
  );
  await writeFile(join(root, "third-party.json"), JSON.stringify({ sources: [] }));
  return [
    "--bundle",
    join(root, "bundle"),
    "--ldraw",
    join(root, "ldraw"),
    "--third-party",
    join(root, "third-party.json"),
    "--third-party-root",
    join(root, "third-party"),
  ];
}

describe("a compiler-parity run that would compare nothing", () => {
  it.each([
    ["foo", "foo"],
    ["", ""],
    ["standard,fra", "fra"],
  ])(
    'refuses --lods "%s", which names a tier it doesn\'t know',
    async (lods, unknown) => {
      const run = await compilerParity(["--lods", lods]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(`--lods takes tiers from standard, low, far, not "${unknown}"`);
    },
    RUN_TIMEOUT_MS,
  );

  it(
    "fails when its tiers hold no part GLBs, rather than pass 0 of 0",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "compiler-parity-"));
      try {
        const run = await compilerParity([
          ...(await bundleWithNoParts(root)),
          "--lods",
          "standard",
          "--workers",
          "1",
        ]);
        expect(run.code).toBe(1);
        expect(run.stderr).toContain(
          "compiler-parity compared no part GLBs in standard, so it checked nothing",
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    RUN_TIMEOUT_MS,
  );
});
