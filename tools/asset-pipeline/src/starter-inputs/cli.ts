import { BundleIndex, PartTableFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { download, restoreFiles, type InputLock } from "../fetch-ldraw.ts";
import { MANIFEST_FILE } from "../publish.ts";
import { RECORD_PACKS } from "../library-bake/record-packs.ts";
import {
  pinStarterInputs,
  starterImports,
  starterInputProblems,
  StarterInputsPin,
  starterOutsideParts,
  STARTER_INPUTS_PIN,
  STARTER_OUTSIDE_PARTS,
  starterRecordPacks,
  STARTERS_DIRECTORY,
} from "./starter-inputs.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(toolRoot, "..", "..");
const pinPath = join(repoRoot, STARTER_INPUTS_PIN);
const startersRoot = join(repoRoot, STARTERS_DIRECTORY);
const starterLibraryRoot = join(repoRoot, ".cache", "ldraw-starters");
const outsidePartsPath = join(repoRoot, STARTER_OUTSIDE_PARTS);
const recordPacksPath = join(repoRoot, RECORD_PACKS);
const builtBundleRoot = join(toolRoot, "dist", "bundle", "standard");

async function bundleLock(): Promise<InputLock> {
  return JSON.parse(await readFile(join(repoRoot, BUNDLE_DATA_FILES.lock), "utf8")) as InputLock;
}

async function readPin(): Promise<StarterInputsPin> {
  return decodedOrThrow(
    decode(StarterInputsPin, JSON.parse(await readFile(pinPath, "utf8")), STARTER_INPUTS_PIN),
    `${STARTER_INPUTS_PIN} is invalid`,
  );
}

async function fetchCommand(): Promise<void> {
  const lock = await bundleLock();
  await rm(starterLibraryRoot, { recursive: true, force: true });
  const pin = await pinStarterInputs(
    lock.source,
    await starterImports(startersRoot),
    lock.files,
    (path) => download(lock.source, path),
    starterLibraryRoot,
  );
  await writeFile(pinPath, `${JSON.stringify(pin, null, 2)}\n`);
  process.stdout.write(
    `pinned ${Object.keys(pin.files).length} LDraw files the starters place beyond the bundle closure in ${STARTER_INPUTS_PIN}\n`,
  );
}

async function restoreCommand(): Promise<void> {
  const pin = await readPin();
  const { present, downloaded, pruned } = await restoreFiles(
    pin.source,
    pin.files,
    starterLibraryRoot,
  );
  process.stdout.write(
    `starter inputs: ${present} present, ${downloaded} downloaded, ${pruned} pruned\n`,
  );
}

async function builtBundleParts(): Promise<ReadonlySet<string>> {
  const indexPath = join(builtBundleRoot, MANIFEST_FILE);
  const index = decodedOrThrow(
    decode(v.pick(BundleIndex, ["partTable"]), JSON.parse(await readFile(indexPath, "utf8"))),
    `${indexPath} is not a built bundle; run pnpm --filter @brr/asset-pipeline build`,
  );
  const tablePath = join(builtBundleRoot, index.partTable.file);
  const { parts } = decodedOrThrow(
    decode(PartTableFile, JSON.parse(await readFile(tablePath, "utf8"))),
    `${tablePath} is invalid`,
  );
  return new Set(parts.map((part) => part.id));
}

async function outsidePartsCommand(): Promise<void> {
  const [lock, pin] = await Promise.all([bundleLock(), readPin()]);
  const outside = starterOutsideParts(
    await starterImports(startersRoot),
    new Set([...Object.keys(lock.files), ...Object.keys(pin.files)]),
    await builtBundleParts(),
  );
  await writeFile(outsidePartsPath, `${JSON.stringify(outside, null, 2)}\n`);
  process.stdout.write(
    `recorded the outside parts of ${Object.keys(outside).length} starter imports in ${STARTER_OUTSIDE_PARTS}\n`,
  );
}

async function recordPacksCommand(): Promise<void> {
  const [lock, pin] = await Promise.all([bundleLock(), readPin()]);
  const groups = starterRecordPacks(
    await starterImports(startersRoot),
    new Set([...Object.keys(lock.files), ...Object.keys(pin.files)]),
    await builtBundleParts(),
  );
  await writeFile(recordPacksPath, `${JSON.stringify(groups, null, 2)}\n`);
  process.stdout.write(
    `recorded the parts of ${Object.keys(groups).length} starters in ${RECORD_PACKS}\n`,
  );
}

async function verifyCommand(): Promise<void> {
  const lock = await bundleLock();
  const problems = await starterInputProblems(
    await readPin(),
    lock.source,
    await starterImports(startersRoot),
    lock.files,
    starterLibraryRoot,
  );
  if (problems.length === 0) {
    process.stdout.write("starter inputs: every LDraw file the starters place is pinned\n");
    return;
  }
  process.stderr.write(`${problems.join("\n")}\n`);
  process.exitCode = 1;
}

const command = process.argv[2];
switch (command) {
  case "fetch":
    await fetchCommand();
    break;
  case "restore":
    await restoreCommand();
    break;
  case "verify":
    await verifyCommand();
    break;
  case "outside-parts":
    await outsidePartsCommand();
    break;
  case "record-packs":
    await recordPacksCommand();
    break;
  default:
    process.stderr.write("usage: starter-inputs fetch|restore|verify|outside-parts|record-packs\n");
    process.exitCode = 2;
}
