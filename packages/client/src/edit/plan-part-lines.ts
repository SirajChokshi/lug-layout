import { INHERIT_COLOR, type PartShapeAsset } from "@brr/catalog";
import { placeSegments, pointOnSegment } from "@brr/domain";
import { STUD_LDU, ZETA16_ORDER, planeHypot, zeta16ToStuds } from "@brr/math";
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
const WIDTH_SAMPLES_PER_STEP = 64;
const WIDTH_SAMPLED_END_SHARE = 0.25;
const EDGE_STRIDE = 4;
const EMPTY = new Float32Array(0);

interface RoutePoint {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly along: number;
}

interface RoutePath {
  readonly points: ReadonlyArray<RoutePoint>;
  readonly length: number;
}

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

function routePaths(piece: TrackPiece, stepsPerRadian: number): RoutePath[] {
  const { xLdu, zLdu, headingHalfSteps } = piece.partFrame;
  const turn = headingHalfSteps * HALF_STEP_RADIANS;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  return piece.routes.flatMap((route) => {
    const start = piece.connectors[route.from]?.pose;
    if (!start) return [];
    const at = zeta16ToStuds(start.position);
    const placed = placeSegments(
      {
        x: at.x * STUD_LDU,
        z: at.z * STUD_LDU,
        heading: (start.heading + ZETA16_ORDER / 2) * HEADING_STEP_RADIANS,
      },
      route.segments,
    );
    const points: RoutePoint[] = [];
    let before = 0;
    for (const segment of placed) {
      const swept = Math.abs(segment.curvature) * segment.length;
      const steps = Math.max(1, Math.ceil(swept * stepsPerRadian));
      for (let k = points.length === 0 ? 0 : 1; k <= steps; k++) {
        const along = (segment.length * k) / steps;
        const point = pointOnSegment(segment, along);
        const dx = point.x - xLdu;
        const dz = point.z - zLdu;
        points.push({
          x: cos * dx + sin * dz,
          z: -sin * dx + cos * dz,
          heading: point.heading - turn,
          along: before + along,
        });
      }
      before += segment.length;
    }
    return [{ points, length: before }];
  });
}

function centreSegments(paths: ReadonlyArray<RoutePath>): Float32Array {
  const segments: number[] = [];
  for (const { points } of paths) {
    for (let k = 1; k < points.length; k++) {
      const a = points[k - 1];
      const b = points[k];
      if (a && b) segments.push(a.x, a.z, b.x, b.z);
    }
  }
  return Float32Array.from(segments);
}

function outlineEdges(rings: PlanOutline): Float64Array {
  const edges: number[] = [];
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k++) {
      const [ax = 0, az = 0] = ring[k] ?? [];
      const [bx = 0, bz = 0] = ring[(k + 1) % ring.length] ?? [];
      edges.push(
        ax / OUTLINE_UNITS_PER_LDU,
        az / OUTLINE_UNITS_PER_LDU,
        (bx - ax) / OUTLINE_UNITS_PER_LDU,
        (bz - az) / OUTLINE_UNITS_PER_LDU,
      );
    }
  }
  return Float64Array.from(edges);
}

function rayExit(edges: Float64Array, x: number, z: number, dx: number, dz: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (let at = 0; at < edges.length; at += EDGE_STRIDE) {
    const ex = edges[at + 2] ?? 0;
    const ez = edges[at + 3] ?? 0;
    const denominator = dx * ez - dz * ex;
    if (denominator === 0) continue;
    const fx = (edges[at] ?? 0) - x;
    const fz = (edges[at + 1] ?? 0) - z;
    const u = (fx * dz - fz * dx) / denominator;
    if (u < 0 || u > 1) continue;
    const t = (fx * ez - fz * ex) / denominator;
    if (t > 0 && t < nearest) nearest = t;
  }
  return nearest;
}

function sampledHalfWidth(rings: PlanOutline, paths: ReadonlyArray<RoutePath>): number | null {
  const edges = outlineEdges(rings);
  let widest: number | null = null;
  for (const { points, length } of paths) {
    const endShare = length * WIDTH_SAMPLED_END_SHARE;
    for (let k = 1; k < points.length; k++) {
      const a = points[k - 1];
      const b = points[k];
      if (!a || !b) continue;
      for (let s = 0; s < WIDTH_SAMPLES_PER_STEP; s++) {
        const f = (s + 0.5) / WIDTH_SAMPLES_PER_STEP;
        const along = a.along + (b.along - a.along) * f;
        if (along > endShare && along < length - endShare) continue;
        const x = a.x + (b.x - a.x) * f;
        const z = a.z + (b.z - a.z) * f;
        const heading = a.heading + (b.heading - a.heading) * f;
        const nx = -Math.sin(heading);
        const nz = Math.cos(heading);
        const left = rayExit(edges, x, z, nx, nz);
        const right = rayExit(edges, x, z, -nx, -nz);
        if (left === Number.POSITIVE_INFINITY || right === Number.POSITIVE_INFINITY) continue;
        const half = Math.min(left, right);
        if (widest === null || half > widest) widest = half;
      }
    }
  }
  return widest;
}

function offset(point: RoutePoint, by: number): readonly [number, number] {
  return [point.x - Math.sin(point.heading) * by, point.z + Math.cos(point.heading) * by];
}

function distanceToPath(points: ReadonlyArray<RoutePoint>, x: number, z: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1];
    const b = points[k];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lengthSquared = dx * dx + dz * dz;
    const t =
      lengthSquared === 0
        ? 0
        : Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / lengthSquared));
    nearest = Math.min(nearest, planeHypot(x - a.x - t * dx, z - a.z - t * dz));
  }
  return nearest;
}

function pushOuterEdge(
  paths: ReadonlyArray<RoutePath>,
  own: number,
  halfWidth: number,
  [fromX, fromZ]: readonly [number, number],
  [toX, toZ]: readonly [number, number],
  edges: number[],
): void {
  const pieces = Math.max(1, Math.ceil(planeHypot(toX - fromX, toZ - fromZ) / STUD_LDU));
  for (let s = 0; s < pieces; s++) {
    const x0 = fromX + ((toX - fromX) * s) / pieces;
    const z0 = fromZ + ((toZ - fromZ) * s) / pieces;
    const x1 = fromX + ((toX - fromX) * (s + 1)) / pieces;
    const z1 = fromZ + ((toZ - fromZ) * (s + 1)) / pieces;
    const midX = (x0 + x1) / 2;
    const midZ = (z0 + z1) / 2;
    const inside = paths.some(
      ({ points }, p) => p !== own && distanceToPath(points, midX, midZ) < halfWidth,
    );
    if (!inside) edges.push(x0, z0, x1, z1);
  }
}

function deckGeometry(
  paths: ReadonlyArray<RoutePath>,
  halfWidth: number,
): { readonly deck: Float32Array; readonly deckEdges: Float32Array } {
  const deck: number[] = [];
  const edges: number[] = [];
  paths.forEach(({ points }, own) => {
    for (let k = 1; k < points.length; k++) {
      const a = points[k - 1];
      const b = points[k];
      if (!a || !b) continue;
      const left = offset(a, halfWidth);
      const right = offset(a, -halfWidth);
      const nextLeft = offset(b, halfWidth);
      const nextRight = offset(b, -halfWidth);
      deck.push(...left, ...right, ...nextRight, ...left, ...nextRight, ...nextLeft);
      pushOuterEdge(paths, own, halfWidth, left, nextLeft, edges);
      pushOuterEdge(paths, own, halfWidth, nextRight, right, edges);
    }
  });
  return { deck: Float32Array.from(deck), deckEdges: Float32Array.from(edges) };
}

export function planPartLines(
  part: PartShapeAsset,
  pieces: ReadonlyArray<TrackPiece>,
): PlanPartLines | null {
  if (!part.outline) return null;
  const paths = pieces
    .filter((piece) => piece.part === part.id)
    .flatMap((piece) => routePaths(piece, 1 / CENTRELINE_STEP_RADIANS));
  const halfWidth = sampledHalfWidth(outerRings(part.outline), paths);
  const { deck, deckEdges } =
    halfWidth === null ? { deck: EMPTY, deckEdges: EMPTY } : deckGeometry(paths, halfWidth);
  return {
    topY: part.boundsMax[1],
    bottomY: part.boundsMin[1],
    outline: outlineSegments(part.outline),
    centre: centreSegments(paths),
    deck,
    deckEdges,
  };
}

export interface PlanPartGlyph {
  readonly sprite: PlanSprite;
  readonly outline: Float32Array;
}

export function planLevelGlyph(part: PartShapeAsset): PlanSprite | null {
  if (!part.glyph) return null;
  const decoded = decodePlanGlyph(part.glyph);
  if (!decoded.ok) {
    const reasons = decoded.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${part.id}'s plan glyph doesn't decode: ${reasons}`);
  }
  return {
    glyph: decoded.value,
    inheritedColor: part.producedColor ?? INHERIT_COLOR,
    shiftX: 0,
    shiftY: 0,
    shiftZ: 0,
  };
}

export function planPartGlyph(part: PartShapeAsset): PlanPartGlyph | null {
  if (!part.glyph || !part.outline || part.producedColor === undefined) return null;
  const decoded = decodePlanGlyph(part.glyph);
  if (!decoded.ok) {
    const reasons = decoded.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${part.id}'s plan glyph doesn't decode: ${reasons}`);
  }
  return {
    sprite: {
      glyph: decoded.value,
      inheritedColor: part.producedColor,
      shiftX: 0,
      shiftY: 0,
      shiftZ: 0,
    },
    outline: outlineSegments(outerRings(part.outline)),
  };
}
