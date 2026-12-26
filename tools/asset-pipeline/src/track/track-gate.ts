import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatExactRational } from "@brr/math";
import * as v from "valibot";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { nativeTrack, rootsOf } from "./native-track.ts";
import { interval, type Interval } from "./plan-geometry.ts";
import type { MeasuredCurveSource } from "./track-catalog.ts";

const LDRAW_NAMESPACE = "ldraw";
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export interface GateCandidate {
  readonly part: string;
  readonly ends: ReadonlyArray<ReadonlyArray<Interval>>;
}

const GatedEnd = v.object({
  bands: v.number(),
  riders: v.array(v.string()),
  libraryRiders: v.array(v.string()),
  reason: v.string(),
});
type GatedEnd = v.InferOutput<typeof GatedEnd>;

export const GatedPart = v.object({ part: v.string(), ends: v.array(GatedEnd) });
export type GatedPart = v.InferOutput<typeof GatedPart>;

export const TrackGate = v.object({
  pool: v.object({
    parts: v.number(),
    failed: v.array(v.object({ part: v.string(), reason: v.string() })),
    wheelsets: v.number(),
    railway: v.array(v.string()),
  }),
  parts: v.array(GatedPart),
});
export type TrackGate = v.InferOutput<typeof TrackGate>;

export interface TrackGatePaths {
  readonly ldraw: string;
  readonly rideLibrary: string;
  readonly palette: string;
  readonly primitives: string;
}

interface NativeCandidate {
  readonly part: string;
  readonly namespace?: string;
  readonly ends: ReadonlyArray<ReadonlyArray<readonly [unknown, unknown]>>;
}

export function libraryPartId(part: string): string {
  return `${LDRAW_NAMESPACE}:${part}`;
}

export function gateCandidates(
  library: LdrawLibrary,
  parts: ReadonlyArray<string>,
  curves: ReadonlyArray<MeasuredCurveSource>,
): ReadonlyArray<GateCandidate> {
  const rows = nativeTrack({
    op: "gate-candidates",
    roots: rootsOf(library),
    parts,
    curves: curves.map((source) => ({
      namespace: source.namespace,
      roots: rootsOf(source.library),
      parts: source.parts,
    })),
  }) as NativeCandidate[];
  return rows.map((row) => ({
    part: row.namespace === undefined ? libraryPartId(row.part) : `${row.namespace}:${row.part}`,
    ends: row.ends.map((bands) => bands.map(interval)),
  }));
}

export function libraryPartCandidate(library: LdrawLibrary, part: string): GateCandidate {
  const [candidate] = gateCandidates(library, [part], []);
  if (candidate === undefined) throw new Error(`track-geometry returned no candidate for ${part}`);
  return candidate;
}

export function isRidden(part: GatedPart): boolean {
  return part.ends.some((end) => end.riders.length > 0);
}

function candidateText(candidate: GateCandidate): object {
  return {
    part: candidate.part,
    ends: candidate.ends.map((bands) =>
      bands.map((band) => [formatExactRational(band.from), formatExactRational(band.to)]),
    ),
  };
}

export function runTrackGate(
  candidates: ReadonlyArray<GateCandidate>,
  paths: TrackGatePaths,
): TrackGate {
  const directory = mkdtempSync(join(tmpdir(), "track-gate-"));
  try {
    const input = join(directory, "candidates.json");
    const output = join(directory, "gate.json");
    writeFileSync(input, JSON.stringify({ parts: candidates.map(candidateText) }));
    const result = spawnSync(
      "cargo",
      [
        "run",
        "--release",
        "--quiet",
        "-p",
        "brick-compile-cli",
        "--bin",
        "track-gate",
        "--",
        "--ldraw",
        paths.ldraw,
        "--ride-library",
        paths.rideLibrary,
        "--palette",
        paths.palette,
        "--primitives",
        paths.primitives,
        "--candidates",
        input,
        "--out",
        output,
      ],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error(`track-gate exited with ${result.status ?? result.signal ?? "no status"}`);
    }
    return v.parse(TrackGate, JSON.parse(readFileSync(output, "utf8")));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
