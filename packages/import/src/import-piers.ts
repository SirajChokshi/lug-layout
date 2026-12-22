import {
  CUSTOM_PART_NAMESPACE,
  type MeasuredPierCourse,
  type MeasuredPierCourses,
} from "@brr/schema/bundle";
import { TrackGeometryResults } from "@brr/schema/compiler-replies";
import { decode, decodedOrThrow } from "@brr/schema/decode";

export interface EmbeddedFile {
  readonly name: string;
  readonly text: string;
}

export interface ImportedPierCourse extends MeasuredPierCourse {
  readonly colors: ReadonlyArray<number>;
  readonly embedded: ReadonlyArray<EmbeddedFile>;
  readonly reference: string;
}

export interface ImportedPierCourses {
  readonly courses: ReadonlyArray<ImportedPierCourse>;
  readonly stacks: ReadonlyArray<readonly [string, string]>;
  readonly caps: ReadonlyArray<ImportedPierCourse>;
  readonly capStacks: ReadonlyArray<readonly [string, string]>;
}

export const NO_PIER_COURSES: ImportedPierCourses = {
  courses: [],
  stacks: [],
  caps: [],
  capStacks: [],
};

const LDRAW_NAMESPACE = "ldraw:";
const PART_EXTENSION = ".dat";

export interface PierCandidate {
  readonly id: string;
  readonly reference: string;
  readonly colors: ReadonlyArray<number>;
  readonly embedded: ReadonlyArray<EmbeddedFile>;
}

export function libraryPartReference(partId: string): string | null {
  return partId.startsWith(LDRAW_NAMESPACE)
    ? `${partId.slice(LDRAW_NAMESPACE.length)}${PART_EXTENSION}`
    : null;
}

export function isCustomPart(partId: string): boolean {
  return partId.startsWith(CUSTOM_PART_NAMESPACE);
}

function named(
  pairs: ReadonlyArray<readonly [number, number]>,
  lower: ReadonlyArray<MeasuredPierCourse>,
  upper: ReadonlyArray<MeasuredPierCourse>,
): ReadonlyArray<readonly [string, string]> {
  return pairs.flatMap(([below, above]): ReadonlyArray<readonly [string, string]> => {
    const from = lower[below]?.part;
    const to = upper[above]?.part;
    return from === undefined || to === undefined ? [] : [[from, to]];
  });
}

export function importedPierCourses(
  result: unknown,
  candidates: ReadonlyMap<string, PierCandidate>,
): ImportedPierCourses {
  const measured: MeasuredPierCourses = decodedOrThrow(
    decode(TrackGeometryResults["pier-courses"], result),
    "imported pier courses",
  );
  const course = (measuredCourse: MeasuredPierCourse): ImportedPierCourse => {
    const candidate = candidates.get(measuredCourse.part);
    return {
      ...measuredCourse,
      colors: candidate?.colors ?? [],
      reference: candidate?.reference ?? libraryPartReference(measuredCourse.part) ?? "",
      embedded: candidate?.embedded ?? [],
    };
  };
  const own = (pairs: ReadonlyArray<readonly [string, string]>) =>
    pairs.filter(([below, above]) => candidates.has(below) || candidates.has(above));
  return {
    courses: measured.courses.filter((found) => candidates.has(found.part)).map(course),
    stacks: own(named(measured.stacks, measured.courses, measured.courses)),
    caps: measured.caps.filter((found) => candidates.has(found.part)).map(course),
    capStacks: own(named(measured.capStacks, measured.courses, measured.caps)),
  };
}
