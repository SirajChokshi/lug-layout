import {
  floorRects,
  isMarker,
  mmRectFromWorld,
  mmRectInWorld,
  rectContains,
  rectsOverlap,
  roomRect,
  type LduRect,
  type MmRect,
  type PlanRegion,
} from "@brr/domain";
import { lduFromMm, STUD_LDU } from "@brr/math";
import { GUIDE_GRID_STUDS } from "@brr/render";

const GUIDE_GRID_LDU = GUIDE_GRID_STUDS * STUD_LDU;

const FIRST_TABLE_MM: Pick<MmRect, "width" | "depth"> = { width: 2400, depth: 1200 };

interface TableSize {
  readonly width: number;
  readonly depth: number;
}

function sized(minX: number, minZ: number, { width, depth }: TableSize): LduRect {
  return { minX, minZ, maxX: minX + width, maxZ: minZ + depth };
}

function onGrid(ldu: number): number {
  return Math.ceil(ldu / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0;
}

function* gridSpots(floors: ReadonlyArray<LduRect>, size: TableSize): Generator<LduRect> {
  for (const floor of floors) {
    for (let z = onGrid(floor.minZ); z + size.depth <= floor.maxZ; z += GUIDE_GRID_LDU) {
      for (let x = onGrid(floor.minX); x + size.width <= floor.maxX; x += GUIDE_GRID_LDU) {
        yield sized(x, z, size);
      }
    }
  }
}

function inOrder(lines: ReadonlyArray<number>): number[] {
  return [...new Set(lines)].toSorted((a, b) => a - b);
}

function* flushSpots(
  floors: ReadonlyArray<LduRect>,
  blocked: ReadonlyArray<LduRect>,
  size: TableSize,
): Generator<LduRect> {
  for (const floor of floors) {
    const xs = inOrder([floor.minX, ...blocked.map(({ maxX }) => maxX)]);
    const zs = inOrder([floor.minZ, ...blocked.map(({ maxZ }) => maxZ)]);
    for (const z of zs) for (const x of xs) yield sized(x, z, size);
  }
}

export function freeFloorSpot(
  region: PlanRegion,
  sizeMm: Pick<MmRect, "width" | "depth">,
): MmRect | null {
  const { tables, obstacles, aisles } = region.footprint;
  const taken = [...tables, ...aisles, ...obstacles].map((item) =>
    mmRectInWorld(region, item.rect),
  );
  const size = { width: lduFromMm(sizeMm.width), depth: lduFromMm(sizeMm.depth) };
  for (const spot of gridSpots(floorRects(region), size)) {
    if (!taken.some((other) => rectsOverlap(other, spot))) return mmRectFromWorld(region, spot);
  }
  return null;
}

export function nextTableRect(
  region: PlanRegion,
  sizeMm: Pick<MmRect, "width" | "depth"> = FIRST_TABLE_MM,
  likeLast = true,
): LduRect | null {
  const { tables, obstacles, aisles, rooms } = region.footprint;
  const tops = tables.map((table) => mmRectInWorld(region, table.rect));
  const blocked = [
    ...tops,
    ...aisles.map((aisle) => mmRectInWorld(region, aisle.rect)),
    ...obstacles
      .filter((obstacle) => !isMarker(obstacle))
      .map((obstacle) => mmRectInWorld(region, obstacle.rect)),
  ];
  const floors = floorRects(region);
  const free = (rect: LduRect): boolean =>
    floors.some((floor) => rectContains(floor, rect)) &&
    !blocked.some((other) => rectsOverlap(other, rect));
  const last = tops.at(-1);
  const size: TableSize =
    last && likeLast
      ? { width: last.maxX - last.minX, depth: last.maxZ - last.minZ }
      : { width: lduFromMm(sizeMm.width), depth: lduFromMm(sizeMm.depth) };
  const beside = last
    ? [
        sized(last.maxX, last.minZ, size),
        sized(last.minX, last.maxZ, size),
        sized(last.minX - size.width, last.minZ, size),
        sized(last.minX, last.minZ - size.depth, size),
      ]
    : [];
  const spot = beside.find(free);
  if (spot) return spot;
  const open = (wanted: TableSize): LduRect | null => {
    for (const candidate of gridSpots(floors, wanted)) if (free(candidate)) return candidate;
    for (const candidate of flushSpots(floors, blocked, wanted)) {
      if (free(candidate)) return candidate;
    }
    return null;
  };
  const found = open(size);
  if (found) return found;
  const wallsFixed = rooms.length > 0;
  if (wallsFixed) return open({ width: size.depth, depth: size.width });
  const room = roomRect(region);
  const corner = sized(room.minX, room.minZ, size);
  if (!last && !blocked.some((other) => rectsOverlap(other, corner))) return corner;
  const pastEverything = Math.max(room.maxX, ...blocked.map((other) => other.maxX));
  return sized(onGrid(pastEverything), last?.minZ ?? room.minZ, size);
}
