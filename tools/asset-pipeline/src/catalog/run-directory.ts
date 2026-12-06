import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname } from "node:path";

export async function withRunDirectory<T>(
  prefix: string,
  use: (directory: string) => Promise<T>,
): Promise<T> {
  await mkdir(dirname(prefix), { recursive: true });
  const directory = await mkdtemp(prefix);
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
