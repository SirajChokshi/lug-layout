import { pierCourses } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { PierCourse, PierCourses } from "@brr/schema/bundle";

const ONE_PLATE = 1;
const STACKS = 1;
const LDRAW_PART_PREFIX = "ldraw:";
const IDENTITY = "1 0 0 0 1 0 0 0 1";
const QUARTER_TURN_ABOUT_Y = "0 0 1 0 1 0 -1 0 0";

export type { PierCourse };

interface PierFootprint {
  readonly narrow: number;
  readonly wide: number;
}

export interface PierKit {
  readonly footprint: PierFootprint;
  readonly courses: ReadonlyArray<PierCourse>;
  readonly stacking: Uint8Array;
  readonly caps: ReadonlyArray<PierCourse>;
  readonly capStacking: Uint8Array;
}

export interface PierFile {
  readonly name: string;
  readonly text: string;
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

interface IndexedCourse {
  readonly index: number;
  readonly course: PierCourse;
}

function stackKey(lower: number, upper: number): string {
  return `${lower}:${upper}`;
}

function groupedByFootprint(courses: ReadonlyArray<PierCourse>): Map<string, IndexedCourse[]> {
  const byFootprint = new Map<string, IndexedCourse[]>();
  courses.forEach((course, index) => {
    if (course.producedColors.length === 0) return;
    const key = footprintKey(footprintOf(course));
    byFootprint.set(key, [...(byFootprint.get(key) ?? []), { index, course }]);
  });
  return byFootprint;
}

function pairsOf(pairs: ReadonlyArray<readonly [number, number]>): ReadonlySet<string> {
  return new Set(pairs.map(([lower, upper]) => stackKey(lower, upper)));
}

export function pierKits({
  courses,
  stacks,
  caps,
  capStacks,
}: PierCourses): ReadonlyArray<PierKit> {
  const stacked = pairsOf(stacks);
  const capped = pairsOf(capStacks);
  const capsByFootprint = groupedByFootprint(caps);
  const kits: PierKit[] = [];
  for (const [key, group] of groupedByFootprint(courses)) {
    const ordered = group.toSorted((a, b) => tallerThenById(a.course, b.course));
    const [first] = ordered;
    if (!first || !ordered.some(({ course }) => course.plates === ONE_PLATE)) continue;
    const stacking = new Uint8Array(ordered.length * ordered.length);
    ordered.forEach((lower, i) => {
      ordered.forEach((upper, j) => {
        if (stacked.has(stackKey(lower.index, upper.index))) {
          stacking[i * ordered.length + j] = STACKS;
        }
      });
    });
    const fitting = (capsByFootprint.get(key) ?? [])
      .filter((cap) => ordered.some((lower) => capped.has(stackKey(lower.index, cap.index))))
      .toSorted((a, b) => tallerThenById(a.course, b.course));
    const capStacking = new Uint8Array(fitting.length * ordered.length);
    fitting.forEach((cap, c) => {
      ordered.forEach((lower, i) => {
        if (capped.has(stackKey(lower.index, cap.index))) {
          capStacking[c * ordered.length + i] = STACKS;
        }
      });
    });
    kits.push({
      footprint: footprintOf(first.course),
      courses: ordered.map(({ course }) => course),
      stacking,
      caps: fitting.map(({ course }) => course),
      capStacking,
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
): ReadonlyArray<PierCourse> | null {
  const { caps, capStacking, courses } = kit;
  for (let c = 0; c < caps.length; c++) {
    const cap = caps[c];
    if (!cap) continue;
    const below = heightPlates - cap.plates;
    if (below === 0) return [cap];
    const stack = below > 0 ? pierStack(kit, below) : null;
    const top = stack?.at(-1);
    if (stack && top && capStacking[c * courses.length + courses.indexOf(top)] === STACKS) {
      return [...stack, cap];
    }
  }
  return null;
}

function flatTopped(kit: PierKit, stack: ReadonlyArray<PierCourse>): boolean {
  const top = stack.at(-1);
  return top !== undefined && kit.caps.includes(top);
}

export function pierColors(
  stack: ReadonlyArray<PierCourse>,
  trackColor: number | null,
): ReadonlyArray<number> | null {
  if (trackColor !== null && stack.every((course) => course.producedColors.includes(trackColor))) {
    return stack.map(() => trackColor);
  }
  const mostProduced = stack.map(({ producedColors: [first] }) => first);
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
  const flat = flatTopped(kit, stack);
  const name = pierFileName(kit, heightPlates, flat);
  const { narrow, wide } = kit.footprint;
  const lines = [
    `0 Track pier ${narrow} x ${wide}, ${heightPlates} ${heightPlates === 1 ? "plate" : "plates"}${flat ? ", flat top" : ""}`,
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
