import { locatedLabel, locationText } from "./location-text.ts";
import type { LduRect, PlanRegion } from "./plan-region.ts";
import type { PlanRows } from "./plan-rows.ts";
import type { PlanIssue } from "./plan-rules.ts";

export interface UnloadedPoint {
  readonly x: number;
  readonly z: number;
  readonly label: string;
  readonly located?: boolean;
}

export function pointInRoom(room: LduRect, x: number, z: number): boolean {
  return x >= room.minX && x < room.maxX && z >= room.minZ && z < room.maxZ;
}

export function unloadedIssuesInRoom(
  room: LduRect,
  points: ReadonlyArray<UnloadedPoint>,
  out: PlanIssue[],
  region: PlanRegion,
  rows: PlanRows,
): void {
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point !== undefined && pointInRoom(room, point.x, point.z)) {
      out.push(unloadedIssue(labelOf(point, region, rows)));
    }
  }
}

export function leftOutIssuesInRoom(
  room: LduRect,
  points: ReadonlyArray<UnloadedPoint>,
  out: PlanIssue[],
  region: PlanRegion,
  rows: PlanRows,
): void {
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point !== undefined && pointInRoom(room, point.x, point.z)) {
      const where = locationText(point.x, point.z, [region], (x, z) => rows.moduleAt(x, z));
      out.push(leftOutIssue(point.label, where));
    }
  }
}

function labelOf(point: UnloadedPoint, region: PlanRegion, rows: PlanRows): string {
  return point.located
    ? locatedLabel(
        point.label,
        locationText(point.x, point.z, [region], (x, z) => rows.moduleAt(x, z)),
      )
    : point.label;
}

function unloadedIssue(label: string): PlanIssue {
  return {
    rule: "unloaded",
    severity: "error",
    placements: [],
    message: `${label} couldn't be loaded, so it isn't drawn, checked or counted.`,
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
}

function leftOutIssue(label: string, where: string): PlanIssue {
  return {
    rule: "leftOut",
    severity: "error",
    placements: [],
    message: `${label}. The piece ${where} was left out of its layout, so it isn't drawn, checked or counted.`,
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
}
