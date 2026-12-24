import { fileURLToPath } from "node:url";
import { openBundleParts } from "../src/held-out/bundle.ts";
import { modulePair, type ModulePair } from "../src/held-out/generator.ts";
import { openPools, SEED_RANGE } from "../src/held-out/harness-setup.ts";
import { pinnedLdrawFetch } from "./editor-page.ts";

const BUNDLE_ROOT = fileURLToPath(new URL("../../asset-pipeline/dist/bundle", import.meta.url));
const GENERATOR_ATTEMPTS = 8;

export async function generatedPair(from: number): Promise<ModulePair> {
  const pools = await openPools(await openBundleParts(BUNDLE_ROOT), pinnedLdrawFetch());
  for (let next = from; next < from + GENERATOR_ATTEMPTS; next++) {
    try {
      return modulePair(pools, next % SEED_RANGE);
    } catch {
      continue;
    }
  }
  throw new Error(`no module pair from seeds ${from} to ${from + GENERATOR_ATTEMPTS - 1}`);
}
