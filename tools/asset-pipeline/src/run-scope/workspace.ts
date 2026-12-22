import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface WorkspacePackage {
  readonly name: string;
  readonly directory: string;
  readonly dependencies: ReadonlyArray<string>;
}

interface PackageManifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

const WORKSPACE_FILE = "pnpm-workspace.yaml";
const WORKSPACE_ENTRY = /^\s*-\s*["']?([^"'\s]+)["']?\s*$/;
const DIRECTORY_GLOB_SUFFIX = "/*";
const MANIFEST = "package.json";

function workspaceGlobs(repoRoot: string): ReadonlyArray<string> {
  const globs = readFileSync(join(repoRoot, WORKSPACE_FILE), "utf8")
    .split("\n")
    .flatMap((line) => {
      const glob = WORKSPACE_ENTRY.exec(line)?.[1];
      return glob ? [glob] : [];
    });
  const unsupported = globs.filter((glob) => !glob.endsWith(DIRECTORY_GLOB_SUFFIX));
  if (globs.length === 0 || unsupported.length > 0) {
    throw new Error(
      `${WORKSPACE_FILE} must list package directories as <directory>/*; it lists ${globs.join(", ") || "none"}`,
    );
  }
  return globs;
}

export function workspacePackages(repoRoot: string): ReadonlyArray<WorkspacePackage> {
  return workspaceGlobs(repoRoot).flatMap((glob) => {
    const parent = glob.slice(0, -DIRECTORY_GLOB_SUFFIX.length);
    return readdirSync(join(repoRoot, parent), { withFileTypes: true }).flatMap((entry) => {
      const directory = `${parent}/${entry.name}`;
      const manifestPath = join(repoRoot, directory, MANIFEST);
      if (!entry.isDirectory() || !existsSync(manifestPath)) return [];
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
      if (!manifest.name) return [];
      return [
        { name: manifest.name, directory, dependencies: Object.keys(manifest.dependencies ?? {}) },
      ];
    });
  });
}
