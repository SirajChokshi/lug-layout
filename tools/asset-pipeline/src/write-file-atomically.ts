import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { stagedPath } from "./staging.ts";

export async function writeFileAtomically(
  target: string,
  contents: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const staged = stagedPath(target, "staging");
  try {
    await writeFile(staged, contents);
    await rename(staged, target);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
}
