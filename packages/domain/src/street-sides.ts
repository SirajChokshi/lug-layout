import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { RoadSide, RoadSurface } from "./road-joins.ts";

export interface StreetSide {
  readonly side: RoadSide;
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly topLdu: number;
  readonly cells: number;
}

interface SideWalk {
  readonly side: RoadSide;
  readonly dx: number;
  readonly dz: number;
}

const SIDES: ReadonlyArray<SideWalk> = [
  { side: "minX", dx: -1, dz: 0 },
  { side: "maxX", dx: 1, dz: 0 },
  { side: "minZ", dx: 0, dz: -1 },
  { side: "maxZ", dx: 0, dz: 1 },
];
const OPPOSITE: Readonly<Record<RoadSide, RoadSide>> = {
  minX: "maxX",
  maxX: "minX",
  minZ: "maxZ",
  maxZ: "minZ",
};
const NO_STREET_SIDES: ReadonlyArray<StreetSide> = [];
const STRONGEST_SHARE = 2;

function groundTop(surface: RoadSurface): number | null {
  let lowest: number | null = null;
  for (let cell = 0; cell < surface.road.length; cell++) {
    if (surface.road[cell] !== 1) continue;
    const top = surface.topSixteenths[cell] ?? 0;
    if (lowest === null || top < lowest) lowest = top;
  }
  return lowest;
}

function openOutward(surface: RoadSurface, column: number, row: number, walk: SideWalk): boolean {
  const beyondColumn = column + walk.dx;
  const beyondRow = row + walk.dz;
  if (beyondColumn < 0 || beyondRow < 0) return true;
  if (beyondColumn >= surface.columns || beyondRow >= surface.rows) return true;
  return surface.occupied[beyondRow * surface.columns + beyondColumn] === 0;
}

function walkwayReaching(surface: RoadSurface, walk: SideWalk, ground: number): StreetSide {
  const acrossX = walk.dx !== 0;
  let cells = 0;
  let outer = walk.dx + walk.dz < 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  for (let row = 0; row < surface.rows; row++) {
    for (let column = 0; column < surface.columns; column++) {
      const cell = row * surface.columns + column;
      if (surface.road[cell] !== 1 || surface.topSixteenths[cell] !== ground) continue;
      if (!openOutward(surface, column, row, walk)) continue;
      cells++;
      const across = acrossX ? column : row;
      const along = acrossX ? row : column;
      const edge = walk.dx + walk.dz < 0 ? across : across + 1;
      outer = walk.dx + walk.dz < 0 ? Math.min(outer, edge) : Math.max(outer, edge);
      from = Math.min(from, along);
      to = Math.max(to, along + 1);
    }
  }
  const acrossOrigin = acrossX ? surface.minX : surface.minZ;
  const alongOrigin = acrossX ? surface.minZ : surface.minX;
  return {
    side: walk.side,
    outwardX: walk.dx,
    outwardZ: walk.dz,
    line: acrossOrigin + outer * STUD_LDU,
    from: alongOrigin + from * STUD_LDU,
    to: alongOrigin + to * STUD_LDU,
    topLdu: ground / SIXTEENTHS_PER_LDU,
    cells,
  };
}

const known = new WeakMap<RoadSurface, ReadonlyArray<StreetSide>>();

export function streetSides(surface: RoadSurface | null): ReadonlyArray<StreetSide> {
  if (surface === null) return NO_STREET_SIDES;
  const cached = known.get(surface);
  if (cached) return cached;
  const found = measuredStreetSides(surface);
  known.set(surface, found);
  return found;
}

function measuredStreetSides(surface: RoadSurface): ReadonlyArray<StreetSide> {
  const ground = groundTop(surface);
  if (ground === null) return NO_STREET_SIDES;
  const walks = new Map<RoadSide, StreetSide>();
  for (const walk of SIDES) walks.set(walk.side, walkwayReaching(surface, walk, ground));
  const leading = [...walks.values()].filter(
    (walk) => walk.cells > (walks.get(OPPOSITE[walk.side])?.cells ?? 0),
  );
  const strongest = Math.max(0, ...leading.map((walk) => walk.cells));
  return leading
    .filter((walk) => walk.cells * STRONGEST_SHARE >= strongest)
    .toSorted((a, b) => b.cells - a.cells);
}
