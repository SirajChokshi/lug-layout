import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OmrLibraryPin } from "@brr/schema/bundle";
import { decodedOrThrow, decode } from "@brr/schema/decode";
import * as v from "valibot";
import { BUNDLE_DATA_FILES } from "./bundle-data.ts";
import { ldrawArchivePath } from "./catalog/inputs.ts";
import { restoreFiles, type InputLock } from "./fetch-ldraw.ts";
import { extractLibrary } from "./library/ldraw-library.ts";

export const FLEXIBLE_DONOR_SOURCES_FILE = "tools/asset-pipeline/flexible-donor-sources.json";
export const FLEXIBLE_DONORS_FILE = "crates/brick-compile-cli/flexible-donors.json";

const DonorSources = v.strictObject({ models: v.array(v.string()) });

export async function restoreDonorSources(
  sourcesPath: string,
  omrLibraryPath: string,
  directory: string,
): Promise<ReadonlyArray<string>> {
  const sources = decodedOrThrow(
    decode(DonorSources, JSON.parse(await readFile(sourcesPath, "utf8"))),
    sourcesPath,
  );
  const pin = decodedOrThrow(
    decode(OmrLibraryPin, JSON.parse(await readFile(omrLibraryPath, "utf8"))),
    omrLibraryPath,
  );
  const files: Record<string, string> = {};
  for (const name of sources.models) {
    const pinned = pin.files[name];
    if (pinned === undefined) throw new Error(`${name} is not pinned in ${omrLibraryPath}`);
    files[name] = pinned.sha256;
  }
  await mkdir(directory, { recursive: true });
  await restoreFiles(pin.source, files, directory);
  return sources.models.map((name) => join(directory, name));
}

export async function omrModelFiles(directory: string): Promise<ReadonlyArray<string>> {
  return (await readdir(directory))
    .filter((name) => name.endsWith(".mpd"))
    .toSorted()
    .map((name) => join(directory, name));
}

export async function settleDonors(
  committed: string,
  derived: string,
  check: boolean,
): Promise<"written" | "same" | "differs"> {
  const text = await readFile(derived, "utf8");
  const current = await readFile(committed, "utf8").catch(() => "");
  if (current === text) return "same";
  if (check) return "differs";
  await writeFile(committed, text);
  return "written";
}

async function main(check: boolean): Promise<void> {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const lock = JSON.parse(
    await readFile(join(repoRoot, BUNDLE_DATA_FILES.lock), "utf8"),
  ) as InputLock;
  if (lock.catalog === undefined) throw new Error("ldraw.lock.json has no catalog sources");
  const libraryRoot = join(repoRoot, ".cache", "ldraw-library");
  const extracted = await extractLibrary(
    ldrawArchivePath(lock.catalog, join(repoRoot, ".cache", "catalog"), lock.source),
    lock,
    libraryRoot,
  );
  if (extracted.problems.length > 0) throw new Error(extracted.problems.join("; "));
  const sources = await restoreDonorSources(
    join(repoRoot, FLEXIBLE_DONOR_SOURCES_FILE),
    join(repoRoot, BUNDLE_DATA_FILES.omrLibrary),
    join(repoRoot, ".cache", "flexible-donor-sources"),
  );
  const models = [...(await omrModelFiles(join(repoRoot, ".cache", "omr"))), ...sources];
  const derived = join(repoRoot, ".cache", "flexible-donors.derived.json");
  const args = [
    "run",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    "--bin",
    "flexible-donors",
    "--",
    libraryRoot,
    derived,
    ...models,
  ];
  const result = spawnSync(join(repoRoot, "tools", "cargo-reproducible.sh"), args, {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (result.status !== 0) throw new Error(`cargo ${args.join(" ")} exited with ${result.status}`);
  const outcome = await settleDonors(join(repoRoot, FLEXIBLE_DONORS_FILE), derived, check);
  if (outcome === "differs") {
    process.stderr.write(
      `${FLEXIBLE_DONORS_FILE} differs from the donors derived from the pinned OMR models; run flexible-donors\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `${FLEXIBLE_DONORS_FILE} ${outcome === "written" ? "written" : "matches"}\n`,
    );
  }
}

await main(process.argv.includes("--check"));
