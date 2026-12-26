import {
  LibraryConnectorsPin,
  LibraryEndFaces,
  LibraryMoves,
  LibraryPins,
  LibrarySeats,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";
import { catalogSourceDirectory, restoreFiles, type InputLock } from "../fetch-ldraw.ts";
import { extractLibrary, httpReader, pinnedArchive } from "../library/ldraw-library.ts";
import { bundleBaseUrl, liveBundleLibraryConnectorsIndexes } from "../pointer/live-bundles.ts";
import {
  CONNECTOR_SOURCE_USE,
  extractShadowArchive,
  pinnedShadowArchive,
} from "../section-vocabulary.ts";
import { readRecordPackGroups } from "../library-bake/record-packs.ts";
import {
  reusablePublication,
  runPointerCommand,
  runPublicationCommand,
  writeOrCheckPin,
  type ServedScope,
} from "../publication/pinned-publication.ts";
import {
  assembleLibraryConnectors,
  LIBRARY_CONNECTORS_OUT,
  LIBRARY_CONNECTORS_PIN,
} from "./assemble.ts";
import { phaseRun, selectedPhases, ONLY_FLAG, type CheckPhase } from "./check-phases.ts";
import { LIBRARY_END_FACES, surveyEndFaces } from "./end-face-survey.ts";
import { LIBRARY_MOVES, surveyMoves } from "./moves-survey.ts";
import { LIBRARY_PINS, surveyPins } from "./pins-survey.ts";
import { LIBRARY_SEATS, surveySeats } from "./seats-survey.ts";
import { libraryConnectorsPointer, libraryConnectorsPublication } from "./publish.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(toolRoot, "..", "..");
const catalogRoot = join(repoRoot, ".cache", "catalog");
const ldrawLibraryRoot = join(repoRoot, ".cache", "ldraw-library");
const shadowLibraryRoot = join(repoRoot, ".cache", "ldcad-shadow-library");
const buildPrefix = join(repoRoot, ".cache", "library-connectors-build-");
const outRoot = join(repoRoot, LIBRARY_CONNECTORS_OUT);
const binary = join(repoRoot, "target", "release", "library-connectors");
const LDRAW_NAMESPACE = "ldraw:";
const storeConfigPath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");

async function readLock(): Promise<InputLock> {
  return JSON.parse(await readFile(join(repoRoot, BUNDLE_DATA_FILES.lock), "utf8")) as InputLock;
}

async function fileSha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function runCargo(args: ReadonlyArray<string>): void {
  const result = spawnSync("cargo", args, { cwd: repoRoot, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`cargo ${args.join(" ")} exited with ${result.status}`);
}

function runShard(args: ReadonlyArray<string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd: repoRoot, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`library-connectors ${args.join(" ")} exited with ${code}`));
    });
  });
}

async function restoreInputs(lock: InputLock): Promise<ReturnType<typeof pinnedShadowArchive>> {
  const archive = pinnedArchive(lock);
  const archiveDirectory = catalogSourceDirectory(catalogRoot, archive.name);
  await restoreFiles(archive.location, { [archive.file]: archive.sha256 }, archiveDirectory);
  const extracted = await extractLibrary(
    join(archiveDirectory, archive.file),
    lock,
    ldrawLibraryRoot,
  );
  if (extracted.problems.length > 0) throw new Error(extracted.problems.join("; "));
  if (lock.catalog === undefined) throw new Error("ldraw.lock.json has no catalog sources");
  const shadow = pinnedShadowArchive(lock.catalog);
  const shadowDirectory = catalogSourceDirectory(catalogRoot, shadow.name);
  const entry = lock.catalog[shadow.name];
  if (entry?.use !== CONNECTOR_SOURCE_USE) throw new Error(`${shadow.name} is not pinned`);
  await restoreFiles(entry.source, entry.files, shadowDirectory);
  await extractShadowArchive(join(shadowDirectory, shadow.file), shadow.sha256, shadowLibraryRoot);
  return shadow;
}

function buildReleaseBinaries(...binaries: ReadonlyArray<string>): void {
  runCargo([
    "build",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    ...binaries.flatMap((name) => ["--bin", name]),
  ]);
}

async function precomputeRecords(lock: InputLock, check: boolean): Promise<void> {
  const shadow = await restoreInputs(lock);
  const shards = availableParallelism();
  const started = performance.now();
  const pin = await withRunDirectory(buildPrefix, async (build) => {
    await Promise.all(
      Array.from({ length: shards }, (_, shard) =>
        runShard([
          "--ldraw",
          ldrawLibraryRoot,
          "--shadow",
          shadowLibraryRoot,
          "--patches",
          join(repoRoot, BUNDLE_DATA_DIRECTORIES.shadowPatches),
          "--primitives",
          join(repoRoot, BUNDLE_DATA_FILES.primitiveConnectors),
          "--inferred",
          join(repoRoot, BUNDLE_DATA_FILES.inferredConnectors),
          "--vocabulary",
          join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary),
          "--out",
          build,
          "--shard",
          `${shard}/${shards}`,
        ]),
      ),
    );
    return assembleLibraryConnectors({
      build,
      out: outRoot,
      ldraw: lock.source,
      shadow: shadow.source,
      sectionVocabulary: await fileSha256(join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary)),
      packs: await readRecordPackGroups(repoRoot),
    });
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${pin.parts} parts in ${seconds} s on ${shards} shards: ${pin.records.connectivity} connectivity and ${pin.records.connectors} connector records, index ${pin.index.sha256}`;
  const outcome = await writeOrCheckPin(
    join(repoRoot, LIBRARY_CONNECTORS_PIN),
    LibraryConnectorsPin,
    pin,
    check,
  );
  if (outcome === "written") {
    process.stdout.write(`wrote ${LIBRARY_CONNECTORS_PIN}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${LIBRARY_CONNECTORS_PIN} differs from the records the pinned inputs and this code produce (${summary}); run library-connectors\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${LIBRARY_CONNECTORS_PIN} matches: ${summary}\n`);
  }
}

async function precompute(check: boolean, phases: ReadonlyArray<CheckPhase>): Promise<void> {
  const lock = await readLock();
  const run = phaseRun(phases);
  buildReleaseBinaries(...run.binaries);
  if (run.restoresInputsFirst) await restoreInputs(lock);
  if (run.ensuresPinnedRecordsFirst) await ensureRecords();
  for (const phase of run.phases) await PHASE_CHECKS[phase](lock, check);
}

const CatalogParts = v.object({ pieces: v.array(v.object({ part: v.string() })) });

async function catalogTrackParts(): Promise<ReadonlyArray<string>> {
  const path = join(repoRoot, BUNDLE_DATA_FILES.trackCatalog);
  const catalog = decodedOrThrow(
    decode(CatalogParts, JSON.parse(await readFile(path, "utf8"))),
    path,
  );
  return [...new Set(catalog.pieces.map(({ part }) => part))].filter((part) =>
    part.startsWith(LDRAW_NAMESPACE),
  );
}

async function surveyOrCheckEndFaces(
  lock: InputLock,
  shards: number,
  check: boolean,
): Promise<void> {
  const started = performance.now();
  const survey = await surveyEndFaces({
    libraryRoot: ldrawLibraryRoot,
    ldraw: lock.source,
    catalogParts: await catalogTrackParts(),
    shards,
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${survey.parts.length} of ${survey.surveyed} parts have end faces, ${survey.placed.length} place catalog track, ${survey.unreadable.length} unreadable, in ${seconds} s on ${shards} shards`;
  const outcome = await writeOrCheckPin(
    join(repoRoot, LIBRARY_END_FACES),
    LibraryEndFaces,
    survey,
    check,
  );
  if (outcome === "written") {
    process.stdout.write(`wrote ${LIBRARY_END_FACES}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${LIBRARY_END_FACES} differs from the survey the pinned library and this code produce (${summary}); run library-connectors\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${LIBRARY_END_FACES} matches: ${summary}\n`);
  }
}

async function surveyOrCheckSeats(lock: InputLock, check: boolean): Promise<void> {
  const started = performance.now();
  const archive = pinnedArchive(lock);
  const survey = await surveySeats({
    lock,
    archive: join(catalogSourceDirectory(catalogRoot, archive.name), archive.file),
    libraryRoot: ldrawLibraryRoot,
    connectorsRoot: outRoot,
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${survey.unplaceable.length} library parts can't stand on their own, in ${seconds} s`;
  const outcome = await writeOrCheckPin(join(repoRoot, LIBRARY_SEATS), LibrarySeats, survey, check);
  if (outcome === "written") {
    process.stdout.write(`wrote ${LIBRARY_SEATS}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${LIBRARY_SEATS} differs from the library parts this code can't seat (${summary}); run library-connectors\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${LIBRARY_SEATS} matches: ${summary}\n`);
  }
}

async function surveyOrCheckMoves(lock: InputLock, check: boolean): Promise<void> {
  const started = performance.now();
  const survey = await surveyMoves({
    libraryRoot: ldrawLibraryRoot,
    ldraw: lock.source,
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${survey.moves.length} of ${survey.surveyed} parts move by renumbering, in ${seconds} s`;
  const outcome = await writeOrCheckPin(join(repoRoot, LIBRARY_MOVES), LibraryMoves, survey, check);
  if (outcome === "written") {
    process.stdout.write(`wrote ${LIBRARY_MOVES}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${LIBRARY_MOVES} differs from the moves the pinned library and this code produce (${summary}); run library-connectors\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${LIBRARY_MOVES} matches: ${summary}\n`);
  }
}

async function surveyOrCheckPins(check: boolean): Promise<void> {
  const survey = await surveyPins({ libraryRoot: ldrawLibraryRoot, connectorsRoot: outRoot });
  const summary = `${survey.joining.length} library parts join two pin holes`;
  const outcome = await writeOrCheckPin(join(repoRoot, LIBRARY_PINS), LibraryPins, survey, check);
  if (outcome === "written") {
    process.stdout.write(`wrote ${LIBRARY_PINS}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${LIBRARY_PINS} differs from the library parts this code finds joining two pin holes (${summary}); run library-connectors\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${LIBRARY_PINS} matches: ${summary}\n`);
  }
}

async function readPin(): Promise<LibraryConnectorsPin> {
  const path = join(repoRoot, LIBRARY_CONNECTORS_PIN);
  return decodedOrThrow(
    decode(LibraryConnectorsPin, JSON.parse(await readFile(path, "utf8"))),
    path,
  );
}

async function builtRecordsArePinned(): Promise<string | null> {
  return reusablePublication(libraryConnectorsPublication, outRoot, await readPin());
}

async function ensureRecords(): Promise<void> {
  const pinned = await builtRecordsArePinned();
  if (pinned === null) {
    buildReleaseBinaries("library-connectors");
    await precomputeRecords(await readLock(), true);
    return;
  }
  process.stdout.write(
    `dist/library-connectors already holds the records ${LIBRARY_CONNECTORS_PIN} pins (index ${pinned})\n`,
  );
}

const PHASE_CHECKS: Readonly<
  Record<CheckPhase, (lock: InputLock, check: boolean) => Promise<void>>
> = {
  records: precomputeRecords,
  "end-faces": (lock, check) => surveyOrCheckEndFaces(lock, availableParallelism(), check),
  moves: surveyOrCheckMoves,
  seats: surveyOrCheckSeats,
  pins: (_lock, check) => surveyOrCheckPins(check),
};

const commands = {
  publication: libraryConnectorsPublication,
  storeConfigPath,
  root: outRoot,
  readPin,
  describeVerified: (pin: LibraryConnectorsPin, scope: ServedScope) =>
    scope === "all"
      ? `the index, both package indexes and all ${pin.records.connectivity + pin.records.connectors} records`
      : "the index and both package indexes",
};

const libraryConnectorsPointerRetainingLiveBundles = {
  ...libraryConnectorsPointer,
  retained: async () =>
    liveBundleLibraryConnectorsIndexes(httpReader(await bundleBaseUrl(storeConfigPath))),
};

switch (process.argv[2]) {
  case "published":
  case "upload":
  case "served":
  case "verify-served":
    await runPublicationCommand(commands, process.argv.slice(2));
    break;
  case "point":
  case "current":
  case "verify-pointer":
  case "prune":
    await runPointerCommand(
      {
        storeConfigPath,
        readPin,
        pointer: libraryConnectorsPointerRetainingLiveBundles,
        manifestOf: (pin) => pin.index,
      },
      process.argv.slice(2),
    );
    break;
  case undefined:
  case "--check":
  case ONLY_FLAG:
    await precompute(process.argv.includes("--check"), selectedPhases(process.argv.slice(2)));
    break;
  case "records":
    await ensureRecords();
    break;
  default:
    process.stderr.write(
      "usage: library-connectors [--check [--only <phase>[,<phase>...]]] | records | published | upload | served | verify-served [--all] [--wait] | point | current | verify-pointer [--all] [--wait] | prune [--dry-run]\n",
    );
    process.exitCode = 1;
}
