import { LibrarySeats } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";
import type { InputLock } from "../fetch-ldraw.ts";
import { readLibraryFile } from "../library/ldraw-library.ts";

export const LIBRARY_SEATS = BUNDLE_DATA_FILES.librarySeats;

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const LIBRARY_SEATS_BIN = join(REPO_ROOT, "target", "release", "library-seats");
const RUN_PREFIX = join(REPO_ROOT, ".cache", "library-seats-");
const LDCONFIG = "LDConfig.ldr";

export async function surveySeats(inputs: {
  readonly lock: InputLock;
  readonly archive: string;
  readonly libraryRoot: string;
  readonly connectorsRoot: string;
}): Promise<LibrarySeats> {
  const ldconfig = (await readLibraryFile(inputs.archive, inputs.lock, LDCONFIG)).toString("utf8");
  return withRunDirectory(RUN_PREFIX, async (run) => {
    const ldconfigPath = join(run, LDCONFIG);
    const out = join(run, "library-seats.json");
    await writeFile(ldconfigPath, ldconfig);
    const args = [
      "--ldraw",
      inputs.libraryRoot,
      "--palette",
      join(REPO_ROOT, BUNDLE_DATA_FILES.palette),
      "--primitives",
      join(REPO_ROOT, BUNDLE_DATA_FILES.primitiveConnectors),
      "--ldconfig",
      ldconfigPath,
      "--geometry",
      join(REPO_ROOT, BUNDLE_DATA_FILES.geometry),
      "--connectors",
      inputs.connectorsRoot,
      "--out",
      out,
    ];
    const result = spawnSync(LIBRARY_SEATS_BIN, args, { cwd: REPO_ROOT, stdio: "inherit" });
    if (result.status !== 0) {
      throw new Error(`library-seats exited with ${String(result.status)}`);
    }
    return decodedOrThrow(decode(LibrarySeats, JSON.parse(await readFile(out, "utf8"))), out);
  });
}
