import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import type { Affine, Vec3 } from "../ldraw/affine.ts";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { walkPart, type PlacedPolygon } from "../ldraw/walk.ts";
import { planOutline, type BakedOutline } from "./plan-outline.ts";

export interface BakedStudSurface {
  readonly yLdu: number;
  readonly above: BakedOutline;
}

const LDRAW_Y = 1;

function heightUnits(yUpLdu: number): number {
  return Math.round(yUpLdu * OUTLINE_UNITS_PER_LDU);
}

function upwardStudBase([, b, , , e, , , h, , , y]: Affine): number | null {
  return b === 0 && h === 0 && e > 0 ? -y + 0 : null;
}

function heightAbove(vertex: Vec3, surfaceLdu: number): number {
  return -(vertex[LDRAW_Y] ?? 0) - surfaceLdu;
}

function partAbove(vertices: ReadonlyArray<Vec3>, surfaceLdu: number): Vec3[] {
  const surface = heightUnits(surfaceLdu);
  const side = vertices.map((vertex) => Math.sign(heightUnits(-(vertex[LDRAW_Y] ?? 0)) - surface));
  if (!side.some((s) => s > 0)) return [];
  const kept: Vec3[] = [];
  for (let k = 0; k < vertices.length; k++) {
    const p = vertices[k];
    const q = vertices[(k + 1) % vertices.length];
    const sp = side[k] ?? 0;
    const sq = side[(k + 1) % vertices.length] ?? 0;
    if (!p || !q) continue;
    if (sp >= 0) kept.push(p);
    if (sp * sq >= 0) continue;
    const hp = heightAbove(p, surfaceLdu);
    const hq = heightAbove(q, surfaceLdu);
    const t = hp / (hp - hq);
    kept.push([p[0] + t * (q[0] - p[0]), -surfaceLdu + 0, p[2] + t * (q[2] - p[2])]);
  }
  return kept;
}

function studFilesIn(library: LdrawLibrary, studPrimitives: ReadonlyArray<string>): Set<string> {
  return new Set(studPrimitives.flatMap((name) => library.resolve(name) ?? []));
}

export function studSurface(
  library: LdrawLibrary,
  file: string,
  studPrimitives: ReadonlyArray<string>,
): BakedStudSurface | null {
  const studFiles = studFilesIn(library, studPrimitives);
  const bases: number[] = [];
  const polygons: PlacedPolygon[] = [];
  const { missingFiles } = walkPart(library, file, {
    reference: (placed) => {
      if (!studFiles.has(library.resolve(placed.file) ?? "")) return "descend";
      const base = upwardStudBase(placed.world);
      if (base !== null) bases.push(base);
      return "skip";
    },
    polygon: (polygon) => void polygons.push(polygon),
  });
  if (missingFiles.size > 0) {
    throw new Error(`${file} needs files the library lacks: ${[...missingFiles].join(", ")}`);
  }
  if (bases.length === 0) return null;
  const lowest = bases.reduce((low, base) => (heightUnits(base) < heightUnits(low) ? base : low));
  const yLdu = heightUnits(lowest) / OUTLINE_UNITS_PER_LDU;
  const above = polygons.flatMap(({ color, vertices }): PlacedPolygon[] => {
    const kept = partAbove(vertices, yLdu);
    return kept.length >= 3 ? [{ color, vertices: kept }] : [];
  });
  return { yLdu, above: planOutline(above) };
}
