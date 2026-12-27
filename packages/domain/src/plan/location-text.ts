import { STUD_LDU } from "@brr/math";
import { mmRectInWorld, roomRect, type LduRect, type PlanRegion } from "./plan-region.ts";
import { SANDBOX_REGION } from "./sandbox-region.ts";

export interface LocationArea extends LduRect {
  readonly name: string;
}

export type ModuleAt = (x: number, z: number) => LocationArea | null;

const TENTHS = 10;
const TABLES = new WeakMap<PlanRegion, ReadonlyArray<LocationArea>>();

function tablesOf(region: PlanRegion): ReadonlyArray<LocationArea> {
  let tables = TABLES.get(region);
  if (tables === undefined) {
    tables = region.footprint.tables.map((table) => ({
      name: table.name || `Table ${table.number}`,
      ...mmRectInWorld(region, table.rect),
    }));
    TABLES.set(region, tables);
  }
  return tables;
}

function contains(area: LduRect, x: number, z: number): boolean {
  return x >= area.minX && x <= area.maxX && z >= area.minZ && z <= area.maxZ;
}

function gap(value: number, min: number, max: number): number {
  return value < min ? min - value : value > max ? value - max : 0;
}

function studs(ldu: number): string {
  const count = Math.round((Math.abs(ldu) / STUD_LDU) * TENTHS) / TENTHS;
  return `${count} ${count === 1 ? "stud" : "studs"}`;
}

function axisText(value: number, min: number, max: number, low: string, high: string): string {
  if (value < min) return `${studs(min - value)} past the ${low} edge`;
  if (value > max) return `${studs(value - max)} past the ${high} edge`;
  return `${studs(value - min)} from the ${low}`;
}

function areaText(
  area: LocationArea,
  x: number,
  z: number,
  inside: string,
  outside: string,
): string {
  const side = contains(area, x, z) ? inside : outside;
  return `${side} ${area.name}, ${axisText(x, area.minX, area.maxX, "left", "right")} and ${axisText(z, area.minZ, area.maxZ, "back", "front")}`;
}

export function locationText(
  x: number,
  z: number,
  regions: ReadonlyArray<PlanRegion>,
  moduleAt?: ModuleAt,
): string {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return "at an unknown location";
  let nearest: LocationArea | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  let edge: LocationArea | null = null;
  for (const region of regions) {
    for (const table of tablesOf(region)) {
      if (x >= table.minX && x < table.maxX && z >= table.minZ && z < table.maxZ) {
        return areaText(table, x, z, "on", "outside");
      }
      if (edge === null && contains(table, x, z)) edge = table;
      const distance = gap(x, table.minX, table.maxX) + gap(z, table.minZ, table.maxZ);
      if (distance < nearestDistance) {
        nearest = table;
        nearestDistance = distance;
      }
    }
  }
  if (edge !== null) return areaText(edge, x, z, "on", "outside");
  if (nearest !== null) return areaText(nearest, x, z, "on", "outside");
  const module = moduleAt?.(x, z) ?? null;
  if (module !== null && contains(module, x, z)) {
    return areaText(module, x, z, "on", "outside");
  }
  let fallback: LocationArea | null = null;
  let fallbackDistance = Number.POSITIVE_INFINITY;
  for (const region of regions) {
    if (region.id === SANDBOX_REGION.id) continue;
    const room = { name: `plan "${region.name}"`, ...roomRect(region) };
    if (contains(room, x, z)) return areaText(room, x, z, "in", "outside");
    const distance = gap(x, room.minX, room.maxX) + gap(z, room.minZ, room.maxZ);
    if (fallback === null || distance < fallbackDistance) {
      fallback = room;
      fallbackDistance = distance;
    }
  }
  if (fallback !== null) return areaText(fallback, x, z, "in", "outside");
  const horizontal = studs(x) === "0 studs" ? null : `${studs(x)} ${x < 0 ? "left" : "right"}`;
  const vertical = studs(z) === "0 studs" ? null : `${studs(z)} ${z < 0 ? "back" : "forward"}`;
  if (horizontal === null && vertical === null) return "at the layout's starting point";
  const offset =
    horizontal === null
      ? vertical
      : vertical === null
        ? horizontal
        : `${horizontal} and ${vertical}`;
  return `${offset} from the layout's starting point`;
}

export function locatedLabel(name: string, location: string): string {
  return `${name} (${location})`;
}
