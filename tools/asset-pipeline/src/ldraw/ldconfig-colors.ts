import { BundleColor } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { nativeFailure } from "../native-failure.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BINARY_NAME = "ldconfig-colors";
const BINARY = join(REPO_ROOT, "target", "release", BINARY_NAME);
const LdconfigColors = v.array(BundleColor);

let built = false;

function buildLdconfigColors(): void {
  if (built) return;
  const result = spawnSync(
    "cargo",
    ["build", "--release", "--quiet", "-p", "brick-compile-cli", "--bin", BINARY_NAME],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(`building ${BINARY_NAME} exited with ${result.status ?? result.signal}`);
  }
  built = true;
}

export function ldconfigColors(ldconfig: string): ReadonlyArray<BundleColor> {
  buildLdconfigColors();
  const result = spawnSync(BINARY, [], { input: ldconfig, encoding: "utf8" });
  if (result.status !== 0) throw nativeFailure(BINARY_NAME, result);
  return decodedOrThrow(decode(LdconfigColors, JSON.parse(result.stdout)), BINARY_NAME);
}
