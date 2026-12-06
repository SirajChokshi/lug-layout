import type { PartAsset, PartMesh } from "@brr/catalog";
import {
  AXIS_NEG_Y,
  AXIS_POS_Y,
  GENDER_FEMALE,
  GENDER_MALE,
  pierCourses,
  sidesClosed,
  type ConnectorTable,
  type SixteenthBox,
  type SnapMating,
  type SnapShapes,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import type { PartTopSurface, Vec3 } from "@brr/schema/bundle";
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
const TRIANGLE_CORNERS = 3;
const STUD_X_UP = 1;
const STUD_Y_UP = 5;
const STUD_Z_UP = 9;
const STUD_X = 3;
const STUD_Y = 7;
const STUD_Z = 11;
const VERTEX_FLOATS = 3;
const STACKS = 1;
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
  readonly courses: ReadonlyArray<PierCourse>;
  readonly stacking: Uint8Array;
  readonly caps: ReadonlyArray<PierCourse>;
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

const FLAT_CELL = "f";

function atCellCentre(sixteenths: number, edge: number): boolean {
  return (sixteenths - edge - HALF_STUD_SIXTEENTHS) % STUD_SIXTEENTHS === 0;
}

function flatOverGrid(surface: PartTopSurface, grid: StudGrid, top: number): boolean {
  const [originX, originZ] = surface.origin;
  const [columns, rows] = surface.size;
  return (
    surface.top === top &&
    originX === grid.minX &&
    originZ === grid.minZ &&
    columns === grid.columns &&
    rows === grid.rows &&
    surface.cells.every((row) => [...row].every((cell) => cell === FLAT_CELL))
  );
}

export function pierCap(
  part: string,
  table: ConnectorTable,
  bounds: PartBounds,
  surface: PartTopSurface | null,
): PierCourse | null {
  if (table.unreadable.length > 0 || !surface) return null;
  if (Number.isFinite(extremeY(table, GENDER_MALE, AXIS_POS_Y, true))) return null;
  const bottom = extremeY(table, GENDER_FEMALE, AXIS_NEG_Y, false);
  const top = boundSixteenths(bounds.max[Y]);
  if (!Number.isFinite(bottom) || !Number.isFinite(top)) return null;
  const height = top - bottom;
  if (height <= 0 || height % PLATE_SIXTEENTHS !== 0) return null;
  const holes = facing(table, GENDER_FEMALE, AXIS_NEG_Y, bottom).filter(
    (h) =>
      atCellCentre(at(table, h, X), boundSixteenths(bounds.min[X])) &&
      atCellCentre(at(table, h, Z), boundSixteenths(bounds.min[Z])),
  );
  const grid = studGrid(table, holes);
  if (!grid || !boundsAreGrid(bounds, grid, top, bottom)) return null;
  if (!flatOverGrid(surface, grid, top)) return null;
  if (!plain(table, new Set(holes), grid, bottom, top)) return null;
  return {
    part,
    plates: height / PLATE_SIXTEENTHS,
    columns: grid.columns,
    rows: grid.rows,
    centreX: (grid.minX + grid.maxX) / 2,
    centreZ: (grid.minZ + grid.maxZ) / 2,
    topSixteenths: top,
    bottomSixteenths: bottom,
    studShapes: [],
    holeShapes: sortedUnique(holes.map((h) => table.shape[h] ?? 0)),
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

function tallerThenById(a: PierCourse, b: PierCourse): number {
  return b.plates - a.plates || byId(a, b);
}

function groupedByFootprint(courses: ReadonlyArray<PierCourse>): Map<string, PierCourse[]> {
  const byFootprint = new Map<string, PierCourse[]>();
  for (const course of courses) {
    const key = footprintKey(footprintOf(course));
    byFootprint.set(key, [...(byFootprint.get(key) ?? []), course]);
  }
  return byFootprint;
}

export function pierKits(
  courses: ReadonlyArray<PierCourse>,
  mating: SnapMating,
  caps: ReadonlyArray<PierCourse> = [],
): ReadonlyArray<PierKit> {
  const capsByFootprint = groupedByFootprint(caps);
  const kits: PierKit[] = [];
  for (const [key, group] of groupedByFootprint(courses)) {
    const ordered = group.toSorted(tallerThenById);
    const [first] = ordered;
    if (!first || !ordered.some((course) => course.plates === ONE_PLATE)) continue;
    const stacking = new Uint8Array(ordered.length * ordered.length);
    ordered.forEach((lower, i) => {
      ordered.forEach((upper, j) => {
        if (stacksOn(upper, lower, mating)) stacking[i * ordered.length + j] = STACKS;
      });
    });
    const fitting = (capsByFootprint.get(key) ?? []).filter((cap) =>
      ordered.some((lower) => stacksOn(cap, lower, mating)),
    );
    kits.push({
      footprint: footprintOf(first),
      courses: ordered,
      stacking,
      caps: fitting.toSorted(tallerThenById),
    });
  }
  return kits.toSorted(
    (a, b) =>
      b.footprint.narrow * b.footprint.wide - a.footprint.narrow * a.footprint.wide ||
      b.footprint.narrow - a.footprint.narrow,
  );
}

export function pierStack(kit: PierKit, heightPlates: number): ReadonlyArray<PierCourse> | null {
  const { courses, stacking } = kit;
  const stack = pierCourses(
    heightPlates,
    courses.map((course) => course.plates),
    (lower, upper) => stacking[lower * courses.length + upper] === STACKS,
  );
  return stack && stack.flatMap((index) => courses[index] ?? []);
}

export function flatPierStack(
  kit: PierKit,
  heightPlates: number,
  mating: SnapMating,
): ReadonlyArray<PierCourse> | null {
  for (const cap of kit.caps) {
    const below = heightPlates - cap.plates;
    if (below === 0) return [cap];
    const stack = below > 0 ? pierStack(kit, below) : null;
    const top = stack?.at(-1);
    if (stack && top && stacksOn(cap, top, mating)) return [...stack, cap];
  }
  return null;
}

function courseBox(course: PierCourse): SixteenthBox {
  const halfWidth = (course.columns * STUD_SIXTEENTHS) / 2;
  const halfDepth = (course.rows * STUD_SIXTEENTHS) / 2;
  return {
    minX: course.centreX - halfWidth,
    maxX: course.centreX + halfWidth,
    minY: course.bottomSixteenths,
    maxY: course.topSixteenths,
    minZ: course.centreZ - halfDepth,
    maxZ: course.centreZ + halfDepth,
  };
}

function meshTriangles(mesh: PartMesh): Float32Array {
  const corners = mesh.groups.reduce(
    (sum, group) => sum + group.indices.length - (group.indices.length % TRIANGLE_CORNERS),
    0,
  );
  const triangles = new Float32Array(corners * VERTEX_FLOATS);
  let written = 0;
  for (const { indices } of mesh.groups) {
    const whole = indices.length - (indices.length % TRIANGLE_CORNERS);
    for (let i = 0; i < whole; i++) {
      const vertex = (indices[i] ?? 0) * VERTEX_FLOATS;
      triangles[written++] = mesh.positions[vertex + X] ?? 0;
      triangles[written++] = mesh.positions[vertex + Y] ?? 0;
      triangles[written++] = mesh.positions[vertex + Z] ?? 0;
    }
  }
  return triangles;
}

function gridCells(course: PierCourse): ReadonlySet<string> {
  const box = courseBox(course);
  const cells = new Set<string>();
  for (let column = 0; column < course.columns; column++) {
    for (let row = 0; row < course.rows; row++) {
      const x = box.minX + HALF_STUD_SIXTEENTHS + column * STUD_SIXTEENTHS;
      const z = box.minZ + HALF_STUD_SIXTEENTHS + row * STUD_SIXTEENTHS;
      cells.add(`${x},${z}`);
    }
  }
  return cells;
}

function topStudCells(course: PierCourse, studMatrices: Float32Array): ReadonlyArray<string> {
  const cells: string[] = [];
  for (let n = 0; n + INSTANCE_MATRIX_FLOATS <= studMatrices.length; n += INSTANCE_MATRIX_FLOATS) {
    const upright =
      studMatrices[n + STUD_X_UP] === 0 &&
      studMatrices[n + STUD_Z_UP] === 0 &&
      (studMatrices[n + STUD_Y_UP] ?? 0) > 0;
    const y = (studMatrices[n + STUD_Y] ?? 0) * SIXTEENTHS_PER_LDU;
    if (!upright || y !== course.topSixteenths) continue;
    const x = (studMatrices[n + STUD_X] ?? 0) * SIXTEENTHS_PER_LDU;
    const z = (studMatrices[n + STUD_Z] ?? 0) * SIXTEENTHS_PER_LDU;
    cells.push(`${x},${z}`);
  }
  return cells;
}

function studsFillTop(course: PierCourse, studMatrices: Float32Array): boolean {
  const grid = gridCells(course);
  const studs = topStudCells(course, studMatrices);
  return (
    studs.length === grid.size &&
    new Set(studs).size === grid.size &&
    studs.every((cell) => grid.has(cell))
  );
}

export function solidCourse(
  course: PierCourse,
  part: Pick<PartAsset, "mesh" | "studMatrices">,
): boolean {
  const top =
    course.studShapes.length === 0
      ? topStudCells(course, part.studMatrices).length === 0
      : studsFillTop(course, part.studMatrices);
  return top && sidesClosed(meshTriangles(part.mesh), courseBox(course));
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
  stack: ReadonlyArray<PierCourse>,
  trackColor: number | null,
  produced: (part: string) => ReadonlyArray<number>,
): ReadonlyArray<number> | null {
  const colors = stack.map((course) => produced(course.part));
  if (trackColor !== null && colors.every((offered) => offered.includes(trackColor))) {
    return stack.map(() => trackColor);
  }
  const mostProduced = colors.map(([first]) => first);
  return mostProduced.every((color) => color !== undefined)
    ? mostProduced.flatMap((color) => color ?? [])
    : null;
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

export function flatTopped(stack: ReadonlyArray<PierCourse>): boolean {
  return stack.at(-1)?.studShapes.length === 0;
}

function pierFileName(kit: PierKit, heightPlates: number, flat: boolean): string {
  const top = flat ? "-flat" : "";
  return `track-pier-${footprintKey(kit.footprint)}-${heightPlates}-plates${top}.ldr`;
}

export function pierFile(
  kit: PierKit,
  stack: ReadonlyArray<PierCourse>,
  colors: ReadonlyArray<number>,
): PierFile | null {
  const [frame] = stack;
  if (!frame || colors.length !== stack.length) return null;
  const heightPlates = stack.reduce((sum, course) => sum + course.plates, 0);
  const flat = flatTopped(stack);
  const name = pierFileName(kit, heightPlates, flat);
  const { narrow, wide } = kit.footprint;
  const lines = [
    `0 Track pier ${narrow} x ${wide}, ${heightPlates} plates${flat ? ", flat top" : ""}`,
    `0 Name: ${name}`,
    "0 Author: Brick Railroad",
  ];
  let offset = 0;
  for (let i = 0; i < stack.length; i++) {
    const course = stack[i];
    const below = stack[i - 1];
    if (!course) continue;
    if (below) offset += below.topSixteenths - course.bottomSixteenths;
    lines.push(courseLine(course, frame, colors[i] ?? 0, offset));
  }
  return { name, text: `${lines.join("\n")}\n` };
}
