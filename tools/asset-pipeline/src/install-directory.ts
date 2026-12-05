import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { stagedOwner, stagedPath } from "./staging.ts";

const OCCUPIED: ReadonlySet<unknown> = new Set(["ENOTEMPTY", "EEXIST", "ENOTDIR"]);
const MOVED_AWAY: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR"]);

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

async function inode(path: string): Promise<number | undefined> {
  return lstat(path).then(
    ({ ino }) => ino,
    () => undefined,
  );
}

function sameTree(left: string, right: string): boolean {
  const [a, b] = [lstatSync(left), lstatSync(right)];
  if (a.isFile() && b.isFile()) {
    return a.size === b.size && readFileSync(left).equals(readFileSync(right));
  }
  if (!a.isDirectory() || !b.isDirectory()) return false;
  const names = readdirSync(left).toSorted();
  if (names.join("\0") !== readdirSync(right).toSorted().join("\0")) return false;
  return names.every((name) => sameTree(join(left, name), join(right, name)));
}

function sameTreeUnlessMoved(staged: string, target: string): boolean | undefined {
  try {
    return sameTree(staged, target);
  } catch (error) {
    if (MOVED_AWAY.has(errorCode(error))) return undefined;
    throw error;
  }
}

async function removeAbandoned(target: string): Promise<void> {
  const parent = dirname(target);
  for (const entry of await readdir(parent)) {
    const owner = stagedOwner(entry);
    if (owner?.target === basename(target) && !owner.running) {
      await rm(join(parent, entry), { recursive: true, force: true });
    }
  }
}

async function install(staged: string, target: string): Promise<void> {
  for (;;) {
    try {
      await rename(staged, target);
      return;
    } catch (error) {
      if (!OCCUPIED.has(errorCode(error))) throw error;
    }
    const occupant = await inode(target);
    if (occupant === undefined) continue;
    const same = sameTreeUnlessMoved(staged, target);
    if (same === undefined || (await inode(target)) !== occupant) continue;
    if (same) {
      await rm(staged, { recursive: true, force: true });
      return;
    }
    const retired = stagedPath(target, "retired");
    try {
      await rename(target, retired);
    } catch (error) {
      if (MOVED_AWAY.has(errorCode(error))) continue;
      throw error;
    }
    if ((await inode(retired)) === occupant) {
      await rm(retired, { recursive: true, force: true });
    } else {
      await rename(retired, target).catch(() => rm(retired, { recursive: true, force: true }));
    }
  }
}

export async function publishDirectory<T>(
  target: string,
  build: (staging: string) => Promise<T>,
): Promise<T> {
  await mkdir(dirname(target), { recursive: true });
  await removeAbandoned(target);
  const staging = stagedPath(target, "staging");
  await mkdir(staging);
  try {
    const built = await build(staging);
    await install(staging, target);
    return built;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
