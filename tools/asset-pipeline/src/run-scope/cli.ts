import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  ACTIONS_DIRECTORY,
  EVERY_JOB,
  WORKFLOW_FILE,
  runScope,
  scopeOutputs,
  type RunScope,
} from "./run-scope.ts";
import { workspacePackages } from "./workspace.ts";

const ACTION_FILE = "action.yml";
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

function localActions(): ReadonlyMap<string, string> {
  const directory = join(repoRoot, ACTIONS_DIRECTORY);
  return new Map(
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => [entry.name, readFileSync(join(directory, entry.name, ACTION_FILE), "utf8")]),
  );
}

interface RootManifest {
  readonly scripts?: Readonly<Record<string, string>>;
}

function rootScripts(): Readonly<Record<string, string>> {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as RootManifest;
  return manifest.scripts ?? {};
}

function scopeOf(files: string | undefined, workflowBefore: string | undefined): RunScope {
  if (files === undefined) return EVERY_JOB;
  return runScope({
    files: readFileSync(files, "utf8")
      .split("\n")
      .filter((file) => file !== ""),
    workflowBefore: workflowBefore === undefined ? null : readFileSync(workflowBefore, "utf8"),
    workflowAfter: readFileSync(join(repoRoot, WORKFLOW_FILE), "utf8"),
    actions: localActions(),
    packages: workspacePackages(repoRoot),
    rootScripts: rootScripts(),
  });
}

const { values } = parseArgs({
  options: {
    files: { type: "string" },
    "workflow-before": { type: "string" },
  },
});
process.stdout.write(`${scopeOutputs(scopeOf(values.files, values["workflow-before"]))}\n`);
