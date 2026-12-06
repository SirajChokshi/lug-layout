import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const LEADING_PID = /^(\d+)-/u;
const PREFIX_SEPARATOR = "-";
const ASSEMBLING_INFIX = ".assembling-";
const REPLACED_SUFFIX = ".replaced";
const DIRECTORY_MODE = 0o755;
const MOVE_ATTEMPTS = 8;
const OCCUPIED_CODES: ReadonlySet<string> = new Set(["ENOTEMPTY", "EEXIST", "EPERM"]);

export function ownerPid(text: string): number | null {
  const pid = LEADING_PID.exec(text)?.[1];
  return pid === undefined ? null : Number(pid);
}

function running(pid: number): boolean {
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

function occupiedBy(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    OCCUPIED_CODES.has(error.code)
  );
}

async function moveInto(staging: string, out: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(staging, out);
      return;
    } catch (error) {
      if (!occupiedBy(error) || attempt === MOVE_ATTEMPTS) throw error;
      await rename(out, `${out}.${randomUUID()}${REPLACED_SUFFIX}`).catch(() => undefined);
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
