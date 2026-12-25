import type { LduRect } from "./plan-region.ts";
import type { PlanIssue } from "./plan-rules.ts";

export interface UnloadedPoint {
  readonly x: number;
  readonly z: number;
  readonly label: string;
}

export function pointInRoom(room: LduRect, x: number, z: number): boolean {
  return x >= room.minX && x < room.maxX && z >= room.minZ && z < room.maxZ;
}

export function countInRoom(room: LduRect, points: ReadonlyArray<UnloadedPoint>): number {
  let count = 0;
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point !== undefined && pointInRoom(room, point.x, point.z)) count++;
  }
  return count;
}

export function pointIssuesInRoom(
  room: LduRect,
  points: ReadonlyArray<UnloadedPoint>,
  rule: "unloaded" | "leftOut",
  out: PlanIssue[],
): void {
  for (const { x, z, label } of points) {
    if (!pointInRoom(room, x, z)) continue;
    const message =
      rule === "unloaded"
        ? `${label} couldn't be loaded, so it isn't drawn, checked or counted.`
        : `${label}. It was left out of its layout, so it isn't drawn, checked or counted.`;
    out.push({
      rule,
      severity: "error",
      placements: [],
      message,
      overhangMm: 0,
      overhangShownMm: 0,
      nearestTableMm: 0,
      entirelyOffTables: false,
      offTableMm2: 0,
    });
  }
}
