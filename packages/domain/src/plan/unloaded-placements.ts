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

export function unloadedCountInRoom(room: LduRect, points: ReadonlyArray<UnloadedPoint>): number {
  let count = 0;
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point !== undefined && pointInRoom(room, point.x, point.z)) count++;
  }
  return count;
}

export function unloadedIssuesInRoom(
  room: LduRect,
  points: ReadonlyArray<UnloadedPoint>,
  out: PlanIssue[],
): void {
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point !== undefined && pointInRoom(room, point.x, point.z)) out.push(unloadedIssue(point));
  }
}

export function unloadedIssue(point: UnloadedPoint): PlanIssue {
  return {
    rule: "unloaded",
    severity: "error",
    placements: [],
    message: `${point.label} couldn't be loaded, so it isn't drawn, checked or counted.`,
    overhangMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
}
