import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatExactRational } from "@brr/math";
import * as v from "valibot";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { endFaceBands, midpointOf, type EndFaceLine } from "./end-rails.ts";
import { measureCurve } from "./measured-curve.ts";
import { flatPolygons, type Interval } from "./rail-heads.ts";
import { measuredCurveFaces, type MeasuredCurveSource } from "./track-catalog.ts";
import { findTrackEnds } from "./track-ends.ts";

const LDRAW_NAMESPACE = "ldraw";

export interface GateCandidate {
  readonly part: string;
  readonly ends: ReadonlyArray<ReadonlyArray<Interval>>;
}

export const GatedEnd = v.object({
  bands: v.number(),
  riders: v.array(v.string()),
  reason: v.string(),
});
export type GatedEnd = v.InferOutput<typeof GatedEnd>;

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
  readonly repoRoot: string;
  readonly ldraw: string;
  readonly palette: string;
  readonly primitives: string;
}

function candidateOf(
  part: string,
  library: LdrawLibrary,
  file: string,
  faces: ReadonlyArray<EndFaceLine>,
): GateCandidate {
  if (faces.length === 0) return { part, ends: [] };
  const flat = flatPolygons(library, file);
  return { part, ends: faces.map((face) => endFaceBands(flat, face)) };
}

export function libraryPartId(part: string): string {
  return `${LDRAW_NAMESPACE}:${part}`;
}

export function libraryPartCandidate(library: LdrawLibrary, part: string): GateCandidate {
  const faces = findTrackEnds(library, part).map((end) => ({
    centre: midpointOf(end.face),
    outward: end.outward,
    extremes: end.face,
  }));
  return candidateOf(libraryPartId(part), library, part, faces);
}

export function measuredCurveCandidate(source: MeasuredCurveSource, part: string): GateCandidate {
  const curve = measureCurve(source.library, part);
  const faces = curve === null ? [] : measuredCurveFaces(curve);
  return candidateOf(`${source.namespace}:${part}`, source.library, part, faces);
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
        "--palette",
        paths.palette,
        "--primitives",
        paths.primitives,
        "--candidates",
        input,
        "--out",
        output,
      ],
      { cwd: paths.repoRoot, stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error(`track-gate exited with ${result.status ?? result.signal ?? "no status"}`);
    }
    return v.parse(TrackGate, JSON.parse(readFileSync(output, "utf8")));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
