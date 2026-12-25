import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { nativeFailure } from "../native-failure.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BINARY = join(REPO_ROOT, "target", "release", "track-geometry");
const OUTPUT_LIMIT = 1 << 30;

let built = false;

export function buildTrackGeometry(): void {
  if (built) return;
  const result = spawnSync(
    "cargo",
    ["build", "--release", "--quiet", "-p", "brick-compile-cli", "--bin", "track-geometry"],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(`building track-geometry exited with ${result.status ?? result.signal}`);
  }
  built = true;
}

export function rootsOf(library: LdrawLibrary): ReadonlyArray<string> {
  return library.roots.map((root) => resolve(root));
}

let measuredRails: ReadonlyArray<unknown> | null = null;

export function measuredRailBands(): ReadonlyArray<unknown> {
  if (measuredRails === null) {
    const geometry = JSON.parse(
      readFileSync(join(REPO_ROOT, "docs", "verified-facts", "geometry.json"), "utf8"),
    ) as { rails?: ReadonlyArray<{ part: string; railHeads: unknown }> };
    measuredRails = (geometry.rails ?? []).map((rail) => ({
      part: rail.part,
      railHeads: rail.railHeads,
    }));
  }
  return measuredRails;
}

export function withMeasuredRails(request: object): object {
  const asked = request as { op?: string; rails?: unknown };
  const jointed = ["ends", "gate-candidates", "library-survey", "catalog", "import-pieces"];
  if (!jointed.includes(asked.op ?? "")) return request;
  return {
    ...request,
    ...(asked.rails === undefined ? { rails: measuredRailBands() } : {}),
    officialSubplacementIdentification: true,
  };
}

export function nativeTrack(request: object): unknown {
  buildTrackGeometry();
  const result = spawnSync(BINARY, [], {
    input: JSON.stringify(withMeasuredRails(request)),
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT,
  });
  if (result.status !== 0) throw nativeFailure("track-geometry", result);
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
