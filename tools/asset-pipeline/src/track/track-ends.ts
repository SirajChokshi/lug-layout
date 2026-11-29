import type { TrackEnd } from "@brr/schema/bundle";
import { CERTIFIED_RESIDUAL_LIMIT_LDU, ZETA16_STEP_RADIANS } from "@brr/math";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { memoized, nativeTrack, rootsOf } from "./native-track.ts";
import { exactPlanPoint, type ExactPlanPoint, type RationalPoint } from "./plan-geometry.ts";

export const LDU_PER_STUD = 20;
export const PART_FRAME_HEADING_GRID = ZETA16_STEP_RADIANS / 2;
export { CERTIFIED_RESIDUAL_LIMIT_LDU };

export interface TrackEndPose {
  readonly provenance: string;
  readonly x: number;
  readonly z: number;
  readonly outward: number;
  readonly toleranceLdu: number;
}

export interface FaceTrackEnd extends TrackEndPose {
  readonly face: readonly [ExactPlanPoint, ExactPlanPoint];
  readonly outwardNormal: ExactPlanPoint;
}

export interface PartTrackEnds {
  readonly ends: ReadonlyArray<FaceTrackEnd>;
  readonly relative: ReadonlyArray<TrackEnd>;
  readonly entryInward: number | null;
}

interface NativeEnd extends TrackEndPose {
  readonly face: readonly [RationalPoint, RationalPoint];
  readonly outwardNormal: RationalPoint;
}

interface NativeEnds {
  readonly part: string;
  readonly ends?: ReadonlyArray<NativeEnd>;
  readonly relative?: ReadonlyArray<TrackEnd>;
  readonly entryInward?: number | null;
  readonly error?: string;
}

const endsByLibrary = new WeakMap<LdrawLibrary, Map<string, PartTrackEnds>>();

function relativeEnd(end: TrackEnd): TrackEnd {
  return {
    marker: end.marker,
    xStuds: end.xStuds,
    zStuds: end.zStuds,
    headingSteps: end.headingSteps,
    headingResidualDegrees: end.headingResidualDegrees,
    toleranceLdu: end.toleranceLdu,
    fieldSearch:
      end.fieldSearch === null || end.fieldSearch === undefined
        ? null
        : {
            bestResidualLdu: end.fieldSearch.bestResidualLdu,
            solutionCount: end.fieldSearch.solutionCount,
          },
    fieldCertified: end.fieldCertified,
    coefficients: end.coefficients,
  };
}

function decoded(row: NativeEnds): PartTrackEnds {
  if (row.error !== undefined) throw new Error(row.error);
  return {
    ends: (row.ends ?? []).map((end) => ({
      provenance: end.provenance,
      x: end.x,
      z: end.z,
      outward: end.outward,
      toleranceLdu: end.toleranceLdu,
      face: [exactPlanPoint(end.face[0]), exactPlanPoint(end.face[1])],
      outwardNormal: exactPlanPoint(end.outwardNormal),
    })),
    relative: (row.relative ?? []).map(relativeEnd),
    entryInward: row.entryInward ?? null,
  };
}

export function prefetchTrackEnds(library: LdrawLibrary, parts: ReadonlyArray<string>): void {
  const known = endsByLibrary.get(library);
  const wanted = parts.filter((part) => known?.has(part) !== true);
  if (wanted.length === 0) return;
  const rows = nativeTrack({ op: "ends", roots: rootsOf(library), parts: wanted }) as NativeEnds[];
  for (const row of rows) memoized(endsByLibrary, library, row.part, () => decoded(row));
}

export function partTrackEnds(library: LdrawLibrary, part: string): PartTrackEnds {
  return memoized(endsByLibrary, library, part, () => {
    const [row] = nativeTrack({
      op: "ends",
      roots: rootsOf(library),
      parts: [part],
    }) as NativeEnds[];
    if (row === undefined) throw new Error(`track-geometry returned no ends for ${part}`);
    return decoded(row);
  });
}

export function findTrackEnds(library: LdrawLibrary, part: string): ReadonlyArray<FaceTrackEnd> {
  return partTrackEnds(library, part).ends;
}

export function relativeTrackEnds(library: LdrawLibrary, part: string): ReadonlyArray<TrackEnd> {
  return partTrackEnds(library, part).relative;
}

export function entryInwardOf(library: LdrawLibrary, part: string): number {
  const inward = partTrackEnds(library, part).entryInward;
  if (inward === null) throw new Error(`${part} has no track end`);
  return inward;
}
