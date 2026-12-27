import { LibrarySeats } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";
import type { InputLock } from "../fetch-ldraw.ts";
import { byCodePoints } from "../code-point-order.ts";
import { readLibraryFile } from "../library/ldraw-library.ts";
import {
  changedParts,
  jsonFiles,
  jsonResult,
  partFile,
  saveCache,
  type CacheState,
} from "./cache.ts";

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
  readonly cache?: CacheState;
}): Promise<LibrarySeats> {
  const cache = inputs.cache;
  if (cache?.hit && cache.cached !== null) {
    return decodedOrThrow(decode(LibrarySeats, jsonResult(cache.cached)), LIBRARY_SEATS);
  }
  const changed = cache === undefined ? null : await changedParts(cache);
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
    const parts =
      changed === null
        ? []
        : (await readdir(join(inputs.libraryRoot, "parts"), { withFileTypes: true }))
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name.toLowerCase())
            .filter((name) => name.endsWith(".dat"))
            .map((name) => name.slice(0, -".dat".length));
    if (changed !== null) {
      const selected = parts.filter((part) => changed.has(partFile(part)));
      const selectedPath = join(run, "parts.json");
      await writeFile(selectedPath, JSON.stringify(selected));
      args.push("--parts", selectedPath);
      process.stdout.write(
        `seats: surveyed ${selected.length} changed parts and reused ${parts.length - selected.length} parts\n`,
      );
    }
    const result = spawnSync(LIBRARY_SEATS_BIN, args, { cwd: REPO_ROOT, stdio: "inherit" });
    if (result.status !== 0) {
      throw new Error(`library-seats exited with ${String(result.status)}`);
    }
    const computed = decodedOrThrow(
      decode(LibrarySeats, JSON.parse(await readFile(out, "utf8"))),
      out,
    );
    let survey = computed;
    if (changed !== null && cache?.cached != null) {
      const previous = decodedOrThrow(
        decode(LibrarySeats, jsonResult(cache.cached)),
        LIBRARY_SEATS,
      );
      const present = new Set(parts);
      survey = {
        ...computed,
        unplaceable: [
          ...previous.unplaceable.filter(
            (part) => present.has(part) && !changed.has(partFile(part)),
          ),
          ...computed.unplaceable,
        ].toSorted(byCodePoints),
      };
    }
    if (cache !== undefined) await saveCache(cache, jsonFiles(survey));
    return survey;
  });
}
