import type { ESTree, Options } from "@oxlint/plugins";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, posix, relative, sep } from "node:path";

const WORKSPACE_FILE = "pnpm-workspace.yaml";
const WORKSPACE_GLOB = /^\s*-\s*["']?([^"'*\s]+)\/\*["']?\s*$/;
const EXPLICIT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const IMPORT_NAMESPACE = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/g;
const IMPORT_LIST = /import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
const REEXPORT_LIST = /export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
const REEXPORT_ALL = /export\s+\*\s+from\s*["']([^"']+)["']/g;
const REEXPORT_NAMESPACE = /export\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/g;
const DECLARED_EXPORT =
  /export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|enum)\s+([A-Za-z_$][\w$]*)/g;
const LOCAL_EXPORT_LIST = /export\s+\{([^}]*)\}(?!\s*from)/g;
const REEXPORT_VALUE_LIST = /export\s+\{([^}]*)\}\s*from\s*["'][^"']+["']/g;
export const WHOLE_NAMESPACE = "*";
const MAX_REEXPORT_DEPTH = 8;

export class FileMemo<T> {
  readonly #entries = new Map<string, { readonly stamp: number; readonly value: T }>();
  readonly #read: (text: string, path: string) => T;

  constructor(read: (text: string, path: string) => T) {
    this.#read = read;
  }

  get(path: string): T | null {
    if (!existsSync(path)) return null;
    const stamp = statSync(path).mtimeMs;
    const known = this.#entries.get(path);
    if (known?.stamp === stamp) return known.value;
    const value = this.#read(readFileSync(path, "utf8"), path);
    this.#entries.set(path, { stamp, value });
    return value;
  }
}

export function stringOption(options: Readonly<Options>, key: string): string | null {
  const [first] = options;
  if (typeof first !== "object" || first === null || Array.isArray(first)) return null;
  const value = first[key];
  return typeof value === "string" ? value : null;
}

export function importedName(imported: ESTree.ModuleExportName): string {
  return imported.type === "Literal" ? imported.value : imported.name;
}

export function repoRootOf(file: string): string | null {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, WORKSPACE_FILE))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

export function repoPath(root: string, file: string): string {
  return relative(root, file).split(sep).join("/");
}

interface Reexport {
  readonly source: string;
  readonly name: string;
}

interface ModuleSource {
  readonly text: string;
  readonly declared: ReadonlySet<string>;
  readonly reexports: ReadonlyMap<string, Reexport>;
  readonly reexportsAll: ReadonlyArray<string>;
}

interface ListedName {
  readonly name: string;
  readonly exported: string;
  readonly typeOnly: boolean;
}

function listedNames(list: string): ReadonlyArray<ListedName> {
  return list.split(",").flatMap((item) => {
    const trimmed = item.trim();
    const typeOnly = /^type\s+/.test(trimmed);
    const [name = "", alias] = trimmed.replace(/^type\s+/, "").split(/\s+as\s+/);
    return name === "" ? [] : [{ name, exported: alias ?? name, typeOnly }];
  });
}

function moduleSourceOf(text: string): ModuleSource {
  const reexports = new Map<string, Reexport>();
  for (const [, list = "", source = ""] of text.matchAll(REEXPORT_LIST)) {
    for (const { name, exported } of listedNames(list)) reexports.set(exported, { source, name });
  }
  for (const [, exported = "", source = ""] of text.matchAll(REEXPORT_NAMESPACE)) {
    reexports.set(exported, { source, name: WHOLE_NAMESPACE });
  }
  const imported = new Map<string, Reexport>();
  for (const [, local = "", source = ""] of text.matchAll(IMPORT_NAMESPACE)) {
    imported.set(local, { source, name: WHOLE_NAMESPACE });
  }
  for (const [, list = "", source = ""] of text.matchAll(IMPORT_LIST)) {
    for (const { name, exported: local, typeOnly } of listedNames(list)) {
      if (!typeOnly) imported.set(local, { source, name });
    }
  }
  for (const [, list = ""] of text.matchAll(LOCAL_EXPORT_LIST)) {
    for (const { name: local, exported } of listedNames(list)) {
      const binding = imported.get(local);
      if (binding !== undefined && !reexports.has(exported)) reexports.set(exported, binding);
    }
  }
  const reexportsAll = [...text.matchAll(REEXPORT_ALL)].map(([, source = ""]) => source);
  const declared = new Set([...text.matchAll(DECLARED_EXPORT)].map(([, name = ""]) => name));
  return { text, declared, reexports, reexportsAll };
}

const moduleSources = new FileMemo(moduleSourceOf);

interface Manifest {
  readonly dir: string;
  readonly json: Readonly<Record<string, unknown>>;
}

export type Resolution =
  | { readonly kind: "modules"; readonly modules: ReadonlyArray<string> }
  | { readonly kind: "builtin"; readonly name: string }
  | { readonly kind: "external"; readonly name: string }
  | { readonly kind: "unresolved" };

const UNRESOLVED: Resolution = { kind: "unresolved" };
const NODE_SCHEME = "node:";
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const QUERY = /\?.*$/;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
const LOCKFILE = "pnpm-lock.yaml";
const LOCAL_RESOLUTION = /^(?:link|file):(.+)$/;
const PEER_SUFFIX = /\(.*$/;
const PATCHED_RESOLUTION = /\(patch_hash=/;
const DEPENDENCY_GROUPS: ReadonlySet<string> = new Set([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
]);
const REGISTRY_RESOLUTION = /^\{integrity: [^,}]+\}$/;
const TYPESCRIPT_FOR_JAVASCRIPT: ReadonlyArray<readonly [string, string]> = [
  [".js", ".ts"],
  [".jsx", ".tsx"],
  [".mjs", ".mts"],
  [".cjs", ".cts"],
];
const DECLARATION_SCRIPTS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  [".d.ts", [".js", ".jsx"]],
  [".d.mts", [".mjs"]],
  [".d.cts", [".cjs"]],
];
const BUILTINS: ReadonlySet<string> = new Set(builtinModules);

const manifests = new FileMemo((text, path): Manifest => {
  const json: unknown = JSON.parse(text);
  return {
    dir: dirname(path),
    json: typeof json === "object" && json !== null ? Object.fromEntries(Object.entries(json)) : {},
  };
});

interface Lockfile {
  readonly importers: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly registryPackages: ReadonlySet<string>;
}

function unquoted(text: string): string {
  const trimmed = text.trim();
  return /^(['"]).*\1$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

function lockfileOf(text: string): Lockfile {
  const importers = new Map<string, Map<string, string>>();
  const registryPackages = new Set<string>();
  let section = "";
  let importer = "";
  let group = "";
  let dependency = "";
  let lockedPackage = "";
  for (const line of text.split("\n")) {
    const indent = line.length - line.trimStart().length;
    const content = line.trim();
    if (content === "") continue;
    const field = content.match(/^([^:]+):\s*(.*)$/);
    if (indent === 0) {
      section = content.replace(/:$/, "");
    } else if (section === "importers" && indent === 2) {
      importer = unquoted(content.replace(/:$/, ""));
      importers.set(importer, new Map());
    } else if (section === "importers" && indent === 4) {
      group = content.replace(/:$/, "");
    } else if (section === "importers" && indent === 6) {
      dependency = DEPENDENCY_GROUPS.has(group) ? unquoted(content.replace(/:$/, "")) : "";
    } else if (
      section === "importers" &&
      indent === 8 &&
      dependency !== "" &&
      field?.[1] === "version"
    ) {
      importers.get(importer)?.set(dependency, unquoted(field[2] ?? ""));
    } else if (section === "packages" && indent === 2) {
      lockedPackage = unquoted(content.replace(/:$/, ""));
    } else if (section === "packages" && indent === 4 && field?.[1] === "resolution") {
      if (REGISTRY_RESOLUTION.test(field[2] ?? "")) registryPackages.add(lockedPackage);
    }
  }
  return { importers, registryPackages };
}

const lockfiles = new FileMemo(lockfileOf);

function lockedDependency(root: string, from: string, name: string, subpath: string): Resolution {
  const manifest = nearestManifest(root, from);
  const lockfile = lockfiles.get(join(root, LOCKFILE));
  if (manifest === null || lockfile === null) return UNRESOLVED;
  const importer = manifest.dir === "" ? "." : manifest.dir;
  const version = lockfile.importers.get(importer)?.get(name);
  if (version === undefined) return UNRESOLVED;
  const local = LOCAL_RESOLUTION.exec(version)?.[1];
  if (local !== undefined) {
    const dir = posix.normalize(posix.join(manifest.dir, local));
    const localManifest = manifests.get(join(root, dir, "package.json"));
    return filesIn(root, dir, exportTargets(localManifest?.json["exports"], subpath));
  }
  if (PATCHED_RESOLUTION.test(version)) return UNRESOLVED;
  const exact = version.replace(PEER_SUFFIX, "");
  return lockfile.registryPackages.has(`${name}@${exact}`)
    ? { kind: "external", name }
    : UNRESOLVED;
}

function workspacePackages(root: string): ReadonlyMap<string, string> {
  const text = readFileSync(join(root, WORKSPACE_FILE), "utf8");
  const packages = new Map<string, string>();
  for (const line of text.split("\n")) {
    const parent = WORKSPACE_GLOB.exec(line)?.[1];
    if (parent === undefined || !existsSync(join(root, parent))) continue;
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = `${parent}/${entry.name}`;
      const manifest = manifests.get(join(root, dir, "package.json"));
      const name = manifest?.json["name"];
      if (typeof name === "string") packages.set(name, dir);
    }
  }
  return packages;
}

const workspaces = new Map<string, ReadonlyMap<string, string>>();

function workspaceOf(root: string): ReadonlyMap<string, string> {
  const known = workspaces.get(root);
  if (known !== undefined) return known;
  const made = workspacePackages(root);
  workspaces.set(root, made);
  return made;
}

function isFile(root: string, path: string): boolean {
  const absolute = join(root, path);
  return existsSync(absolute) && statSync(absolute).isFile();
}

function declaredScripts(root: string, path: string): ReadonlyArray<string> | null {
  const declaration = DECLARATION_SCRIPTS.find(([extension]) => path.endsWith(extension));
  if (declaration === undefined) return null;
  const [extension, scripts] = declaration;
  const stem = path.slice(0, -extension.length);
  const found = scripts
    .map((script) => `${stem}${script}`)
    .filter((script) => isFile(root, script));
  return found.length > 0 ? found : [];
}

function resolveFile(root: string, path: string): ReadonlyArray<string> | null {
  const typed = TYPESCRIPT_FOR_JAVASCRIPT.find(([script]) => path.endsWith(script));
  const candidates = [
    path,
    ...(typed === undefined ? [] : [`${path.slice(0, -typed[0].length)}${typed[1]}`]),
    ...EXPLICIT_EXTENSIONS.map((extension) => `${path}${extension}`),
    ...DECLARATION_SCRIPTS.map(([extension]) => `${path}${extension}`),
    ...EXPLICIT_EXTENSIONS.map((extension) => `${path}/index${extension}`),
    ...DECLARATION_SCRIPTS.map(([extension]) => `${path}/index${extension}`),
  ];
  const found = candidates.find((candidate) => isFile(root, candidate));
  if (found === undefined) return null;
  const scripts = declaredScripts(root, found);
  if (scripts === null) return [found];
  return scripts.length > 0 ? scripts : null;
}

function nearestManifest(root: string, from: string): Manifest | null {
  for (let dir = posix.dirname(from); ; dir = posix.dirname(dir)) {
    const manifest = manifests.get(join(root, dir, "package.json"));
    if (manifest !== null) return { dir: repoPath(root, manifest.dir), json: manifest.json };
    if (dir === "." || dir === "/" || dir === "") return null;
  }
}

function targetsOf(value: unknown): ReadonlyArray<string> | null {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    const targets = value.map(targetsOf);
    return targets.every((target) => target !== null) ? targets.flat() : null;
  }
  if (typeof value !== "object" || value === null) return null;
  const targets = Object.values(value).map(targetsOf);
  return targets.length > 0 && targets.every((target) => target !== null) ? targets.flat() : null;
}

function subpathTargets(map: unknown, key: string): ReadonlyArray<string> | null {
  if (typeof map !== "object" || map === null || Array.isArray(map)) return null;
  const entries = Object.entries(map);
  const exact = entries.find(([pattern]) => pattern === key);
  if (exact !== undefined) return targetsOf(exact[1]);
  for (const [pattern, value] of entries) {
    const [prefix, suffix, ...more] = pattern.split("*");
    if (prefix === undefined || suffix === undefined || more.length > 0) continue;
    if (!key.startsWith(prefix) || !key.endsWith(suffix) || key.length < pattern.length - 1)
      continue;
    const captured = key.slice(prefix.length, key.length - suffix.length);
    return targetsOf(value)?.map((target) => target.replaceAll("*", captured)) ?? null;
  }
  return null;
}

function exportTargets(exportsField: unknown, subpath: string): ReadonlyArray<string> | null {
  if (typeof exportsField === "string" || Array.isArray(exportsField)) {
    return subpath === "." ? targetsOf(exportsField) : null;
  }
  if (typeof exportsField !== "object" || exportsField === null) return null;
  const keys = Object.keys(exportsField);
  if (keys.length > 0 && keys.every((key) => !key.startsWith("."))) {
    return subpath === "." ? targetsOf(exportsField) : null;
  }
  return subpathTargets(exportsField, subpath);
}

function filesIn(root: string, dir: string, targets: ReadonlyArray<string> | null): Resolution {
  if (targets === null || targets.length === 0) return UNRESOLVED;
  const modules: Array<string> = [];
  for (const target of targets) {
    if (!target.startsWith("./")) return UNRESOLVED;
    const files = resolveFile(root, posix.normalize(posix.join(dir, target)));
    if (files === null) return UNRESOLVED;
    modules.push(...files);
  }
  return { kind: "modules", modules };
}

function packageName(specifier: string): string {
  const [first = "", second = ""] = specifier.split("/");
  return first.startsWith("@") ? `${first}/${second}` : first;
}

export function resolveSpecifier(root: string, from: string, specifier: string): Resolution {
  if (specifier.startsWith(NODE_SCHEME)) {
    return { kind: "builtin", name: specifier.slice(NODE_SCHEME.length) };
  }
  if (URL_SCHEME.test(specifier)) return UNRESOLVED;
  const bare = specifier.replace(QUERY, "");
  if (bare.startsWith("#")) {
    const manifest = nearestManifest(root, from);
    if (manifest === null) return UNRESOLVED;
    return filesIn(root, manifest.dir, subpathTargets(manifest.json["imports"], bare));
  }
  if (bare.startsWith(".")) {
    const files = resolveFile(root, posix.normalize(posix.join(posix.dirname(from), bare)));
    return files === null ? UNRESOLVED : { kind: "modules", modules: files };
  }
  if (bare.startsWith("/") || bare === "") return UNRESOLVED;
  if (BUILTINS.has(bare)) return { kind: "builtin", name: bare };
  const name = packageName(bare);
  const workspaceDir = workspaceOf(root).get(name);
  if (workspaceDir !== undefined) {
    const manifest = manifests.get(join(root, workspaceDir, "package.json"));
    const subpath = bare === name ? "." : `.${bare.slice(name.length)}`;
    return filesIn(root, workspaceDir, exportTargets(manifest?.json["exports"], subpath));
  }
  return lockedDependency(root, from, name, bare === name ? "." : `.${bare.slice(name.length)}`);
}

export function resolveModule(root: string, from: string, specifier: string): string | null {
  const resolution = resolveSpecifier(root, from, specifier);
  if (resolution.kind !== "modules") return null;
  return resolution.modules.find((module) => SCRIPT_FILE.test(module)) ?? null;
}

export interface Definition {
  readonly module: string;
  readonly name: string;
}

export function definitionOf(root: string, module: string, name: string): Definition {
  return definedIn(root, module, name, 0) ?? { module, name };
}

export function definingModule(root: string, module: string, name: string): string {
  return definitionOf(root, module, name).module;
}

export function namespaceOf(root: string, module: string, name: string): string | null {
  const definition = definedIn(root, module, name, 0);
  return definition?.name === WHOLE_NAMESPACE ? definition.module : null;
}

function definedIn(root: string, module: string, name: string, depth: number): Definition | null {
  const source = moduleSources.get(join(root, module));
  if (source === null || depth > MAX_REEXPORT_DEPTH) return null;
  if (source.declared.has(name)) return { module, name };
  const reexport = source.reexports.get(name);
  if (reexport !== undefined) {
    const target = resolveModule(root, module, reexport.source);
    if (target === null) return null;
    if (reexport.name === WHOLE_NAMESPACE) return { module: target, name: WHOLE_NAMESPACE };
    return (
      definedIn(root, target, reexport.name, depth + 1) ?? { module: target, name: reexport.name }
    );
  }
  for (const reexported of source.reexportsAll) {
    const target = resolveModule(root, module, reexported);
    const found = target === null ? null : definedIn(root, target, name, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

export function exportedNames(root: string, module: string): ReadonlySet<string> {
  const names = new Set<string>();
  const visited = new Set<string>();
  const collect = (path: string, depth: number): void => {
    if (visited.has(path) || depth > MAX_REEXPORT_DEPTH) return;
    visited.add(path);
    const source = moduleSources.get(join(root, path));
    if (source === null) return;
    for (const name of source.declared) names.add(name);
    for (const [, list = ""] of source.text.matchAll(LOCAL_EXPORT_LIST)) {
      for (const { exported, typeOnly } of listedNames(list)) if (!typeOnly) names.add(exported);
    }
    for (const [, list = ""] of source.text.matchAll(REEXPORT_VALUE_LIST)) {
      for (const { exported, typeOnly } of listedNames(list)) if (!typeOnly) names.add(exported);
    }
    for (const [, exported = ""] of source.text.matchAll(REEXPORT_NAMESPACE)) names.add(exported);
    for (const reexported of source.reexportsAll) {
      const target = resolveModule(root, path, reexported);
      if (target !== null) collect(target, depth + 1);
    }
  };
  collect(module, 0);
  return names;
}
