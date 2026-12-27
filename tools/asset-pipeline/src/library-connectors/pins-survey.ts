import { LibraryPins } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";

export const LIBRARY_PINS = BUNDLE_DATA_FILES.libraryPins;

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const LIBRARY_PINS_BIN = join(REPO_ROOT, "target", "release", "library-pins");
const RUN_PREFIX = join(REPO_ROOT, ".cache", "library-pins-");

export async function surveyPins(inputs: {
  readonly libraryRoot: string;
  readonly connectorsRoot: string;
}): Promise<LibraryPins> {
  return withRunDirectory(RUN_PREFIX, async (run) => {
    const out = join(run, "library-pins.json");
    const args = [
      "--ldraw",
      inputs.libraryRoot,
      "--connectors",
      inputs.connectorsRoot,
      "--out",
      out,
    ];
    const result = spawnSync(LIBRARY_PINS_BIN, args, { cwd: REPO_ROOT, stdio: "inherit" });
    if (result.status !== 0) {
      throw new Error(`library-pins exited with ${String(result.status)}`);
    }
    return decodedOrThrow(decode(LibraryPins, JSON.parse(await readFile(out, "utf8"))), out);
  });
}
