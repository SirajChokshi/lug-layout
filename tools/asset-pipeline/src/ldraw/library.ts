import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { byCodePoints } from "../code-point-order.ts";
import { normalizeReference, parseLdraw, type LdrawFile } from "./parse.ts";

const SEARCH_FOLDERS = ["parts", "p"] as const;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function partFiles(base: string): ReadonlyArray<string> {
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".dat"))
    .map((entry) => relative(base, join(entry.parentPath, entry.name)))
    .toSorted(byCodePoints);
}

export class LdrawLibrary {
  private readonly index = new Map<string, string>();
  private readonly cache = new Map<string, LdrawFile>();
  readonly roots: ReadonlyArray<string>;

  constructor(roots: ReadonlyArray<string>) {
    this.roots = [...roots];
    for (const root of roots) {
      for (const folder of SEARCH_FOLDERS) {
        const base = join(root, folder);
        if (!isDirectory(base)) continue;
        for (const file of partFiles(base)) {
          const key = `${folder}/${normalizeReference(file)}`;
          if (!this.index.has(key)) this.index.set(key, join(base, file));
        }
      }
    }
  }

  resolve(reference: string): string | undefined {
    const name = normalizeReference(reference);
    return [...SEARCH_FOLDERS.map((folder) => `${folder}/${name}`), name].find((key) =>
      this.index.has(key),
    );
  }

  sha256(reference: string): string | undefined {
    const key = this.resolve(reference);
    const path = key === undefined ? undefined : this.index.get(key);
    return path === undefined
      ? undefined
      : createHash("sha256").update(readFileSync(path)).digest("hex");
  }

  load(reference: string): LdrawFile | undefined {
    const key = this.resolve(reference);
    const path = key === undefined ? undefined : this.index.get(key);
    if (path === undefined) return undefined;
    const cached = this.cache.get(path);
    if (cached !== undefined) return cached;
    const parsed = parseLdraw(readFileSync(path, "utf8"));
    this.cache.set(path, parsed);
    return parsed;
  }
}
