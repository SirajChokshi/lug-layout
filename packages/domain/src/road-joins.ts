import { SIXTEENTHS_PER_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import type { LduRect } from "./plan/plan-region.ts";

export const NO_STUD = -0x4000_0000;
export const NO_TOP = -0x4000_0000;

export interface RoadSurface {
  readonly minX: number;
  readonly minZ: number;
  readonly columns: number;
  readonly rows: number;
  readonly topSixteenths: Int32Array;
  readonly studSixteenths: Int32Array;
  readonly road: Uint8Array;
  readonly occupied: Uint8Array;
}

export interface RoadPlacement {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly yLdu: number;
  readonly rot: number;
  readonly surface: RoadSurface;
}

export type RoadSide = "minX" | "maxX" | "minZ" | "maxZ";
type RoadCellStatus = "joined" | "open" | "flush" | "mismatch";

export interface RoadEdgeSegment {
  readonly placement: number;
  readonly side: RoadSide;
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly topLdu: number;
  readonly status: RoadCellStatus;
}

export const PLACEMENT_JOINED = 0;
export const PLACEMENT_MISMATCHED = 1;
export const PLACEMENT_CELL_INTS = 2;

export interface RoadJoinReport {
  readonly placements: number;
  readonly joinedCells: number;
  readonly openCells: number;
  readonly flushCells: number;
  readonly mismatchedCells: number;
  readonly placementCells: Int32Array;
  readonly overlaps: ReadonlyArray<readonly [number, number]>;
  readonly segments: ReadonlyArray<RoadEdgeSegment>;
  readonly endedSegments: Uint8Array;
}

interface PlacedCell {
  readonly placement: number;
  readonly centreX: number;
  readonly centreZ: number;
  readonly cellX: number;
  readonly cellZ: number;
  readonly topSixteenths: number;
  readonly studSixteenths: number;
  readonly road: number;
}

const HALF_STUD = STUD_LDU / 2;

function raisedStud(stud: number, ySixteenths: number): number {
  return stud === NO_STUD ? NO_STUD : stud + ySixteenths;
}

function sixteenthsOf(yLdu: number): number {
  return yLdu * SIXTEENTHS_PER_LDU;
}

export function placedCells(placement: RoadPlacement): ReadonlyArray<PlacedCell> {
  const { surface, rot } = placement;
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const cells: PlacedCell[] = [];
  for (let row = 0; row < surface.rows; row++) {
    for (let column = 0; column < surface.columns; column++) {
      const index = row * surface.columns + column;
      const top = surface.topSixteenths[index] ?? NO_TOP;
      if (top === NO_TOP) continue;
      const localX = surface.minX + column * STUD_LDU + HALF_STUD;
      const localZ = surface.minZ + row * STUD_LDU + HALF_STUD;
      const centreX = placement.x + cos * localX + sin * localZ;
      const centreZ = placement.z - sin * localX + cos * localZ;
      cells.push({
        placement: placement.id,
        centreX,
        centreZ,
        cellX: Math.floor(centreX / STUD_LDU),
        cellZ: Math.floor(centreZ / STUD_LDU),
        topSixteenths: top + sixteenthsOf(placement.yLdu),
        studSixteenths: raisedStud(
          surface.studSixteenths[index] ?? NO_STUD,
          sixteenthsOf(placement.yLdu),
        ),
        road: surface.road[index] ?? 0,
      });
    }
  }
  return cells;
}

export function roadwayCells(placement: RoadPlacement): ReadonlyArray<LduRect> {
  const roadway: LduRect[] = [];
  for (const cell of placedCells(placement)) {
    if (cell.road === 0) continue;
    roadway.push({
      minX: cell.centreX - HALF_STUD,
      minZ: cell.centreZ - HALF_STUD,
      maxX: cell.centreX + HALF_STUD,
      maxZ: cell.centreZ + HALF_STUD,
    });
  }
  return roadway;
}
