import { BundleLod } from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bundleInputKey, untrackedBundleInputs } from "./bundle-key.ts";
import { MANIFEST_FILE } from "./publish.ts";

const BUILD_KEY_FILE = "build-key.json";
const LOCKFILE = "pnpm-lock.yaml";
const FIXTURE_LOD: BundleLod = "standard";

export interface BundleBuildKey {
  readonly inputKey: string;
  readonly lockfileSha256: string;
}

export interface BundleOutput {
  readonly lod: BundleLod;
  readonly out: string;
  readonly fixture: boolean;
}

export type BundleBuildState =
  | { readonly kind: "built" }
  | { readonly kind: "unbuilt" }
  | { readonly kind: "untracked"; readonly inputs: ReadonlyArray<string> }
  | { readonly kind: "stale"; readonly recorded: BundleBuildKey | null }
  | { readonly kind: "incomplete"; readonly outputs: ReadonlyArray<string> };

export function bundleOutputs(
  bundleRoot: string,
  fixtureBundleRoot: string,
): ReadonlyArray<BundleOutput> {
  return [
    ...BundleLod.options.map((lod) => ({ lod, out: join(bundleRoot, lod), fixture: false })),
    { lod: FIXTURE_LOD, out: join(fixtureBundleRoot, FIXTURE_LOD), fixture: true },
  ];
}

export async function bundleBuildKey(repoRoot: string): Promise<BundleBuildKey> {
  const lockfile = await readFile(join(repoRoot, LOCKFILE));
  return {
    inputKey: bundleInputKey(repoRoot),
    lockfileSha256: createHash("sha256").update(lockfile).digest("hex"),
  };
}

function buildKeyText(key: BundleBuildKey): string {
  return `${JSON.stringify({ inputKey: key.inputKey, lockfileSha256: key.lockfileSha256 })}\n`;
}

function recordedBuildKey(text: string): BundleBuildKey | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { inputKey, lockfileSha256 } = parsed as Record<string, unknown>;
    return typeof inputKey === "string" && typeof lockfileSha256 === "string"
      ? { inputKey, lockfileSha256 }
      : null;
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

export async function bundleBuildState(
  repoRoot: string,
  bundleRoot: string,
  outputs: ReadonlyArray<string>,
  key: BundleBuildKey,
): Promise<BundleBuildState> {
  const recorded = await readFile(join(bundleRoot, BUILD_KEY_FILE), "utf8").catch(() => null);
  if (recorded === null) return { kind: "unbuilt" };
  const untracked = untrackedBundleInputs(repoRoot);
  if (untracked.length > 0) return { kind: "untracked", inputs: untracked };
  if (recorded !== buildKeyText(key))
    return { kind: "stale", recorded: recordedBuildKey(recorded) };
  const manifests = await Promise.all(outputs.map((output) => exists(join(output, MANIFEST_FILE))));
  const incomplete = outputs.filter((_, index) => !manifests[index]);
  return incomplete.length > 0 ? { kind: "incomplete", outputs: incomplete } : { kind: "built" };
}

export async function isBundleBuiltFrom(
  repoRoot: string,
  bundleRoot: string,
  outputs: ReadonlyArray<string>,
  key: BundleBuildKey,
): Promise<boolean> {
  return (await bundleBuildState(repoRoot, bundleRoot, outputs, key)).kind === "built";
}

export async function forgetBundleBuild(bundleRoot: string): Promise<void> {
  await rm(join(bundleRoot, BUILD_KEY_FILE), { force: true });
}

export async function recordBundleBuild(bundleRoot: string, key: BundleBuildKey): Promise<void> {
  await writeFile(join(bundleRoot, BUILD_KEY_FILE), buildKeyText(key));
}
