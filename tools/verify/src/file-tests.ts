import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";
import { argv, env, stdout } from "node:process";
import { pathToFileURL } from "node:url";
import { filesChanged, output, REPO_ROOT } from "./git.ts";
import {
  CLIENT_PACKAGE,
  packagesInShard,
  shardFrom,
  testedPackages,
  workspacePackages,
  type WorkspacePackage,
} from "./packages.ts";

export interface FileTests {
  readonly package: string;
  readonly directory: string;
  readonly tests: ReadonlyArray<string>;
  readonly buildsTrackGeometry: boolean;
}

interface Manifest {
  readonly name?: string;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly exports?: unknown;
}

interface Source {
  readonly imports: ReadonlyArray<string>;
  readonly reads: ReadonlyArray<string>;
}

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST = /\/src\/.*\.test\.ts$/;
const LITERAL = /"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`((?:\\.|[^`\\])*)`/g;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;
const TYPE_IMPORT =
  /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|[\w*]+(?:\s+as\s+\w+)?)\s+from\s*["'][^"'\n]+["']/g;
const SEGMENTS = /(["'])([^"'\n]+)\1(?:\s*,\s*(["'])([^"'\n]+)\3)+/g;
const SEGMENT = /(["'])([^"'\n]+)\1/g;
const PATH_DIRECTORY = /\b(?:join|resolve)\s*\(\s*[\w.]+\s*,\s*(["'])([\w-]+)\1\s*\)/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.tsx"];
const CI_DIRECTORY = ".github/";
const NATIVE_TRACK = "tools/asset-pipeline/src/track/native-track.ts";
const BUNDLE_INCREMENTAL = "tools/asset-pipeline/src/bundle-incremental.ts";

function isCiFile(file: string): boolean {
  return file.startsWith(CI_DIRECTORY);
}

function under(file: string, path: string): boolean {
  return file === path || file.startsWith(`${path}/`);
}

function ownerOf(
  file: string,
  workspace: ReadonlyArray<WorkspacePackage>,
): WorkspacePackage | undefined {
  let owner: WorkspacePackage | undefined;
  for (const candidate of workspace) {
    if (
      file.startsWith(`${candidate.directory}/`) &&
      (owner === undefined || candidate.directory.length > owner.directory.length)
    ) {
      owner = candidate;
    }
  }
  return owner;
}

function exportTargets(value: unknown): ReadonlyArray<string> {
  if (typeof value === "string") return [value];
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(exportTargets);
  }
  return [];
}

function exportTarget(exports: unknown, subpath: string): ReadonlyArray<string> {
  if (typeof exports !== "object" || exports === null) {
    return subpath === "." ? exportTargets(exports) : [];
  }
  const entries = Object.entries(exports);
  if (!entries.some(([key]) => key === "." || key.startsWith("./"))) {
    return subpath === "." ? exportTargets(exports) : [];
  }
  return exportTargets(entries.find(([key]) => key === subpath)?.[1]);
}

export function fileTests(
  changed: ReadonlyArray<string>,
  root = REPO_ROOT,
  workspace: ReadonlyArray<WorkspacePackage> = workspacePackages(),
): ReadonlyArray<FileTests> {
  if (changed.length === 0) return [];
  const tracked = output("git", ["ls-files", "-z", "--cached"], root).split("\0").filter(Boolean);
  const sources = new Map<string, string>();
  for (const file of tracked) {
    if (SOURCE.test(file) && (ownerOf(file, workspace) !== undefined || isCiFile(file))) {
      const path = join(root, file);
      if (existsSync(path)) sources.set(file, readFileSync(path, "utf8"));
    }
  }

  const manifests = new Map<string, { directory: string; manifest: Manifest }>();
  for (const { name, directory } of workspace) {
    manifests.set(name, {
      directory,
      manifest: JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8")) as Manifest,
    });
  }

  function importPaths(file: string, specifier: string): ReadonlyArray<string> {
    const clean = specifier.split("?")[0] ?? specifier;
    if (clean.startsWith("./") || clean.startsWith("../")) {
      return [posix.join(posix.dirname(file), clean)];
    }
    const parts = clean.split("/");
    const length = clean.startsWith("@") ? 2 : 1;
    const entry = manifests.get(parts.slice(0, length).join("/"));
    if (entry === undefined) return [];
    const rest = parts.slice(length).join("/");
    return exportTarget(entry.manifest.exports, rest === "" ? "." : `./${rest}`).map((target) =>
      posix.join(entry.directory, target),
    );
  }

  function resolve(path: string): string | undefined {
    const normalized = posix.normalize(path);
    for (const extension of EXTENSIONS) {
      if (sources.has(`${normalized}${extension}`)) return `${normalized}${extension}`;
    }
    const typescript = normalized.replace(/\.js$/, ".ts");
    return sources.has(typescript) ? typescript : undefined;
  }

  const wanted = new Map<string, Set<string>>();
  for (const file of changed) {
    for (let path = file; path !== "." && path !== ""; path = posix.dirname(path)) {
      const set = wanted.get(path) ?? new Set<string>();
      set.add(file);
      wanted.set(path, set);
    }
  }
  const changedFiles = new Set(changed);

  function isModuleImport(file: string, specifier: string): boolean {
    if (/\?(?:raw|url)\b/.test(specifier)) return false;
    const paths = importPaths(file, specifier);
    if (paths.some((path) => resolve(path) !== undefined)) return true;
    const clean = specifier.split("?")[0] ?? specifier;
    return SOURCE.test(clean) || (paths.length > 0 && posix.extname(clean) === "");
  }

  function references(file: string, text: string): ReadonlyArray<string> {
    const values: string[] = [];
    const directories: string[] = [];
    const ranges: Array<readonly [number, number]> = [];
    const found = new Set<string>();

    for (const match of text.matchAll(IMPORT)) {
      const specifier = match[1] ?? "";
      const end = match.index + match[0].length;
      ranges.push([end - specifier.length - 2, end]);
      if (!isModuleImport(file, specifier)) {
        for (const path of importPaths(file, specifier)) {
          if (changedFiles.has(path)) found.add(path);
        }
      }
    }

    for (const match of text.matchAll(SEGMENTS)) {
      const before = text.slice(Math.max(0, match.index - 200), match.index);
      if (/(?:\bjoin|\bresolve)\s*\([^()]*$/.test(before)) {
        values.push([...match[0].matchAll(SEGMENT)].map((segment) => segment[2] ?? "").join("/"));
        ranges.push([match.index, match.index + match[0].length]);
      }
    }
    for (const match of text.matchAll(PATH_DIRECTORY)) {
      directories.push(match[2] ?? "");
    }
    for (const match of text.matchAll(LITERAL)) {
      if (ranges.some(([start, end]) => match.index >= start && match.index < end)) continue;
      const value = match[1] ?? match[2] ?? match[3] ?? "";
      if (value !== "" && value.length <= 300 && !/\s|:\/\//.test(value)) values.push(value);
    }

    for (const directory of directories) {
      for (const read of wanted.get(directory) ?? []) found.add(read);
    }
    for (const value of values) {
      if (value.split("/").every((part) => part === "" || part === "." || part === "..")) continue;
      const candidates: string[] = [];
      if (value.startsWith("./") || value.startsWith("../")) {
        candidates.push(posix.normalize(posix.join(posix.dirname(file), value)));
        if (value.startsWith("./")) candidates.push(value.slice(2));
      } else {
        candidates.push(value);
      }
      for (let candidate of candidates) {
        const dynamic = candidate.search(/\$\{|\*/);
        if (dynamic >= 0) {
          const prefix = candidate.slice(0, dynamic);
          candidate = prefix.slice(0, prefix.lastIndexOf("/"));
        }
        candidate = candidate.replace(/\/+$/, "");
        if (candidate === "" || !wanted.has(candidate)) continue;
        if (
          !candidate.includes("/") &&
          !candidate.startsWith(".") &&
          !changedFiles.has(candidate)
        ) {
          continue;
        }
        for (const read of wanted.get(candidate) ?? []) found.add(read);
      }
    }
    return [...found];
  }

  const graph = new Map<string, Source>();
  const reverse = new Map<string, string[]>();
  for (const [file, text] of sources) {
    const imports = [...text.replace(TYPE_IMPORT, "").matchAll(IMPORT)].flatMap((match) =>
      importPaths(file, match[1] ?? "").flatMap((path) => {
        const found = resolve(path);
        return found === undefined ? [] : [found];
      }),
    );
    graph.set(file, { imports, reads: references(file, text) });
    for (const dependency of imports) {
      const users = reverse.get(dependency);
      if (users === undefined) reverse.set(dependency, [file]);
      else users.push(file);
    }
  }

  function dependents(seeds: Iterable<string>): Set<string> {
    const seen = new Set(seeds);
    const pending = [...seen];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const user of reverse.get(next) ?? []) {
        if (!seen.has(user)) {
          seen.add(user);
          pending.push(user);
        }
      }
    }
    return seen;
  }

  const readers = [...graph].filter(([, source]) => source.reads.length > 0);
  const native = dependents([NATIVE_TRACK, BUNDLE_INCREMENTAL]);
  const testsByOwner = new Map<string, string[]>();
  for (const file of dependents(readers.map(([reader]) => reader))) {
    if (!TEST.test(file)) continue;
    const owner = ownerOf(file, workspace);
    if (owner === undefined) continue;
    if (manifests.get(owner.name)?.manifest.scripts?.["test"] === undefined) continue;
    const list = testsByOwner.get(owner.name);
    if (list === undefined) testsByOwner.set(owner.name, [file]);
    else list.push(file);
  }

  return workspace.flatMap(({ name, directory }) => {
    const candidates = testsByOwner.get(name);
    if (candidates === undefined) return [];
    const internal = changed.filter((file) => under(file, directory));
    const affected =
      internal.length === 0
        ? new Set(candidates)
        : dependents(
            readers
              .filter(([, source]) => source.reads.some((read) => !under(read, directory)))
              .map(([file]) => file),
          );
    const tests = candidates.filter((file) => affected.has(file)).toSorted();
    return tests.length === 0
      ? []
      : [
          {
            package: name,
            directory,
            tests,
            buildsTrackGeometry: tests.some((t) => native.has(t)),
          },
        ];
  });
}

const cache = new WeakMap<ReadonlyArray<string>, Map<string, ReadonlyArray<FileTests>>>();

export type FileTestGroup = "ci" | "packages" | "client";

export function selectedFileTests(
  files: ReadonlyArray<string>,
  group: FileTestGroup,
): ReadonlyArray<FileTests> {
  let groups = cache.get(files);
  if (groups === undefined) {
    groups = new Map();
    cache.set(files, groups);
  }
  const key = group === "ci" ? "ci" : "landing";
  let result = groups.get(key);
  if (result === undefined) {
    result = fileTests(files.filter((file) => isCiFile(file) === (group === "ci")));
    groups.set(key, result);
  }
  switch (group) {
    case "ci":
      return result;
    case "packages":
      return result.filter(({ package: name }) => name !== CLIENT_PACKAGE);
    case "client":
      return result.filter(({ package: name }) => name === CLIENT_PACKAGE);
    default: {
      const exhaustive: never = group;
      throw new Error(`unknown file test group ${String(exhaustive)}`);
    }
  }
}

interface ListedTest {
  readonly file: string;
}

function clientTestsThroughImports(
  base: string,
  cwd: string,
  unsharded: NodeJS.ProcessEnv,
): ReadonlySet<string> {
  const temporary = mkdtempSync(join(tmpdir(), "client-file-tests-"));
  try {
    const report = join(temporary, "tests.json");
    const result = spawnSync(
      join(cwd, "node_modules", ".bin", "vitest"),
      ["list", "--filesOnly", `--changed=${base}`, `--json=${report}`],
      { cwd, env: unsharded, stdio: ["ignore", "inherit", "inherit"] },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) {
      throw new Error(`listing client tests changed since ${base} exited with ${result.status}`);
    }
    const listed = JSON.parse(readFileSync(report, "utf8")) as ReadonlyArray<ListedTest>;
    return new Set(listed.map(({ file }) => relative(REPO_ROOT, file)));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function needsGeneratedInputs(directory: string): boolean {
  const config = join(REPO_ROOT, directory, "vitest.config.ts");
  return (
    existsSync(config) &&
    /\b(?:GENERATED_INPUTS_CHECK|checkedNodePreset)\b/.test(readFileSync(config, "utf8"))
  );
}

function runGroup(group: FileTestGroup, base: string, skip: string | undefined): void {
  const { TEST_SHARD: dealt, ...unsharded } = env;
  const shard = shardFrom(dealt);
  if (group === "ci" && shard.index !== 1) return;
  const covered = new Set(
    skip === "--skip-tested-packages" && group === "packages" ? testedPackages(base) : [],
  );
  const selected = selectedFileTests(filesChanged(base, "HEAD"), group).filter(
    ({ package: name }) => !covered.has(name),
  );
  const mine =
    group === "packages"
      ? new Set(
          packagesInShard(
            selected.map(({ package: name }) => name),
            shard,
          ),
        )
      : undefined;

  if (group === "ci" && selected.some(({ directory }) => needsGeneratedInputs(directory))) {
    const build = spawnSync(
      "pnpm",
      [
        "turbo",
        "run",
        "build",
        "shadow-library:check",
        "library-connectors:records",
        "library-connectors:extractor",
        "--filter=@brr/asset-pipeline",
      ],
      { cwd: REPO_ROOT, env: unsharded, stdio: "inherit" },
    );
    if (build.error !== undefined) throw build.error;
    if (build.status !== 0) {
      process.exitCode = build.status ?? 1;
      return;
    }
  }

  if (group === "ci" && selected.length > 0) {
    const toolchain = spawnSync("rustc", ["-vV"], { cwd: REPO_ROOT, stdio: "inherit" });
    if (toolchain.error !== undefined) throw toolchain.error;
    if (toolchain.status !== 0) {
      process.exitCode = toolchain.status ?? 1;
      return;
    }
  }

  for (const { package: name, directory, tests, buildsTrackGeometry } of selected) {
    if (mine !== undefined && !mine.has(name)) continue;
    const cwd = join(REPO_ROOT, directory);
    const already =
      group === "client" && skip === "--skip-changed-client-tests"
        ? clientTestsThroughImports(base, cwd, unsharded)
        : new Set<string>();
    const remaining = tests.filter((test) => !already.has(test));
    if (remaining.length === 0) continue;
    stdout.write(`${name}: ${remaining.join(" ")}\n`);
    const sharded = group === "client" && shard.count > 1;
    const result = spawnSync(
      join(cwd, "node_modules", ".bin", "vitest"),
      [
        "run",
        ...(sharded ? ["--passWithNoTests"] : []),
        ...remaining.map((test) => join(REPO_ROOT, test)),
      ],
      {
        cwd,
        env: sharded
          ? env
          : {
              ...unsharded,
              ...(group === "ci" && !buildsTrackGeometry ? { SKIP_TRACK_GEOMETRY_BUILD: "1" } : {}),
            },
        stdio: "inherit",
      },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) process.exitCode = 1;
  }
}

if (argv[1] !== undefined && pathToFileURL(argv[1]).href === import.meta.url) {
  const [group, base, skip] = argv.slice(2);
  if ((group !== "ci" && group !== "packages" && group !== "client") || base === undefined) {
    throw new Error(
      "usage: file-tests.ts ci|packages|client <base commit> [--skip-tested-packages|--skip-changed-client-tests]",
    );
  }
  runGroup(group, base, skip);
}
