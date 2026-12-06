import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ownerPid, running } from "./catalog/run-directory.ts";

const WRITING_INFIX = ".writing-";

export function beingWritten(name: string): boolean {
  const at = name.lastIndexOf(WRITING_INFIX);
  if (at < 0) return false;
  const pid = ownerPid(name.slice(at + WRITING_INFIX.length));
  return pid !== null && running(pid);
}

export async function writeFileAtomically(
  target: string,
  contents: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const staged = `${target}${WRITING_INFIX}${process.pid}-${randomUUID()}`;
  try {
    await writeFile(staged, contents);
    await rename(staged, target);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
}
