import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const STARTERS_ROOT = fileURLToPath(new URL("../../../apps/web/starters/", import.meta.url));

const SEPARATOR = new Uint8Array([0]);

export async function starterSource(world: string): Promise<string> {
  const root = join(STARTERS_ROOT, world);
  const paths: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    paths.push(relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
  }
  const hash = createHash("sha256");
  for (const path of paths.toSorted()) {
    hash.update(path);
    hash.update(SEPARATOR);
    hash.update(await readFile(join(root, path)));
    hash.update(SEPARATOR);
  }
  return hash.digest("hex");
}
