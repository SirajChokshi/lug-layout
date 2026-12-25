import {
  LibraryConnectorsPin,
  LibraryEndFaces,
  LibraryMoves,
  LibrarySeats,
} from "@brr/schema/bundle";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { LDRAW_NAMESPACE } from "../catalog/crosswalk.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";
import { buildCompilerBins } from "../compiler-bins.ts";
import { catalogSourceDirectory, type InputLock } from "../fetch-ldraw.ts";
import { httpReader, pinnedArchive, restoreLibrary } from "../library/ldraw-library.ts";
import { readLock } from "../palette.ts";
import { readDecoded, reportPin } from "../pin-file.ts";
import { bundleBaseUrl, liveBundleLibraryConnectorsIndexes } from "../pointer/live-bundles.ts";
import { restoreShadowArchive, type PinnedShadowArchive } from "../section-vocabulary.ts";
import {
  reusablePublication,
  runPointerCommand,
  runPublicationCommand,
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
import { LIBRARY_SEATS, surveySeats } from "./seats-survey.ts";
import { libraryConnectorsPointer, libraryConnectorsPublication } from "./publish.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(toolRoot, "..", "..");
const lockPath = join(repoRoot, BUNDLE_DATA_FILES.lock);
const catalogRoot = join(repoRoot, ".cache", "catalog");
const ldrawLibraryRoot = join(repoRoot, ".cache", "ldraw-library");
const shadowLibraryRoot = join(repoRoot, ".cache", "ldcad-shadow-library");
const buildPrefix = join(repoRoot, ".cache", "library-connectors-build-");
const outRoot = join(repoRoot, LIBRARY_CONNECTORS_OUT);
const binary = join(repoRoot, "target", "release", "library-connectors");
const storeConfigPath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");

async function fileSha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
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

async function restoreInputs(lock: InputLock): Promise<PinnedShadowArchive> {
  await restoreLibrary(lock, catalogRoot, ldrawLibraryRoot);
  return restoreShadowArchive(lock, catalogRoot, shadowLibraryRoot);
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
    });
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${pin.parts} parts in ${seconds} s on ${shards} shards: ${pin.records.connectivity} connectivity and ${pin.records.connectors} connector records, index ${pin.index.sha256}`;
  await reportPin(repoRoot, LIBRARY_CONNECTORS_PIN, LibraryConnectorsPin, pin, check, {
    summary,
    source: "the records the pinned inputs and this code produce",
    command: "library-connectors",
  });
}

async function precompute(check: boolean, phases: ReadonlyArray<CheckPhase>): Promise<void> {
  const lock = await readLock(lockPath);
  const run = phaseRun(phases);
  buildCompilerBins(...run.binaries);
  if (run.restoresInputsFirst) await restoreInputs(lock);
  if (run.ensuresPinnedRecordsFirst) await ensureRecords();
  for (const phase of run.phases) await PHASE_CHECKS[phase](lock, check);
}

const CatalogParts = v.object({ pieces: v.array(v.object({ part: v.string() })) });

async function catalogTrackParts(): Promise<ReadonlyArray<string>> {
  const catalog = await readDecoded(CatalogParts, join(repoRoot, BUNDLE_DATA_FILES.trackCatalog));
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
  await reportPin(repoRoot, LIBRARY_END_FACES, LibraryEndFaces, survey, check, {
    summary,
    source: "the survey the pinned library and this code produce",
    command: "library-connectors",
  });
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
  await reportPin(repoRoot, LIBRARY_SEATS, LibrarySeats, survey, check, {
    summary,
    source: "the library parts this code can't seat",
    command: "library-connectors",
  });
}

async function surveyOrCheckMoves(lock: InputLock, check: boolean): Promise<void> {
  const started = performance.now();
  const survey = await surveyMoves({
    libraryRoot: ldrawLibraryRoot,
    ldraw: lock.source,
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${survey.moves.length} of ${survey.surveyed} parts move by renumbering, in ${seconds} s`;
  await reportPin(repoRoot, LIBRARY_MOVES, LibraryMoves, survey, check, {
    summary,
    source: "the moves the pinned library and this code produce",
    command: "library-connectors",
  });
}

function readPin(): Promise<LibraryConnectorsPin> {
  return readDecoded(LibraryConnectorsPin, join(repoRoot, LIBRARY_CONNECTORS_PIN));
}

async function builtRecordsArePinned(): Promise<string | null> {
  return reusablePublication(libraryConnectorsPublication, outRoot, await readPin());
}

async function ensureRecords(): Promise<void> {
  const pinned = await builtRecordsArePinned();
  if (pinned === null) {
    buildCompilerBins("library-connectors");
    await precomputeRecords(await readLock(lockPath), true);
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
