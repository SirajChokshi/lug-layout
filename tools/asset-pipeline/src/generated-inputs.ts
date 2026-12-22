import { BundleLod, LibraryConnectorsPin, ShadowLibraryPin } from "@brr/schema/bundle";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleBuildKey, bundleOutputs, isBundleBuiltFrom } from "./built-bundle.ts";
import { BUNDLE_DATA_FILES, FIXTURES_DIRECTORY } from "./bundle-data.ts";
import { untrackedBundleInputs } from "./bundle-key.ts";
import {
  catalogSourceDirectory,
  hashProblems,
  verifyModels,
  type InputLock,
} from "./fetch-ldraw.ts";
import { LIBRARY_CONNECTORS_OUT, LIBRARY_CONNECTORS_PIN } from "./library-connectors/assemble.ts";
import { libraryConnectorsPublication } from "./library-connectors/publish.ts";
import { readFixtureModels, readPalette } from "./palette.ts";
import {
  checkPinnedIndex,
  decodeJsonFile,
  missingPublicationFiles,
  type Publication,
} from "./publication/pinned-publication.ts";
import { SHADOW_LIBRARY_OUT, SHADOW_LIBRARY_PIN } from "./shadow-library/assemble.ts";
import { shadowLibraryPublication } from "./shadow-library/publish.ts";
import { STARTER_INPUTS_PIN, StarterInputsPin } from "./starter-inputs/starter-inputs.ts";
import {
  readThirdPartyTrack,
  THIRD_PARTY_CACHE_DIRECTORY,
  verifyAllThirdParty,
} from "./third-party/third-party-sources.ts";

type GeneratedInput =
  | "engine"
  | "bundle"
  | "ldraw"
  | "library-connectors"
  | "shadow-library"
  | "library-connectors-extractor";

const TOOL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = join(TOOL_ROOT, "..", "..");
const CACHE = join(REPO_ROOT, ".cache");
const PIPELINE = "pnpm --filter @brr/asset-pipeline";

const ENGINE_MODULES = ["brick-compile.wasm", "brick-layout.wasm"];
const ENGINE_DIRECTORY = "packages/engine-wasm/dist";

const READS: Readonly<Record<string, ReadonlyArray<GeneratedInput>>> = {
  "packages/domain": ["engine", "bundle"],
  "packages/client": ["engine", "bundle", "ldraw", "library-connectors"],
  "packages/import": ["engine", "bundle", "ldraw", "shadow-library"],
  "packages/workers/import-worker": [
    "engine",
    "bundle",
    "ldraw",
    "shadow-library",
    "library-connectors-extractor",
  ],
};

function engineProblem(): string | null {
  const missing = ENGINE_MODULES.filter(
    (module) => !existsSync(join(REPO_ROOT, ENGINE_DIRECTORY, module)),
  );
  return missing.length === 0
    ? null
    : `${missing.map((module) => `${ENGINE_DIRECTORY}/${module}`).join(" and ")} ${missing.length === 1 ? "isn't" : "aren't"} built. Run: pnpm --filter @brr/engine-wasm build`;
}

async function bundleProblem(): Promise<string | null> {
  const bundleRoot = join(TOOL_ROOT, "dist", "bundle");
  const outputs = bundleOutputs(TOOL_ROOT).map(({ out }) => out);
  const rebuild = `Run: ${PIPELINE} build`;
  const untracked = untrackedBundleInputs(REPO_ROOT);
  if (untracked.length > 0) {
    return `The part bundle can't be matched to its inputs while ${untracked.join(", ")} is untracked. Add or remove it. ${rebuild}`;
  }
  if (
    !(await isBundleBuiltFrom(
      REPO_ROOT,
      bundleRoot,
      BundleLod.options,
      outputs,
      await bundleBuildKey(REPO_ROOT),
    ))
  ) {
    return existsSync(join(bundleRoot, "build-key.json"))
      ? `tools/asset-pipeline/dist/bundle is stale or incomplete. ${rebuild}`
      : `tools/asset-pipeline/dist/bundle hasn't been built. ${rebuild}`;
  }
  return null;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(join(REPO_ROOT, path), "utf8")) as T;
}

async function ldrawProblem(): Promise<string | null> {
  const lock = await readJson<InputLock>(BUNDLE_DATA_FILES.lock);
  const starters = decodeJsonFile(
    StarterInputsPin,
    await readFile(join(REPO_ROOT, STARTER_INPUTS_PIN)),
    STARTER_INPUTS_PIN,
  );
  const palette = await readPalette(join(REPO_ROOT, BUNDLE_DATA_FILES.palette));
  const fixtures = await readFixtureModels(join(REPO_ROOT, BUNDLE_DATA_FILES.fixtureModels));
  const thirdParty = await readThirdPartyTrack(join(REPO_ROOT, BUNDLE_DATA_FILES.thirdPartyTrack));
  const problems = (
    await Promise.all([
      hashProblems(lock.files, join(CACHE, "ldraw")),
      hashProblems(lock.connectivity?.files ?? {}, join(CACHE, "ldcad-shadow-bundle")),
      hashProblems(lock.audit?.files ?? {}, join(CACHE, "ldraw-audit")),
      hashProblems(lock.audit?.connectivity.files ?? {}, join(CACHE, "ldcad-shadow")),
      hashProblems(starters.files, join(CACHE, "ldraw-starters")),
      ...Object.entries(lock.catalog ?? {}).map(([name, entry]) =>
        hashProblems(entry.files, catalogSourceDirectory(join(CACHE, "catalog"), name)),
      ),
      verifyModels([...palette.models, ...fixtures.models], {
        omr: join(CACHE, "omr"),
        generated: join(REPO_ROOT, FIXTURES_DIRECTORY),
      }),
      verifyAllThirdParty(thirdParty, join(REPO_ROOT, THIRD_PARTY_CACHE_DIRECTORY)),
    ])
  ).flat();
  const [first] = problems;
  if (first === undefined) return null;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : "";
  return `The pinned LDraw inputs in .cache don't match their pins: ${first.replace(`${REPO_ROOT}/`, "")}${more}. Restore them with: ${PIPELINE} restore-ldraw`;
}

async function pinnedProblem<TPin>(
  publication: Publication<TPin>,
  out: string,
  pinPath: string,
  pin: (bytes: Uint8Array) => TPin,
  rebuild: string,
): Promise<string | null> {
  const decoded = pin(await readFile(join(REPO_ROOT, pinPath)));
  const checked = await checkPinnedIndex(publication, join(REPO_ROOT, out), decoded);
  switch (checked.kind) {
    case "matches": {
      const [missing, ...more] = await missingPublicationFiles(
        publication,
        join(REPO_ROOT, out),
        checked.index,
        decoded,
      );
      if (missing === undefined) return null;
      const others = more.length > 0 ? ` and ${more.length} more` : "";
      return `${out} is missing ${missing}${others} that its index lists. Rebuild it with: ${rebuild}`;
    }
    case "missing":
      return `${out} hasn't been built. Run: ${rebuild}`;
    case "differs":
      return `${out} doesn't match ${pinPath}. Rebuild it with: ${rebuild}`;
    default: {
      const unhandled: never = checked;
      return unhandled;
    }
  }
}

async function shadowLibraryProblem(): Promise<string | null> {
  const rebuild = `${PIPELINE} shadow-library --check`;
  const pinned = await pinnedProblem(
    shadowLibraryPublication,
    SHADOW_LIBRARY_OUT,
    SHADOW_LIBRARY_PIN,
    (bytes) => decodeJsonFile(ShadowLibraryPin, bytes, SHADOW_LIBRARY_PIN),
    rebuild,
  );
  if (pinned !== null || existsSync(join(CACHE, "ldcad-shadow-library"))) return pinned;
  return `.cache/ldcad-shadow-library is missing. Run: ${rebuild}`;
}

function inputProblem(input: GeneratedInput): Promise<string | null> | string | null {
  switch (input) {
    case "engine":
      return engineProblem();
    case "bundle":
      return bundleProblem();
    case "ldraw":
      return ldrawProblem();
    case "library-connectors":
      return pinnedProblem(
        libraryConnectorsPublication,
        LIBRARY_CONNECTORS_OUT,
        LIBRARY_CONNECTORS_PIN,
        (bytes) => decodeJsonFile(LibraryConnectorsPin, bytes, LIBRARY_CONNECTORS_PIN),
        `${PIPELINE} library-connectors:records`,
      );
    case "shadow-library":
      return shadowLibraryProblem();
    case "library-connectors-extractor":
      return existsSync(join(REPO_ROOT, "target", "release", "library-connectors"))
        ? null
        : "target/release/library-connectors is missing. Build it with: cargo build --release -p brick-compile-cli --bin library-connectors";
    default: {
      const unhandled: never = input;
      return unhandled;
    }
  }
}

export async function generatedInputProblems(
  inputs: ReadonlyArray<GeneratedInput>,
): Promise<ReadonlyArray<string>> {
  const problems = await Promise.all(inputs.map(inputProblem));
  return problems.filter((problem) => problem !== null);
}

let checked: Promise<void> | null = null;

export function setup(project: { readonly globalConfig: { readonly root: string } }) {
  checked ??= checkOnce(project);
  return checked;
}

async function checkOnce(project: {
  readonly globalConfig: { readonly root: string };
}): Promise<void> {
  const packageDirectory = relative(REPO_ROOT, project.globalConfig.root).replaceAll("\\", "/");
  const inputs = READS[packageDirectory];
  if (inputs === undefined) {
    throw new Error(`${packageDirectory} names no generated inputs in ${import.meta.filename}`);
  }
  const problems = await generatedInputProblems(inputs);
  if (problems.length === 0) return;
  const heading =
    problems.length === 1
      ? "A generated input these tests read isn't ready:"
      : `${problems.length} generated inputs these tests read aren't ready:`;
  const message = `${heading}\n${problems.map((problem) => `- ${problem}`).join("\n")}`;
  const refusal = new Error(message);
  refusal.stack = message;
  process.exitCode = 1;
  throw refusal;
}
