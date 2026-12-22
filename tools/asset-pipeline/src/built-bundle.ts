import { BundleLod } from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { access, copyFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { bundleInputKey, remoteManifestFile, untrackedBundleInputs } from "./bundle-key.ts";
import { MANIFEST_FILE } from "./publish.ts";
import { writeFileAtomically } from "./write-file-atomically.ts";

const BUILD_KEY_FILE = "build-key.json";
const LOCKFILE = "pnpm-lock.yaml";
const FIXTURE_LOD: BundleLod = "standard";

export interface BundleOutput {
  readonly lod: BundleLod;
  readonly out: string;
  readonly fixture: boolean;
}

export function bundleOutputs(toolRoot: string): ReadonlyArray<BundleOutput> {
  return [
    ...BundleLod.options.map((lod) => ({
      lod,
      out: join(toolRoot, "dist", "bundle", lod),
      fixture: false,
    })),
    { lod: FIXTURE_LOD, out: join(toolRoot, "fixture-bundle", FIXTURE_LOD), fixture: true },
  ];
}

export interface BundleBuildKey {
  readonly inputKey: string;
  readonly lockfileSha256: string;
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

function keyedManifest(bundleRoot: string, lod: string, key: BundleBuildKey): string {
  return join(bundleRoot, lod, remoteManifestFile(key.inputKey));
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

export async function isBundleBuiltFrom(
  repoRoot: string,
  bundleRoot: string,
  lods: ReadonlyArray<string>,
  outputs: ReadonlyArray<string>,
  key: BundleBuildKey,
): Promise<boolean> {
  if (untrackedBundleInputs(repoRoot).length > 0) return false;
  const recorded = await readFile(join(bundleRoot, BUILD_KEY_FILE), "utf8").catch(() => null);
  if (recorded !== buildKeyText(key)) return false;
  const manifests = [
    ...outputs.map((output) => join(output, MANIFEST_FILE)),
    ...lods.map((lod) => keyedManifest(bundleRoot, lod, key)),
  ];
  return (await Promise.all(manifests.map(exists))).every(Boolean);
}

export async function forgetBundleBuild(bundleRoot: string): Promise<void> {
  await rm(join(bundleRoot, BUILD_KEY_FILE), { force: true });
}

export async function recordBundleBuild(
  bundleRoot: string,
  lods: ReadonlyArray<string>,
  key: BundleBuildKey,
): Promise<void> {
  await Promise.all(
    lods.map((lod) =>
      copyFile(join(bundleRoot, lod, MANIFEST_FILE), keyedManifest(bundleRoot, lod, key)),
    ),
  );
  await writeFileAtomically(join(bundleRoot, BUILD_KEY_FILE), buildKeyText(key));
}
