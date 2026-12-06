import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const LEADING_PID = /^(\d+)-/u;
const PREFIX_SEPARATOR = "-";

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
