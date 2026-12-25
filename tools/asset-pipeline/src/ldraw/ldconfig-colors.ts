import { BundleColor } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { buildCompilerBins } from "../compiler-bins.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BINARY_NAME = "ldconfig-colors";
const BINARY = join(REPO_ROOT, "target", "release", BINARY_NAME);
const LdconfigColors = v.array(BundleColor);

export function ldconfigColors(ldconfig: string): ReadonlyArray<BundleColor> {
  buildCompilerBins(BINARY_NAME);
  const result = spawnSync(BINARY, [], { input: ldconfig, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim().replace(`${BINARY_NAME}: `, ""));
  }
  return decodedOrThrow(decode(LdconfigColors, JSON.parse(result.stdout)), BINARY_NAME);
}
