import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PASS_NAMES = ["wasm-parity", "library-connectors", "glyph-parity"] as const;
export type PassName = (typeof PASS_NAMES)[number];

const RUST_INPUTS = ["Cargo.lock", "Cargo.toml", "crates", "rust-toolchain.toml"];
const WORKSPACE_INPUTS = [
  ".github/actions",
  ".github/workflows/ci.yml",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tools/asset-pipeline/src/ci/pass-key.ts",
];
const IMPORT_CLOSURE = [
  "packages/catalog",
  "packages/domain",
  "packages/import",
  "packages/math",
  "packages/schema",
];

export const PASS_INPUTS: Readonly<Record<PassName, ReadonlyArray<string>>> = {
  "wasm-parity": [
    ...RUST_INPUTS,
    ...WORKSPACE_INPUTS,
    ...IMPORT_CLOSURE,
    "docs/verified-facts/geometry.json",
    "docs/verified-facts/track-catalog.json",
    "docs/verified-facts/track-gate.json",
    "tools/asset-pipeline/inferred-connectors.json",
    "tools/asset-pipeline/ldraw.lock.json",
    "tools/asset-pipeline/library-bake.json",
    "tools/asset-pipeline/library-connectors.json",
    "tools/asset-pipeline/section-vocabulary.json",
    "tools/asset-pipeline/shadow-library.json",
    "tools/e2e/package.json",
    "tools/e2e/src/library-bake-parity.ts",
    "tools/e2e/src/library-bake-rolling.ts",
    "tools/e2e/src/track-geometry-parity.ts",
    "tools/e2e/src/wheelset-rides-parity.ts",
  ],
  "library-connectors": [
    ...RUST_INPUTS,
    ...WORKSPACE_INPUTS,
    "docs/verified-facts/track-catalog.json",
    "packages/catalog/package.json",
    "packages/catalog/src/connector-license.ts",
    "packages/domain/package.json",
    "packages/domain/src/plan/degenerate-outline.ts",
    "packages/math",
    "packages/schema/package.json",
    "packages/schema/src/bundle",
    "packages/schema/src/bundle-pointer",
    "packages/schema/src/decode",
    "tools/asset-pipeline",
  ],
  "glyph-parity": [
    ...RUST_INPUTS,
    ...WORKSPACE_INPUTS,
    ...IMPORT_CLOSURE,
    "docs/verified-facts/geometry.json",
    "tools/asset-pipeline",
    "tools/e2e/package.json",
    "tools/e2e/src/glyph-parity.ts",
  ],
};

export function isPassName(name: string): name is PassName {
  return PASS_NAMES.some((pass) => pass === name);
}

export function passInputFiles(
  repoRoot: string,
  inputs: ReadonlyArray<string>,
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

export function passKey(repoRoot: string, inputs: ReadonlyArray<string>): string {
  const files = passInputFiles(repoRoot, inputs);
  if (files.length === 0) throw new Error("git lists no inputs for this pass");
  const key = createHash("sha256");
  for (const file of files) {
    const digest = createHash("sha256")
      .update(readFileSync(join(repoRoot, file)))
      .digest("hex");
    key.update(`${file}\0${digest}\n`);
  }
  return key.digest("hex");
}
