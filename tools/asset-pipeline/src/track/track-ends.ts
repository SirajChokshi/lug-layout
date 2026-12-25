import type { TrackEnd } from "@brr/schema/bundle";
import { CERTIFIED_RESIDUAL_LIMIT_LDU, ZETA16_STEP_RADIANS } from "@brr/math";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { memoized, nativeTrack, rootsOf } from "./native-track.ts";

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

export interface PartTrackEnds {
  readonly ends: ReadonlyArray<TrackEndPose>;
  readonly relative: ReadonlyArray<TrackEnd>;
  readonly entryInward: number | null;
}

interface NativeEnds {
  readonly part: string;
  readonly ends?: ReadonlyArray<TrackEndPose>;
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
    })),
    relative: (row.relative ?? []).map(relativeEnd),
    entryInward: row.entryInward ?? null,
  };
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

export function findTrackEnds(library: LdrawLibrary, part: string): ReadonlyArray<TrackEndPose> {
  return partTrackEnds(library, part).ends;
}
