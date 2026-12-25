import { CompilerColors, LIBRARY_BAKE_BUCKETS, LibraryBakePin } from "@brr/schema/bundle";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { withRunDirectory } from "../catalog/run-directory.ts";
import { buildCompilerBins } from "../compiler-bins.ts";
import type { InputLock } from "../fetch-ldraw.ts";
import {
  httpReader,
  pinnedArchive,
  readLibraryFile,
  restoreLibrary,
} from "../library/ldraw-library.ts";
import { readLock, readPrimitiveTable, studPrimitives } from "../palette.ts";
import { readDecoded, reportPin } from "../pin-file.ts";
import { bundleBaseUrl, liveBundleLibraryBakeIndexes } from "../pointer/live-bundles.ts";
import {
  runPointerCommand,
  runPublicationCommand,
  type ServedScope,
} from "../publication/pinned-publication.ts";
import { assembleLibraryBake, LIBRARY_BAKE_PIN } from "./assemble.ts";
import { libraryBakePointer, libraryBakePublication } from "./publish.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(toolRoot, "..", "..");
const catalogRoot = join(repoRoot, ".cache", "catalog");
const ldrawLibraryRoot = join(repoRoot, ".cache", "ldraw-library");
const buildPrefix = join(repoRoot, ".cache", "library-bake-build-");
const outRoot = join(repoRoot, ".cache", "library-bake");
const palettePath = join(toolRoot, "palette.json");
const primitivesPath = join(repoRoot, BUNDLE_DATA_FILES.primitiveConnectors);
const binary = join(repoRoot, "target", "release", "library-bake");
const storeConfigPath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");
const LDCONFIG = "LDConfig.ldr";
const COLORS_FILE = "colors.json";

interface PaletteOptions {
  readonly unofficialAllowlist: ReadonlyArray<string>;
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

async function libraryLdconfig(archivePath: string, lock: InputLock): Promise<string> {
  return (await readLibraryFile(archivePath, lock, LDCONFIG)).toString("utf8");
}

async function precompute(check: boolean): Promise<void> {
  const lock = await readLock(join(repoRoot, BUNDLE_DATA_FILES.lock));
  const archivePath = await restoreLibrary(lock, catalogRoot, ldrawLibraryRoot);
  const ldconfig = await libraryLdconfig(archivePath, lock);
  buildCompilerBins("library-bake");
  const shards = availableParallelism();
  const started = performance.now();
  const pin = await withRunDirectory(buildPrefix, async (build) => {
    const ldconfigPath = join(build, LDCONFIG);
    await writeFile(ldconfigPath, ldconfig);
    await Promise.all(
      Array.from({ length: shards }, (_, shard) =>
        runShard([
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
          "--shard",
          `${shard}/${shards}`,
        ]),
      ),
    );
    const palette = JSON.parse(await readFile(palettePath, "utf8")) as PaletteOptions;
    const primitives = await readPrimitiveTable(primitivesPath);
    const colors = await readDecoded(CompilerColors, join(build, COLORS_FILE));
    return assembleLibraryBake({
      build,
      out: outRoot,
      source: pinnedArchive(lock).mirror,
      options: {
        studPrimitives: studPrimitives(primitives),
        unofficialAllowlist: palette.unofficialAllowlist,
        primitives,
        colors,
      },
    });
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const summary = `${pin.parts} parts in ${seconds} s on ${shards} shards: ${pin.records} records, ${pin.failed} failed, index ${pin.index.sha256}`;
  await reportPin(repoRoot, LIBRARY_BAKE_PIN, LibraryBakePin, pin, check, {
    summary,
    source: "the records the pinned inputs and this code produce",
    command: "library-bake",
  });
}

function readPin(): Promise<LibraryBakePin> {
  return readDecoded(LibraryBakePin, join(repoRoot, LIBRARY_BAKE_PIN));
}

const commands = {
  publication: libraryBakePublication,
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
      "usage: library-bake [--check] | published | upload | served | verify-served [--all] [--wait] | point | current | verify-pointer [--all] [--wait] | prune [--dry-run]\n",
    );
    process.exitCode = 1;
}
