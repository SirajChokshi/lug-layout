import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ACTIONS_DIRECTORY, WORKFLOW_FILE, type ChangedRun } from "./run-scope.ts";
import { workspacePackages } from "./workspace.ts";

export type RepositoryInputs = Omit<ChangedRun, "files" | "workflowBefore">;

interface RootManifest {
  readonly scripts?: Readonly<Record<string, string>>;
}

const ACTION_FILE = "action.yml";
const ROOT_MANIFEST = "package.json";

function localActions(repoRoot: string): ReadonlyMap<string, string> {
  const directory = join(repoRoot, ACTIONS_DIRECTORY);
  return new Map(
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => [entry.name, readFileSync(join(directory, entry.name, ACTION_FILE), "utf8")]),
  );
}

function rootScripts(repoRoot: string): Readonly<Record<string, string>> {
  const manifest = JSON.parse(readFileSync(join(repoRoot, ROOT_MANIFEST), "utf8")) as RootManifest;
  return manifest.scripts ?? {};
}

export function repositoryInputs(repoRoot: string): RepositoryInputs {
  return {
    workflowAfter: readFileSync(join(repoRoot, WORKFLOW_FILE), "utf8"),
    actions: localActions(repoRoot),
    packages: workspacePackages(repoRoot),
    rootScripts: rootScripts(repoRoot),
  };
}
