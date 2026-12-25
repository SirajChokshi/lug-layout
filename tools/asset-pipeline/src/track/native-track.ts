import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCompilerBins } from "../compiler-bins.ts";
import type { LdrawLibrary } from "../ldraw/library.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BINARY = join(REPO_ROOT, "target", "release", "track-geometry");
const OUTPUT_LIMIT = 1 << 30;

export function rootsOf(library: LdrawLibrary): ReadonlyArray<string> {
  return library.roots.map((root) => resolve(root));
}

export function nativeTrack(request: object): unknown {
  buildCompilerBins("track-geometry");
  const result = spawnSync(BINARY, [], {
    input: JSON.stringify(request),
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim().replace(/^track-geometry: /u, ""));
  }
  return JSON.parse(result.stdout);
}

export function memoized<T>(
  cache: WeakMap<LdrawLibrary, Map<string, T>>,
  library: LdrawLibrary,
  key: string,
  compute: () => T,
): T {
  const byKey = cache.get(library) ?? new Map<string, T>();
  cache.set(library, byKey);
  const known = byKey.get(key);
  if (known !== undefined) return known;
  const value = compute();
  byKey.set(key, value);
  return value;
}
