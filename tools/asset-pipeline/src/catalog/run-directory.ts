import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const LEADING_PID = /^(\d+)-/u;
const PREFIX_SEPARATOR = "-";
const ASSEMBLING_INFIX = ".assembling-";
const REPLACED_SUFFIX = ".replaced";
const DIRECTORY_MODE = 0o755;
const MOVE_ATTEMPTS = 8;
const OCCUPIED_CODES: ReadonlySet<string> = new Set(["ENOTEMPTY", "EEXIST", "EPERM"]);
const MOVED_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

export function ownerPid(text: string): number | null {
  const pid = LEADING_PID.exec(text)?.[1];
  return pid === undefined ? null : Number(pid);
}

export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export async function removeAbandoned(
  parent: string,
  ownerOf: (entry: string) => number | null,
): Promise<void> {
  const entries = await readdir(parent).catch(() => []);
  await Promise.all(
    entries.map(async (entry) => {
      const pid = ownerOf(entry);
      if (pid === null || running(pid)) return;
      await rm(join(parent, entry), { recursive: true, force: true });
    }),
  );
}

export async function withRunDirectory<T>(
  prefix: string,
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const parent = dirname(prefix);
  const name = basename(prefix);
  await mkdir(parent, { recursive: true });
  await removeAbandoned(parent, (entry) =>
    entry.startsWith(name) ? ownerPid(entry.slice(name.length)) : null,
  );
  if (name.endsWith(PREFIX_SEPARATOR)) {
    await rm(join(parent, name.slice(0, -PREFIX_SEPARATOR.length)), {
      recursive: true,
      force: true,
    });
  }
  const directory = await mkdtemp(`${prefix}${process.pid}${PREFIX_SEPARATOR}`);
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    codes.has(error.code)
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

type Occupant = "the same tree" | "another tree" | "moved away";

function occupantOf(out: string, staging: string): Occupant {
  try {
    return sameTree(staging, out) ? "the same tree" : "another tree";
  } catch (error) {
    if (hasCode(error, MOVED_CODES)) return "moved away";
    throw error;
  }
}

async function moveInto(staging: string, out: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(staging, out);
      return;
    } catch (error) {
      if (!hasCode(error, OCCUPIED_CODES) || attempt === MOVE_ATTEMPTS) throw error;
      const occupant = occupantOf(out, staging);
      if (occupant === "the same tree") return;
      if (occupant === "another tree") {
        await rename(out, `${out}.${randomUUID()}${REPLACED_SUFFIX}`).catch(() => undefined);
      }
    }
  }
}

export async function replaceDirectory<T>(
  out: string,
  fill: (staging: string) => Promise<T>,
): Promise<T> {
  const parent = dirname(out);
  const name = basename(out);
  const stagingPrefix = `${name}${ASSEMBLING_INFIX}`;
  await mkdir(parent, { recursive: true });
  await removeAbandoned(parent, (entry) =>
    entry.startsWith(stagingPrefix) ? ownerPid(entry.slice(stagingPrefix.length)) : null,
  );
  const staging = await mkdtemp(join(parent, `${stagingPrefix}${process.pid}${PREFIX_SEPARATOR}`));
  try {
    await chmod(staging, DIRECTORY_MODE);
    const filled = await fill(staging);
    await moveInto(staging, out);
    return filled;
  } finally {
    await rm(staging, { recursive: true, force: true });
    const replaced = (await readdir(parent)).filter(
      (entry) => entry.startsWith(`${name}.`) && entry.endsWith(REPLACED_SUFFIX),
    );
    await Promise.all(
      replaced.map((entry) => rm(join(parent, entry), { recursive: true, force: true })),
    );
  }
}
