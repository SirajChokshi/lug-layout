import { ShadowLibraryPin } from "@brr/schema/bundle";
import { spawnSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  bundleBuildKey,
  bundleBuildState,
  bundleOutputs,
  type BundleBuildKey,
  type BundleBuildState,
} from "./built-bundle.ts";
import {
  checkPinnedIndex,
  decodeJsonFile,
  type PinnedIndexCheck,
  type Publication,
} from "./publication/pinned-publication.ts";
import { SHADOW_LIBRARY_PIN } from "./shadow-library/assemble.ts";
import { shadowLibraryPublication } from "./shadow-library/publish.ts";

export const GENERATED_INPUTS = [
  "bundle",
  "ldraw",
  "ldraw-audit",
  "shadow-library",
  "shadow-source",
  "library-connectors-extractor",
] as const;

export type GeneratedInput = (typeof GENERATED_INPUTS)[number];

const PIPELINE = "pnpm --filter @brr/asset-pipeline";
const BUNDLE_COMMAND = `${PIPELINE} build`;
const RESTORE_COMMAND = `${PIPELINE} restore-ldraw`;
const SHADOW_LIBRARY_COMMAND = `${PIPELINE} shadow-library`;
const EXTRACTOR_COMMAND = "cargo build --release -p brick-compile-cli --bin library-connectors";
const LOCKFILE_DIGITS = 12;

interface Roots {
  readonly repo: string;
  readonly tool: string;
}

function isGeneratedInput(name: string): name is GeneratedInput {
  return (GENERATED_INPUTS as ReadonlyArray<string>).includes(name);
}

export function generatedInputs(names: ReadonlyArray<string>): ReadonlyArray<GeneratedInput> {
  const unknown = names.filter((name) => !isGeneratedInput(name));
  if (unknown.length > 0) {
    throw new Error(
      `unknown generated inputs ${unknown.join(", ")}; known: ${GENERATED_INPUTS.join(", ")}`,
    );
  }
  return names.filter(isGeneratedInput);
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

function keyText(key: BundleBuildKey | null): string {
  return key === null
    ? "an unreadable build key"
    : `input key ${key.inputKey} (lockfile ${key.lockfileSha256.slice(0, LOCKFILE_DIGITS)})`;
}

function bundleProblem(
  state: BundleBuildState,
  current: BundleBuildKey,
  bundle: string,
): string | null {
  switch (state.kind) {
    case "built":
      return null;
    case "unbuilt":
      return `${bundle} hasn't been built. Build it with: ${BUNDLE_COMMAND}`;
    case "untracked":
      return `${bundle} can't be matched to its inputs while these are untracked: ${state.inputs.join(", ")}. Add or remove them, then run: ${BUNDLE_COMMAND}`;
    case "stale":
      return `${bundle} was built from other inputs: it records ${keyText(state.recorded)}, and the inputs are now ${keyText(current)}. Rebuild it with: ${BUNDLE_COMMAND}`;
    case "incomplete":
      return `${bundle} has no manifest in ${state.outputs.join(", ")}. Rebuild it with: ${BUNDLE_COMMAND}`;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

async function checkBundle({ repo, tool }: Roots): Promise<string | null> {
  const bundleRoot = join(tool, "dist", "bundle");
  const outputs = bundleOutputs(bundleRoot, join(tool, "fixture-bundle")).map(({ out }) => out);
  const current = await bundleBuildKey(repo);
  const state = await bundleBuildState(repo, bundleRoot, outputs, current);
  const shown: BundleBuildState =
    state.kind === "incomplete"
      ? { kind: "incomplete", outputs: state.outputs.map((output) => relative(repo, output)) }
      : state;
  return bundleProblem(shown, current, relative(repo, bundleRoot));
}

async function checkPresent(
  path: string,
  repo: string,
  command: string,
  verb = "Build",
): Promise<string | null> {
  return (await exists(path))
    ? null
    : `${relative(repo, path)} is missing. ${verb} it with: ${command}`;
}

async function checkLdraw({ repo, tool }: Roots): Promise<string | null> {
  const ldrawRoot = join(repo, ".cache", "ldraw");
  const missing = await checkPresent(ldrawRoot, repo, RESTORE_COMMAND, "Restore");
  if (missing !== null) return missing;
  const verify = spawnSync(process.execPath, [join(tool, "src", "cli.ts"), "verify"], {
    encoding: "utf8",
  });
  if (verify.status === 0) return null;
  const lines = verify.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const thrown = lines.find((line) => line.startsWith("Error:"));
  const reason =
    thrown ??
    `${lines[0] ?? `verify exited with ${verify.status}`}${lines.length > 1 ? ` (and ${lines.length - 1} more)` : ""}`;
  return `${relative(repo, ldrawRoot)} and the other inputs restore-ldraw writes don't match ldraw.lock.json: ${reason}. Restore them with: ${RESTORE_COMMAND}`;
}

async function checkPinned<TPin>(
  publication: Publication<TPin>,
  root: string,
  pinPath: string,
  pin: (bytes: Uint8Array) => TPin,
  repo: string,
  command: string,
): Promise<string | null> {
  const checked: PinnedIndexCheck = await checkPinnedIndex(
    publication,
    root,
    pin(await readFile(join(repo, pinPath))),
  );
  switch (checked.kind) {
    case "matches":
      return null;
    case "missing":
      return `${relative(repo, root)} is missing. Build it with: ${command}`;
    case "differs":
      return `${relative(repo, root)} doesn't match ${pinPath}: its index has SHA-256 ${checked.sha256}, and the pin names ${checked.pinned}. Rebuild it with: ${command}`;
    default: {
      const unhandled: never = checked;
      return unhandled;
    }
  }
}

function inputProblem(input: GeneratedInput, roots: Roots): Promise<string | null> | string | null {
  const { repo, tool } = roots;
  switch (input) {
    case "bundle":
      return checkBundle(roots);
    case "ldraw":
      return checkLdraw(roots);
    case "ldraw-audit":
      return checkPresent(
        join(repo, ".cache", "ldraw-audit", "parts"),
        repo,
        RESTORE_COMMAND,
        "Restore",
      );
    case "shadow-library":
      return checkPinned(
        shadowLibraryPublication,
        join(tool, "dist", "shadow-library"),
        SHADOW_LIBRARY_PIN,
        (bytes) => decodeJsonFile(ShadowLibraryPin, bytes, SHADOW_LIBRARY_PIN),
        repo,
        SHADOW_LIBRARY_COMMAND,
      );
    case "shadow-source":
      return checkPresent(
        join(repo, ".cache", "ldcad-shadow-library"),
        repo,
        SHADOW_LIBRARY_COMMAND,
      );
    case "library-connectors-extractor":
      return checkPresent(
        join(repo, "target", "release", "library-connectors"),
        repo,
        EXTRACTOR_COMMAND,
      );
    default: {
      const unhandled: never = input;
      return unhandled;
    }
  }
}

export async function generatedInputProblems(
  inputs: ReadonlyArray<GeneratedInput>,
  repoRoot: string,
): Promise<ReadonlyArray<string>> {
  const roots = { repo: repoRoot, tool: join(repoRoot, "tools", "asset-pipeline") };
  const problems = await Promise.all(inputs.map((input) => inputProblem(input, roots)));
  return problems.filter((problem) => problem !== null);
}
