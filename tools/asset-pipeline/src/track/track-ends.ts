import type { LdrawLibrary } from "../ldraw/library.ts";
import { encodeZeta16, type TrackEnd } from "@brr/schema/bundle";
import {
  CERTIFIED_RESIDUAL_LIMIT_LDU,
  findZeta16Representation,
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  ZETA16_ORDER,
  ZETA16_STEP_RADIANS,
  type FieldRepresentation,
} from "@brr/math";
import { findEndFaces, type FaceTrackEnd, type TrackEndPose } from "./end-faces.ts";

export const LDU_PER_STUD = 20;
export const PART_FRAME_HEADING_GRID = ZETA16_STEP_RADIANS / 2;
export { CERTIFIED_RESIDUAL_LIMIT_LDU };
export type { FaceTrackEnd, TrackEndPose };

const HALF_STEPS_PER_TURN = 2 * ZETA16_ORDER;
const endsByLibrary = new WeakMap<LdrawLibrary, Map<string, ReadonlyArray<FaceTrackEnd>>>();

function summarize(field: FieldRepresentation): NonNullable<TrackEnd["fieldSearch"]> {
  return {
    bestResidualLdu: field.residual * LDU_PER_STUD,
    solutionCount: field.solutionCount,
  };
}

export function findTrackEnds(library: LdrawLibrary, part: string): ReadonlyArray<FaceTrackEnd> {
  const byPart = endsByLibrary.get(library) ?? new Map<string, ReadonlyArray<FaceTrackEnd>>();
  endsByLibrary.set(library, byPart);
  const known = byPart.get(part);
  if (known !== undefined) return known;
  const ends = findEndFaces(library, part);
  byPart.set(part, ends);
  return ends;
}

function normalizeAngle(angle: number): number {
  const turn = 2 * Math.PI;
  return ((angle % turn) + turn) % turn;
}

export function entryInwardAngle(entry: TrackEndPose): number {
  const halfSteps = Math.round((entry.outward + Math.PI) / PART_FRAME_HEADING_GRID);
  return (
    (((halfSteps % HALF_STEPS_PER_TURN) + HALF_STEPS_PER_TURN) % HALF_STEPS_PER_TURN) *
    PART_FRAME_HEADING_GRID
  );
}

export function relativeToEntry(ends: ReadonlyArray<TrackEndPose>): ReadonlyArray<TrackEnd> {
  const entry = ends[0];
  if (entry === undefined) return [];
  const inward = entryInwardAngle(entry);
  const cos = Math.cos(-inward);
  const sin = Math.sin(-inward);
  return ends.map((end) => {
    const dx = end.x - entry.x;
    const dz = end.z - entry.z;
    const xStuds = (dx * cos - dz * sin) / LDU_PER_STUD;
    const zStuds = (dx * sin + dz * cos) / LDU_PER_STUD;
    const steps = normalizeAngle(end.outward - inward) / ZETA16_STEP_RADIANS;
    const headingSteps = Math.round(steps) % ZETA16_ORDER;
    const toleranceLdu = Math.max(end.toleranceLdu, entry.toleranceLdu);
    const field = findZeta16Representation({ x: xStuds, y: zStuds }, toleranceLdu / LDU_PER_STUD);
    const certified =
      field !== undefined &&
      field.solutionCount === 1 &&
      field.residual * LDU_PER_STUD <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU;
    return {
      marker: end.provenance,
      xStuds,
      zStuds,
      headingSteps,
      headingResidualDegrees: ((steps - Math.round(steps)) * ZETA16_STEP_RADIANS * 180) / Math.PI,
      toleranceLdu,
      fieldSearch: field === undefined ? null : summarize(field),
      fieldCertified: certified,
      coefficients: certified ? encodeZeta16(field.coefficients) : null,
    };
  });
}
