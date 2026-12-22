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
  "tools/asset-pipeline/third-party-track.json",
  "tools/cargo-reproducible.sh",
  "tools/e2e/package.json",
  "tools/e2e/src/library-bake-parity.ts",
  "tools/e2e/src/library-bake-rolling.ts",
  "tools/e2e/src/track-geometry-parity.ts",
  "tools/e2e/src/wheelset-rides-parity.ts",
];

export const COMPILER_CRATES: ReadonlyArray<string> = [
  "crates/brick-compile",
  "crates/brick-compile-cli",
  "crates/brick-compile-wasm",
  "crates/brick-connect",
  "crates/brick-extract",
  "crates/brick-geom",
  "crates/brick-ldraw",
  "crates/brick-math",
  "crates/brick-outcome",
  "crates/brick-plugin",
  "crates/brick-solid",
  "crates/brick-studio",
  "crates/brick-tablegen",
];

export const UNLINKED_CRATE_MANIFESTS: ReadonlyArray<string> = [
  "crates/brick-layout/Cargo.toml",
  "crates/brick-layout-wasm/Cargo.toml",
  "crates/brick-pins/Cargo.toml",
  "crates/brick-roads/Cargo.toml",
  "crates/brick-rolling/Cargo.toml",
  "crates/brick-track/Cargo.toml",
  "crates/lug-engine/Cargo.toml",
];

const LIBRARY_JOB_INPUTS: ReadonlyArray<string> = [
  ".github/actions/pipeline-inputs",
  ".github/actions/pnpm-install",
  ".github/workflows/ci.yml",
  "Cargo.lock",
  "Cargo.toml",
  ...COMPILER_CRATES,
  ...UNLINKED_CRATE_MANIFESTS,
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "rust-toolchain.toml",
  "tools/asset-pipeline",
];

export const LIBRARY_CONNECTORS_INPUTS: ReadonlyArray<string> = [
  ...LIBRARY_JOB_INPUTS,
  "docs/verified-facts/track-catalog.json",
  "infra/cloudflare/ldraw-library.json",
  "infra/cloudflare/part-bundles.json",
  "packages/catalog/package.json",
  "packages/catalog/src/connector-license.ts",
  "packages/catalog/src/part-bundle.ts",
  "packages/catalog/src/thumbnail",
  "packages/domain/package.json",
  "packages/domain/src/plan/degenerate-outline.ts",
  "packages/domain/src/track/track-power.ts",
  "packages/math",
  "packages/schema/package.json",
  "packages/schema/src/bluebrick",
  "packages/schema/src/bundle",
  "packages/schema/src/bundle-pointer",
  "packages/schema/src/compiler-wire",
  "packages/schema/src/decode",
  "packages/schema/src/outcome",
];

export const GLYPH_PARITY_INPUTS: ReadonlyArray<string> = [
  ...LIBRARY_JOB_INPUTS,
  ".github/actions/ldraw-inputs",
  "docs/verified-facts",
  "infra/cloudflare/ldraw-library.json",
  "infra/cloudflare/part-bundles.json",
  "packages/catalog",
  "packages/domain",
  "packages/engine-wasm",
  "packages/import",
  "packages/math",
  "packages/schema",
  "tools/cargo-reproducible.sh",
  "tools/e2e/package.json",
  "tools/e2e/src/glyph-parity.ts",
];

export const PASS_INPUTS = {
  "wasm-parity": WASM_PARITY_INPUTS,
  "library-connectors": LIBRARY_CONNECTORS_INPUTS,
  "glyph-parity": GLYPH_PARITY_INPUTS,
} as const;

export type PassName = keyof typeof PASS_INPUTS;

export function isPassName(name: string): name is PassName {
  return Object.hasOwn(PASS_INPUTS, name);
}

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
