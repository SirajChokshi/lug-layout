import { CompilerColors, LIBRARY_BAKE_BUCKETS, LibraryBakePin } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawn, spawnSync } from "node:child_process";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";
import { catalogSourceDirectory, restoreFiles, type InputLock } from "../fetch-ldraw.ts";
import {
  extractLibrary,
  httpReader,
  pinnedArchive,
  readLibraryFile,
} from "../library/ldraw-library.ts";
import { readPrimitiveTable, studPrimitives } from "../palette.ts";
import { bundleBaseUrl, liveBundleLibraryBakeIndexes } from "../pointer/live-bundles.ts";
import {
  runPointerCommand,
  runPublicationCommand,
  writeOrCheckPin,
  type ServedScope,
} from "../publication/pinned-publication.ts";
import { readRecordPackGroups } from "./record-packs.ts";
import { assembleLibraryBake, LIBRARY_BAKE_PIN } from "./assemble.ts";
import { libraryBakePointer, libraryBakePublication } from "./publish.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(toolRoot, "..", "..");
const catalogRoot = join(repoRoot, ".cache", "catalog");
const ldrawLibraryRoot = join(repoRoot, ".cache", "ldraw-library");
const buildPrefix = join(repoRoot, ".cache", "library-bake-build-");
const outRoot = join(repoRoot, ".cache", "library-bake");
const partCacheRoot = join(repoRoot, ".cache", "library-bake-parts");
const partCache = join(partCacheRoot, "manifest");
const palettePath = join(toolRoot, "palette.json");
const primitivesPath = join(repoRoot, BUNDLE_DATA_FILES.primitiveConnectors);
const binary = join(repoRoot, "target", "release", "library-bake");
const storeConfigPath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");
const LDCONFIG = "LDConfig.ldr";
const COLORS_FILE = "colors.json";

interface PaletteOptions {
  readonly unofficialAllowlist: ReadonlyArray<string>;
}

async function readLock(): Promise<InputLock> {
  return JSON.parse(await readFile(join(repoRoot, BUNDLE_DATA_FILES.lock), "utf8")) as InputLock;
}

function runCargo(args: ReadonlyArray<string>): void {
  const result = spawnSync("cargo", args, { cwd: repoRoot, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`cargo ${args.join(" ")} exited with ${result.status}`);
}

function runShard(args: ReadonlyArray<string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`library-bake ${args.join(" ")} exited with ${code}`));
    });
  });
}

async function restoreLibrary(lock: InputLock): Promise<string> {
  const archive = pinnedArchive(lock);
  const directory = catalogSourceDirectory(catalogRoot, archive.name);
  await restoreFiles(archive.location, { [archive.file]: archive.sha256 }, directory);
  const archivePath = join(directory, archive.file);
  const extracted = await extractLibrary(archivePath, lock, ldrawLibraryRoot);
  if (extracted.problems.length > 0) throw new Error(extracted.problems.join("; "));
  return archivePath;
}

async function libraryLdconfig(archivePath: string, lock: InputLock): Promise<string> {
  return (await readLibraryFile(archivePath, lock, LDCONFIG)).toString("utf8");
}

async function precompute(check: boolean): Promise<void> {
  const lock = await readLock();
  const ldconfig = await libraryLdconfig(await restoreLibrary(lock), lock);
  runCargo(["build", "--release", "--quiet", "-p", "brick-compile-cli", "--bin", "library-bake"]);
  const shards = availableParallelism();
  const started = performance.now();
  const { pin, manifest } = await withRunDirectory(buildPrefix, async (build) => {
    const ldconfigPath = join(build, LDCONFIG);
    await writeFile(ldconfigPath, ldconfig);
    await runShard([
      "--ldraw",
      ldrawLibraryRoot,
      "--palette",
      palettePath,
      "--primitives",
      primitivesPath,
      "--ldconfig",
      ldconfigPath,
      "--out",
      build,
      "--threads",
      String(shards),
      "--cache",
      partCache,
      "--previous",
      outRoot,
    ]);
    const palette = JSON.parse(await readFile(palettePath, "utf8")) as PaletteOptions;
    const primitives = await readPrimitiveTable(primitivesPath);
    const colorsPath = join(build, COLORS_FILE);
    const colors = decodedOrThrow(
      decode(CompilerColors, JSON.parse(await readFile(colorsPath, "utf8"))),
      colorsPath,
    );
    const assembled = await assembleLibraryBake({
      build,
      out: outRoot,
      source: pinnedArchive(lock).mirror,
      options: {
        studPrimitives: studPrimitives(primitives),
        unofficialAllowlist: palette.unofficialAllowlist,
        primitives,
        colors,
      },
      packs: await readRecordPackGroups(repoRoot),
    });
    return { pin: assembled, manifest: await readFile(join(build, "part-cache")) };
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${pin.parts} parts in ${seconds} s on ${shards} shards: ${pin.records} records, ${pin.failed} failed, index ${pin.index.sha256}`;
  const outcome = await writeOrCheckPin(
    join(repoRoot, LIBRARY_BAKE_PIN),
    LibraryBakePin,
    pin,
    check,
  );
  if (outcome !== "differs") {
    await mkdir(partCacheRoot, { recursive: true });
    const temporary = join(partCacheRoot, `manifest.${process.pid}.tmp`);
    await writeFile(temporary, manifest);
    await rename(temporary, partCache);
    const githubOutput = process.env.GITHUB_OUTPUT;
    if (githubOutput !== undefined && githubOutput !== "") {
      const digest = createHash("sha256").update(manifest).digest("hex");
      await appendFile(githubOutput, `part-cache-key=library-bake-parts-v1-${digest}\n`);
    }
  }
  if (outcome === "written") {
    process.stdout.write(`wrote ${LIBRARY_BAKE_PIN}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${LIBRARY_BAKE_PIN} differs from the records the pinned inputs and this code produce (${summary}); run library-bake\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${LIBRARY_BAKE_PIN} matches: ${summary}\n`);
  }
}

async function readPin(): Promise<LibraryBakePin> {
  const path = join(repoRoot, LIBRARY_BAKE_PIN);
  return decodedOrThrow(decode(LibraryBakePin, JSON.parse(await readFile(path, "utf8"))), path);
}

const commands = {
  publication: libraryBakePublication,
  compressStored: libraryBakePointer,
  storeConfigPath,
  root: outRoot,
  readPin,
  describeVerified: (pin: LibraryBakePin, scope: ServedScope) =>
    scope === "all"
      ? `the index, its ${LIBRARY_BAKE_BUCKETS} buckets and all ${pin.records} records and their GLBs`
      : `the index and its ${LIBRARY_BAKE_BUCKETS} buckets`,
};

const libraryBakePointerRetainingLiveBundles = {
  ...libraryBakePointer,
  retained: async () =>
    liveBundleLibraryBakeIndexes(httpReader(await bundleBaseUrl(storeConfigPath))),
};

switch (process.argv[2]) {
  case "published":
  case "upload":
  case "compress":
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
        ...commands,
        pointer: libraryBakePointerRetainingLiveBundles,
        manifestOf: (pin) => pin.index,
      },
      process.argv.slice(2),
    );
    break;
  case undefined:
  case "--check":
    await precompute(process.argv.includes("--check"));
    break;
  default:
    process.stderr.write(
      "usage: library-bake [--check] | published | upload | compress | served | verify-served [--all] [--wait] | point | current | verify-pointer [--all] [--wait] | prune [--dry-run]\n",
    );
    process.exitCode = 1;
}
