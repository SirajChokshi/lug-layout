import type { FetchFunction } from "@brr/import";
import { randomInt } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleParts } from "./bundle.ts";
import type { EditorPath, Pose } from "./editor-pairs.ts";
import { blockPools, type BlockPools } from "./generator.ts";
import { poolCandidates } from "./pool-candidates.ts";

export const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
export const BUNDLE_ROOT =
  process.env["HELD_OUT_BUNDLE"] ?? join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
export const CACHE_ROOT = join(REPO_ROOT, ".cache/held-out");
export const RECORDS_ROOT = join(REPO_ROOT, ".cache/library-bake");
export const LIBRARY_CONNECTORS_ROOT = join(
  REPO_ROOT,
  "tools/asset-pipeline/dist/library-connectors",
);
export const SEED_RANGE = 2 ** 31;
const ORIGIN = 0;

export function seedFrom(name: string, fallback = randomInt(SEED_RANGE)): number {
  const given = process.env[name];
  if (given === undefined || given === "") return fallback;
  const seed = Number(given);
  if (!Number.isInteger(seed) || seed < 0) throw new Error(`${name} ${given} is not a seed`);
  return seed;
}

export async function openPools(bundle: BundleParts, fetchUrl: FetchFunction): Promise<BlockPools> {
  return blockPools(await poolCandidates(bundle, fetchUrl), bundle.colors, bundle.producedColors);
}

export async function placeAtOrigin(path: EditorPath, item: string): Promise<Pose> {
  await path.hold(item);
  const step = await path.step(ORIGIN, ORIGIN, true);
  if (!step.committed)
    throw new Error(
      `placing ${item} on the empty table was refused: ${step.refusal ?? "no reason"}`,
    );
  return step.committed;
}
