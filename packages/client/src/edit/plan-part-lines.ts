import type { PartShapeAsset } from "@brr/catalog";
import { placeSegments, pointOnSegment, type PlacedSegment } from "@brr/domain";
import { STUD_LDU, ZETA16_ORDER, zeta16ToStuds } from "@brr/math";
import type { PlanPartLines, PlanSprite } from "@brr/render";
import {
  OUTLINE_UNITS_PER_LDU,
  decodePlanGlyph,
  type PlanOutline,
  type TrackPiece,
} from "@brr/schema/bundle";

const HEADING_STEP_RADIANS = (2 * Math.PI) / ZETA16_ORDER;
const HALF_STEP_RADIANS = HEADING_STEP_RADIANS / 2;
const CENTRELINE_STEP_RADIANS = Math.PI / 64;

function ringArea(ring: PlanOutline[number]): number {
  let twice = 0;
  for (let k = 0; k < ring.length; k++) {
    const [ax = 0, az = 0] = ring[k] ?? [];
    const [bx = 0, bz = 0] = ring[(k + 1) % ring.length] ?? [];
    twice += ax * bz - bx * az;
  }
  return twice;
}

function outerRings(outline: PlanOutline): PlanOutline {
  const areas = outline.map(ringArea);
  const largest = areas.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
  return outline.filter((_, k) => Math.sign(areas[k] ?? 0) === Math.sign(largest));
}

function outlineSegments(outline: PlanOutline): Float32Array {
  const segments: number[] = [];
  for (const ring of outline) {
    for (let k = 0; k < ring.length; k++) {
      const [ax = 0, az = 0] = ring[k] ?? [];
      const [bx = 0, bz = 0] = ring[(k + 1) % ring.length] ?? [];
      segments.push(
        ax / OUTLINE_UNITS_PER_LDU,
        az / OUTLINE_UNITS_PER_LDU,
        bx / OUTLINE_UNITS_PER_LDU,
        bz / OUTLINE_UNITS_PER_LDU,
      );
    }
  }
  return Float32Array.from(segments);
}

function centreSegments(pieces: ReadonlyArray<TrackPiece>): Float32Array {
  const segments: number[] = [];
  for (const piece of pieces) {
    const { xLdu, zLdu, headingHalfSteps } = piece.partFrame;
    const cos = Math.cos(headingHalfSteps * HALF_STEP_RADIANS);
    const sin = Math.sin(headingHalfSteps * HALF_STEP_RADIANS);
    const pushInPartFrame = (segment: PlacedSegment, along: number): void => {
      const point = pointOnSegment(segment, along);
      const dx = point.x - xLdu;
      const dz = point.z - zLdu;
      segments.push(cos * dx + sin * dz, -sin * dx + cos * dz);
    };
    for (const route of piece.routes) {
      const start = piece.connectors[route.from]?.pose;
      if (!start) continue;
      const at = zeta16ToStuds(start.position);
      const placed = placeSegments(
        {
          x: at.x * STUD_LDU,
          z: at.z * STUD_LDU,
          heading: (start.heading + ZETA16_ORDER / 2) * HEADING_STEP_RADIANS,
        },
        route.segments,
      );
      for (const segment of placed) {
        const turn = Math.abs(segment.curvature) * segment.length;
        const steps = Math.max(1, Math.ceil(turn / CENTRELINE_STEP_RADIANS));
        for (let k = 0; k < steps; k++) {
          pushInPartFrame(segment, (segment.length * k) / steps);
          pushInPartFrame(segment, (segment.length * (k + 1)) / steps);
        }
      }
    }
  }
  return Float32Array.from(segments);
}

export function planPartLines(
  part: PartShapeAsset,
  pieces: ReadonlyArray<TrackPiece>,
): PlanPartLines | null {
  if (!part.outline) return null;
  return {
    topY: part.boundsMax[1],
    outline: outlineSegments(part.outline),
    centre: centreSegments(pieces.filter((piece) => piece.part === part.id)),
  };
}

export interface PlanPartGlyph {
  readonly sprite: PlanSprite;
  readonly outline: Float32Array;
}

export function planPartGlyph(part: PartShapeAsset): PlanPartGlyph | null {
  if (!part.glyph || !part.outline || part.producedColor === undefined) return null;
  const decoded = decodePlanGlyph(part.glyph);
  if (!decoded.ok) {
    const reasons = decoded.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${part.id}'s plan glyph doesn't decode: ${reasons}`);
  }
  return {
    sprite: { glyph: decoded.value, inheritedColor: part.producedColor, shiftX: 0, shiftZ: 0 },
    outline: outlineSegments(outerRings(part.outline)),
  };
}
