import {
  AXIS_NEG_Y,
  AXIS_POS_Y,
  GENDER_FEMALE,
  GENDER_MALE,
  pierCourses,
  type ConnectorTable,
  type SnapMating,
  type SnapShapes,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { Vec3 } from "@brr/schema/bundle";
import { cellKey } from "./track-obstacles.ts";

const ORIGIN_INTS = 3;
const X = 0;
const Y = 1;
const Z = 2;
const STUD_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const HALF_STUD_SIXTEENTHS = STUD_SIXTEENTHS / 2;
const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;
const STACKED = 0;
const ONE_PLATE = 1;
const LDRAW_PART_PREFIX = "ldraw:";
const IDENTITY = "1 0 0 0 1 0 0 0 1";
const QUARTER_TURN_ABOUT_Y = "0 0 1 0 1 0 -1 0 0";

export interface PartBounds {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface PierCourse {
  readonly part: string;
  readonly plates: number;
  readonly columns: number;
  readonly rows: number;
  readonly centreX: number;
  readonly centreZ: number;
  readonly topSixteenths: number;
  readonly bottomSixteenths: number;
  readonly studShapes: ReadonlyArray<number>;
  readonly holeShapes: ReadonlyArray<number>;
}

export interface PierFootprint {
  readonly narrow: number;
  readonly wide: number;
}

export interface PierKit {
  readonly footprint: PierFootprint;
  readonly tall: PierCourse;
  readonly short: PierCourse;
}

export interface PierColors {
  readonly tall: number;
  readonly short: number;
}

export interface PierFile {
  readonly name: string;
  readonly text: string;
}

function extremeY(table: ConnectorTable, gender: number, axis: number, highest: boolean): number {
  let found = highest ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] !== gender || table.axis[c] !== axis) continue;
    const y = table.origin[c * ORIGIN_INTS + Y] ?? 0;
    found = highest ? Math.max(found, y) : Math.min(found, y);
  }
  return found;
}

function facing(table: ConnectorTable, gender: number, axis: number, y: number): number[] {
  const found: number[] = [];
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] !== gender || table.axis[c] !== axis) continue;
    if (table.origin[c * ORIGIN_INTS + Y] === y) found.push(c);
  }
  return found;
}

function at(table: ConnectorTable, connector: number, coordinate: number): number {
  return table.origin[connector * ORIGIN_INTS + coordinate] ?? 0;
}

function evenPitch(values: ReadonlyArray<number>): boolean {
  for (let i = 1; i < values.length; i++) {
    if ((values[i] ?? 0) - (values[i - 1] ?? 0) !== STUD_SIXTEENTHS) return false;
  }
  return true;
}

function sortedUnique(values: ReadonlyArray<number>): ReadonlyArray<number> {
  return [...new Set(values)].toSorted((a, b) => a - b);
}

function inside(value: number, low: number, high: number): boolean {
  return value > low && value < high;
}

function vertical(axis: number): boolean {
  return axis === AXIS_POS_Y || axis === AXIS_NEG_Y;
}

interface StudGrid {
  readonly columns: number;
  readonly rows: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

function studGrid(table: ConnectorTable, studs: ReadonlyArray<number>): StudGrid | null {
  const xs = sortedUnique(studs.map((s) => at(table, s, X)));
  const zs = sortedUnique(studs.map((s) => at(table, s, Z)));
  const cells = new Set(studs.map((s) => `${at(table, s, X)},${at(table, s, Z)}`));
  if (cells.size !== studs.length || studs.length !== xs.length * zs.length) return null;
  if (!evenPitch(xs) || !evenPitch(zs)) return null;
  return {
    columns: xs.length,
    rows: zs.length,
    minX: (xs[0] ?? 0) - HALF_STUD_SIXTEENTHS,
    maxX: (xs.at(-1) ?? 0) + HALF_STUD_SIXTEENTHS,
    minZ: (zs[0] ?? 0) - HALF_STUD_SIXTEENTHS,
    maxZ: (zs.at(-1) ?? 0) + HALF_STUD_SIXTEENTHS,
  };
}

function boundSixteenths(ldu: number | undefined): number {
  return (ldu ?? Number.NaN) * SIXTEENTHS_PER_LDU;
}

function boundsAreGrid(bounds: PartBounds, grid: StudGrid, top: number, bottom: number): boolean {
  return (
    boundSixteenths(bounds.min[X]) === grid.minX &&
    boundSixteenths(bounds.max[X]) === grid.maxX &&
    boundSixteenths(bounds.min[Z]) === grid.minZ &&
    boundSixteenths(bounds.max[Z]) === grid.maxZ &&
    boundSixteenths(bounds.max[Y]) === top &&
    boundSixteenths(bounds.min[Y]) === bottom
  );
}

function seatsUnder(
  table: ConnectorTable,
  studs: ReadonlyArray<number>,
  holes: ReadonlyArray<number>,
  mating: SnapMating,
): ReadonlyArray<number> | null {
  const seats: number[] = [];
  for (const s of studs) {
    const seat = holes.find(
      (h) =>
        at(table, h, X) === at(table, s, X) &&
        at(table, h, Z) === at(table, s, Z) &&
        mating.engages(table.shape[s] ?? 0, table.shape[h] ?? 0, STACKED),
    );
    if (seat === undefined) return null;
    seats.push(seat);
  }
  return seats;
}

function plain(
  table: ConnectorTable,
  faces: ReadonlySet<number>,
  grid: StudGrid,
  bottom: number,
  reach: number,
): boolean {
  for (let c = 0; c < table.count; c++) {
    if (faces.has(c)) continue;
    const y = at(table, c, Y);
    const internal =
      vertical(table.axis[c] ?? 0) &&
      inside(at(table, c, X), grid.minX, grid.maxX) &&
      inside(at(table, c, Z), grid.minZ, grid.maxZ) &&
      y >= bottom &&
      y <= reach;
    if (!internal) return false;
  }
  return true;
}

export function pierCourse(
  part: string,
  table: ConnectorTable,
  bounds: PartBounds,
  mating: SnapMating,
  shapes: SnapShapes,
): PierCourse | null {
  if (table.unreadable.length > 0) return null;
  const top = extremeY(table, GENDER_MALE, AXIS_POS_Y, true);
  const bottom = extremeY(table, GENDER_FEMALE, AXIS_NEG_Y, false);
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) return null;
  const height = top - bottom;
  if (height <= 0 || height % PLATE_SIXTEENTHS !== 0) return null;
  const studs = facing(table, GENDER_MALE, AXIS_POS_Y, top);
  const holes = facing(table, GENDER_FEMALE, AXIS_NEG_Y, bottom);
  const grid = studGrid(table, studs);
  if (!grid || !boundsAreGrid(bounds, grid, top, bottom)) return null;
  const seats = seatsUnder(table, studs, holes, mating);
  if (!seats) return null;
  let reach = top;
  for (const s of studs) {
    reach = Math.max(reach, top + shapes.length(table.shape[s] ?? 0) * SIXTEENTHS_PER_LDU);
  }
  if (!plain(table, new Set([...studs, ...holes]), grid, bottom, reach)) return null;
  return {
    part,
    plates: height / PLATE_SIXTEENTHS,
    columns: grid.columns,
    rows: grid.rows,
    centreX: (grid.minX + grid.maxX) / 2,
    centreZ: (grid.minZ + grid.maxZ) / 2,
    topSixteenths: top,
    bottomSixteenths: bottom,
    studShapes: sortedUnique(studs.map((s) => table.shape[s] ?? 0)),
    holeShapes: sortedUnique(seats.map((h) => table.shape[h] ?? 0)),
  };
}

function stacksOn(upper: PierCourse, lower: PierCourse, mating: SnapMating): boolean {
  return lower.studShapes.every((stud) =>
    upper.holeShapes.every((hole) => mating.engages(stud, hole, STACKED)),
  );
}

function footprintOf(course: PierCourse): PierFootprint {
  return {
    narrow: Math.min(course.columns, course.rows),
    wide: Math.max(course.columns, course.rows),
  };
}

function footprintKey({ narrow, wide }: PierFootprint): string {
  return `${narrow}x${wide}`;
}

function byId(a: PierCourse, b: PierCourse): number {
  return a.part < b.part ? -1 : a.part > b.part ? 1 : 0;
}

export function pierKits(
  courses: ReadonlyArray<PierCourse>,
  mating: SnapMating,
): ReadonlyArray<PierKit> {
  const byFootprint = new Map<string, PierCourse[]>();
  for (const course of courses) {
    const key = footprintKey(footprintOf(course));
    byFootprint.set(key, [...(byFootprint.get(key) ?? []), course]);
  }
  const kits: PierKit[] = [];
  for (const group of byFootprint.values()) {
    const [short] = group.filter((course) => course.plates === ONE_PLATE).toSorted(byId);
    if (!short) continue;
    const [tall] = group
      .filter((course) => stacksOn(short, course, mating))
      .toSorted((a, b) => b.plates - a.plates || byId(a, b));
    if (tall) kits.push({ footprint: footprintOf(short), tall, short });
  }
  return kits.toSorted(
    (a, b) =>
      b.footprint.narrow * b.footprint.wide - a.footprint.narrow * a.footprint.wide ||
      b.footprint.narrow - a.footprint.narrow,
  );
}

function liesOn(
  cells: ReadonlySet<number>,
  x: number,
  z: number,
  columns: number,
  rows: number,
): boolean {
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      if (!cells.has(cellKey(x + i, z + j))) return false;
    }
  }
  return true;
}

export function pierKitFor(kits: ReadonlyArray<PierKit>, antiStuds: Int32Array): PierKit | null {
  const cells = new Set<number>();
  for (let i = 0; i < antiStuds.length; i += 2) {
    cells.add(cellKey(antiStuds[i] ?? 0, antiStuds[i + 1] ?? 0));
  }
  for (const kit of kits) {
    const { narrow, wide } = kit.footprint;
    for (let i = 0; i < antiStuds.length; i += 2) {
      const x = antiStuds[i] ?? 0;
      const z = antiStuds[i + 1] ?? 0;
      if (liesOn(cells, x, z, narrow, wide) || liesOn(cells, x, z, wide, narrow)) return kit;
    }
  }
  return null;
}

export function pierColors(
  kit: PierKit,
  trackColor: number | null,
  produced: (part: string) => ReadonlyArray<number>,
): PierColors | null {
  const tall = produced(kit.tall.part);
  const short = produced(kit.short.part);
  if (trackColor !== null && tall.includes(trackColor) && short.includes(trackColor)) {
    return { tall: trackColor, short: trackColor };
  }
  const [tallColor] = tall;
  const [shortColor] = short;
  return tallColor === undefined || shortColor === undefined
    ? null
    : { tall: tallColor, short: shortColor };
}

function lduText(sixteenths: number): string {
  return `${sixteenths / SIXTEENTHS_PER_LDU + 0}`;
}

function courseLine(
  course: PierCourse,
  frame: PierCourse,
  color: number,
  offsetSixteenths: number,
): string {
  const turned = course.columns !== frame.columns;
  const centreX = turned ? course.centreZ : course.centreX;
  const centreZ = turned ? -course.centreX : course.centreZ;
  const x = lduText(frame.centreX - centreX);
  const y = lduText(-offsetSixteenths);
  const z = lduText(frame.centreZ - centreZ);
  const rotation = turned ? QUARTER_TURN_ABOUT_Y : IDENTITY;
  const file = `${course.part.replace(LDRAW_PART_PREFIX, "")}.dat`;
  return `1 ${color} ${x} ${y} ${z} ${rotation} ${file}`;
}

function pierFileName(kit: PierKit, heightPlates: number): string {
  return `track-pier-${footprintKey(kit.footprint)}-${heightPlates}-plates.ldr`;
}

export function pierFile(kit: PierKit, colors: PierColors, heightPlates: number): PierFile | null {
  const courses = pierCourses(heightPlates, kit.tall.plates, kit.short.plates);
  if (!courses) return null;
  const stack = [
    ...Array.from({ length: courses.tall }, () => [kit.tall, colors.tall] as const),
    ...Array.from({ length: courses.short }, () => [kit.short, colors.short] as const),
  ];
  const name = pierFileName(kit, heightPlates);
  const { narrow, wide } = kit.footprint;
  const lines = [
    `0 Track pier ${narrow} x ${wide}, ${heightPlates} plates`,
    `0 Name: ${name}`,
    "0 Author: Brick Railroad",
  ];
  const [first] = stack;
  if (!first) return null;
  const frame = first[0];
  let offset = 0;
  let below: PierCourse | null = null;
  for (const [course, color] of stack) {
    if (below) offset += below.topSixteenths - course.bottomSixteenths;
    lines.push(courseLine(course, frame, color, offset));
    below = course;
  }
  return { name, text: `${lines.join("\n")}\n` };
}
