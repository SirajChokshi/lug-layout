import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WASM_PARITY_KEY_MODULE = "tools/asset-pipeline/src/library-bake/parity-key.ts";

export const WASM_PARITY_INPUTS: ReadonlyArray<string> = [
  ".github/actions/pnpm-install",
  ".github/workflows/ci.yml",
  "Cargo.lock",
  "Cargo.toml",
  "crates",
  "docs/verified-facts/geometry.json",
  "docs/verified-facts/track-catalog.json",
  "docs/verified-facts/track-gate.json",
  "package.json",
  "packages/catalog",
  "packages/domain",
  "packages/engine-wasm",
  "packages/import",
  "packages/math",
  "packages/schema",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "rust-toolchain.toml",
  "tools/asset-pipeline/inferred-connectors.json",
  "tools/asset-pipeline/ldraw.lock.json",
  "tools/asset-pipeline/library-bake.json",
  "tools/asset-pipeline/library-connectors.json",
  "tools/asset-pipeline/section-vocabulary.json",
  "tools/asset-pipeline/shadow-library.json",
  WASM_PARITY_KEY_MODULE,
  "tools/asset-pipeline/palette.json",
  "tools/asset-pipeline/starter-inputs.json",
  "tools/asset-pipeline/third-party-track.json",
  "tools/cargo-reproducible.sh",
  "tools/e2e/package.json",
  "tools/e2e/src/library-bake-parity.ts",
  "tools/e2e/src/library-bake-rolling.ts",
  "tools/e2e/src/sweep-shard.ts",
  "tools/e2e/src/track-geometry-parity.ts",
  "tools/e2e/src/wheelset-rides-parity.ts",
];

export function wasmParityInputFiles(
  repoRoot: string,
  inputs: ReadonlyArray<string> = WASM_PARITY_INPUTS,
): ReadonlyArray<string> {
  const listing = execFileSync(
    "git",
    ["ls-files", "-z", "--", ...inputs.map((input) => `:(top,literal)${input}`)],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return listing
    .split("\0")
    .filter((path) => path !== "")
    .toSorted();
}

export function wasmParityKey(
  repoRoot: string,
  inputs: ReadonlyArray<string> = WASM_PARITY_INPUTS,
): string {
  const files = wasmParityInputFiles(repoRoot, inputs);
  if (files.length === 0) throw new Error("git lists no WASM parity inputs");
  const key = createHash("sha256");
  for (const file of files) {
    const digest = createHash("sha256")
      .update(readFileSync(join(repoRoot, file)))
      .digest("hex");
    key.update(`${file}\0${digest}\n`);
  }
  return key.digest("hex");
}
