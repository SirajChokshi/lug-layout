import { existsSync, readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const WORKSPACE_DIRS = ["packages", "packages/workers", "tools", "apps"];
const COMMAND_FILES = ["AGENTS.md", "apps/web/vercel-build.sh"];
const WORKFLOW_DIR = ".github/workflows";
const NODE_COMMAND = /\bnode((?:\s+--[\w-]+(?:=\S+)?)*)\s+([\w./-]+\.ts)\b/gu;
const TRANSFORMS_TYPES = "--experimental-transform-types";
const RUNTIME_IMPORT = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?(?:[^;]*?\sfrom\s+)?"([^"]+)"/gu;
const DYNAMIC_IMPORT = /\bimport\(\s*"([^"]+)"\s*\)/gu;
const MODULE_URL = /new URL\(\s*"([^"]+\.ts)"\s*,\s*import\.meta\.url\s*\)/gu;
const WORKSPACE_SPECIFIER = /^(@brr\/[^/]+)(\/.*)?$/u;
const TYPESCRIPT_FILE = /\.tsx?$/u;

interface WorkspacePackage {
  readonly dir: string;
  readonly exports: unknown;
}

export interface StripOnlyIssue {
  readonly file: string;
  readonly message: string;
}

export interface StripOnlyReport {
  readonly entries: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
  readonly issues: ReadonlyArray<StripOnlyIssue>;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageJsonPaths(root: string): string[] {
  const found = [join(root, "package.json")];
  for (const base of WORKSPACE_DIRS) {
    const dir = join(root, base);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const manifest = join(dir, name, "package.json");
      if (existsSync(manifest)) found.push(manifest);
    }
  }
  return found;
}

function workspacePackages(root: string): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();
  for (const manifest of packageJsonPaths(root)) {
    const json = readJson(manifest) as { name?: unknown; exports?: unknown };
    if (typeof json.name === "string") {
      packages.set(json.name, { dir: dirname(manifest), exports: json.exports });
    }
  }
  return packages;
}

function strippedNodeEntries(text: string, base: string): string[] {
  const entries: string[] = [];
  for (const [, flags = "", file = ""] of text.matchAll(NODE_COMMAND)) {
    if (!flags.includes(TRANSFORMS_TYPES)) entries.push(resolve(base, file));
  }
  return entries;
}

export function stripOnlyEntries(root: string): string[] {
  const entries = new Set<string>();
  for (const manifest of packageJsonPaths(root)) {
    const { scripts } = readJson(manifest) as { scripts?: Record<string, string> };
    for (const script of Object.values(scripts ?? {})) {
      for (const entry of strippedNodeEntries(script, dirname(manifest))) entries.add(entry);
    }
  }
  const workflows = join(root, WORKFLOW_DIR);
  const commandFiles = [
    ...COMMAND_FILES.map((file) => join(root, file)),
    ...(existsSync(workflows) ? readdirSync(workflows).map((file) => join(workflows, file)) : []),
  ];
  for (const file of commandFiles) {
    if (!existsSync(file)) continue;
    for (const entry of strippedNodeEntries(readFileSync(file, "utf8"), root)) entries.add(entry);
  }
  return [...entries].toSorted();
}

function exportTarget(exportsField: unknown, key: string): string | undefined {
  if (typeof exportsField === "string") return key === "." ? exportsField : undefined;
  if (exportsField === null || typeof exportsField !== "object") return undefined;
  const target: unknown = (exportsField as Record<string, unknown>)[key];
  if (typeof target === "string") return target;
  if (target === null || typeof target !== "object") return undefined;
  const conditions = target as Record<string, unknown>;
  const chosen = conditions["import"] ?? conditions["default"];
  return typeof chosen === "string" ? chosen : undefined;
}

function resolveImport(
  specifier: string,
  from: string,
  packages: ReadonlyMap<string, WorkspacePackage>,
): string | null {
  if (specifier.startsWith(".")) return resolve(dirname(from), specifier);
  const match = WORKSPACE_SPECIFIER.exec(specifier);
  if (!match) return null;
  const pkg = packages.get(match[1] ?? "");
  if (!pkg) return null;
  const key = match[2] ? `.${match[2]}` : ".";
  const target = exportTarget(pkg.exports, key);
  if (target === undefined) throw new Error(`${from} imports ${specifier}, which isn't exported`);
  return join(pkg.dir, target);
}

function runtimeImports(source: string): string[] {
  const specifiers: string[] = [];
  for (const [, , typeOnly, specifier = ""] of source.matchAll(RUNTIME_IMPORT)) {
    if (typeOnly === undefined) specifiers.push(specifier);
  }
  for (const [, specifier = ""] of source.matchAll(DYNAMIC_IMPORT)) specifiers.push(specifier);
  for (const [, specifier = ""] of source.matchAll(MODULE_URL)) specifiers.push(specifier);
  return specifiers;
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}

export function importGraph(root: string, entries: ReadonlyArray<string>): string[] {
  const packages = workspacePackages(root);
  const seen = new Set<string>();
  const queue = [...entries];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of runtimeImports(readFileSync(file, "utf8"))) {
      const target = resolveImport(specifier, file, packages);
      if (target !== null && TYPESCRIPT_FILE.test(target)) queue.push(target);
    }
  }
  return [...seen].toSorted();
}

export async function stripOnlyReport(
  root: string,
  entries: ReadonlyArray<string>,
  importable: (file: string) => boolean,
): Promise<StripOnlyReport> {
  const issues: StripOnlyIssue[] = [];
  const missing = entries.filter((entry) => !existsSync(entry));
  for (const entry of missing) {
    issues.push({ file: relative(root, entry), message: "is run with node but doesn't exist" });
  }
  const files = importGraph(
    root,
    entries.filter((entry) => existsSync(entry)),
  );
  for (const file of files) {
    try {
      stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" });
    } catch (error) {
      issues.push({ file: relative(root, file), message: firstLine(error) });
    }
  }
  for (const file of files.filter(importable)) {
    if (issues.some((issue) => issue.file === relative(root, file))) continue;
    try {
      await import(pathToFileURL(file).href);
    } catch (error) {
      issues.push({ file: relative(root, file), message: firstLine(error) });
    }
  }
  return {
    entries: entries.map((entry) => relative(root, entry)),
    files: files.map((file) => relative(root, file)),
    issues,
  };
}
