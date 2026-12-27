import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import measured from "../package-seconds.json" with { type: "json" };
import { output, REPO_ROOT } from "./git.ts";

interface DryRun {
  readonly tasks: ReadonlyArray<{
    readonly task: string;
    readonly package: string;
    readonly command: string;
  }>;
}

const NO_SCRIPT = "<NONEXISTENT>";

export function testedPackages(base: string): ReadonlyArray<string> {
  const plan = JSON.parse(
    output("pnpm", [
      "exec",
      "turbo",
      "run",
      "test",
      `--filter=...[${base}]`,
      `--filter=!${CLIENT_PACKAGE}`,
      "--dry=json",
    ]),
  ) as DryRun;
  return plan.tasks
    .filter(({ task, command }) => task === "test" && command !== NO_SCRIPT)
    .map((task) => task.package);
}

export interface WorkspacePackage {
  readonly name: string;
  readonly directory: string;
  readonly uses: ReadonlyArray<string>;
}

export interface Shard {
  readonly index: number;
  readonly count: number;
}

interface Manifest {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

const WORKSPACE_PARENTS = ["apps", "packages", "packages/workers", "tools"];
const SECONDS: Readonly<Record<string, number>> = measured;
const UNMEASURED_SECONDS = 2;
const SECONDS_A_SHARD = 75;
const MOST_SHARDS = 4;
const SHARD_FORMAT = /^([1-9]\d*)\/([1-9]\d*)$/;
const EVERY_PACKAGE_READS = /^[^/]+$|^crates\/[^/]+\/constants\.json$/;
export const CLIENT_PACKAGE = "@brr/client";

export function workspacePackages(): ReadonlyArray<WorkspacePackage> {
  return WORKSPACE_PARENTS.flatMap((parent) =>
    readdirSync(join(REPO_ROOT, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`)
      .filter((directory) => existsSync(join(REPO_ROOT, directory, "package.json")))
      .map((directory) => {
        const manifest = JSON.parse(
          readFileSync(join(REPO_ROOT, directory, "package.json"), "utf8"),
        ) as Manifest;
        const uses = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
          .filter(([, version]) => version.startsWith("workspace:"))
          .map(([name]) => name);
        return { name: manifest.name, directory, uses };
      }),
  );
}

export function reachedPackages(
  files: ReadonlyArray<string>,
  workspace: ReadonlyArray<WorkspacePackage>,
): ReadonlyArray<string> {
  if (files.some((file) => EVERY_PACKAGE_READS.test(file)))
    return workspace.map(({ name }) => name);
  const reached = new Set(
    workspace
      .filter(({ directory }) => files.some((file) => file.startsWith(`${directory}/`)))
      .map(({ name }) => name),
  );
  for (let before = -1; before !== reached.size;) {
    before = reached.size;
    for (const { name, uses } of workspace) {
      if (uses.some((used) => reached.has(used))) reached.add(name);
    }
  }
  return [...reached];
}

function secondsOf(name: string): number {
  return SECONDS[name] ?? UNMEASURED_SECONDS;
}

export function packageShards(
  files: ReadonlyArray<string>,
  workspace: ReadonlyArray<WorkspacePackage>,
): number {
  const seconds = reachedPackages(files, workspace)
    .filter((name) => name !== CLIENT_PACKAGE)
    .reduce((total, name) => total + secondsOf(name), 0);
  return Math.min(MOST_SHARDS, Math.max(1, Math.ceil(seconds / SECONDS_A_SHARD)));
}

export function shardFrom(value: string | undefined): Shard {
  if (value === undefined || value === "") return { index: 1, count: 1 };
  const [, index, count] = SHARD_FORMAT.exec(value) ?? [];
  if (index === undefined || count === undefined || Number(index) > Number(count)) {
    throw new Error(
      `TEST_SHARD is ${value}, not <index>/<count> with an index from 1 to the count`,
    );
  }
  return { index: Number(index), count: Number(count) };
}

export function packagesInShard(
  names: ReadonlyArray<string>,
  { index, count }: Shard,
): ReadonlyArray<string> {
  const shards = Array.from({ length: count }, () => ({ load: 0, names: [] as string[] }));
  const longestFirst = names.toSorted((a, b) => secondsOf(b) - secondsOf(a) || (a < b ? -1 : 1));
  for (const name of longestFirst) {
    const lightest = shards.reduce((least, shard) => (shard.load < least.load ? shard : least));
    lightest.load += secondsOf(name);
    lightest.names.push(name);
  }
  return shards[index - 1]?.names ?? [];
}
