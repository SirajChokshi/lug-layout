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
const CUSTOM_DIRECTORY = "brr-custom/";
const NEWLINE = /\r?\n/u;
const SUBFILE_LINE = "1";
const SUBFILE_REFERENCE = 14;

export interface PierCandidate {
  readonly id: string;
  readonly reference: string;
  readonly colors: ReadonlyArray<number>;
}

export function libraryPartReference(partId: string): string | null {
  return partId.startsWith(LDRAW_NAMESPACE)
    ? `${partId.slice(LDRAW_NAMESPACE.length)}${PART_EXTENSION}`
    : null;
}

export function isCustomPart(partId: string): boolean {
  return partId.startsWith(CUSTOM_PART_NAMESPACE);
}

function embeddedName(path: string): string {
  return path.startsWith(CUSTOM_DIRECTORY) ? path.slice(CUSTOM_DIRECTORY.length) : path;
}

function renamed(text: string, names: ReadonlyMap<string, string>): string {
  return text
    .split(NEWLINE)
    .map((line) => {
      const tokens = line.trim().split(/\s+/u);
      if (tokens[0] !== SUBFILE_LINE || tokens.length <= SUBFILE_REFERENCE) return line;
      const reference = tokens
        .slice(SUBFILE_REFERENCE)
        .join(" ")
        .replaceAll("\\", "/")
        .toLowerCase();
      const name = names.get(reference);
      return name === undefined ? line : `${tokens.slice(0, SUBFILE_REFERENCE).join(" ")} ${name}`;
    })
    .join("\n");
}

export function embeddedClosure(
  root: string,
  files: ReadonlyMap<string, string>,
): { readonly reference: string; readonly embedded: ReadonlyArray<EmbeddedFile> } {
  const closure = new Map<string, string>();
  const visit = (path: string): void => {
    const key = path.replaceAll("\\", "/").toLowerCase();
    const text = files.get(key);
    if (text === undefined || closure.has(key)) return;
    closure.set(key, text);
    for (const line of text.split(NEWLINE)) {
      const tokens = line.trim().split(/\s+/u);
      if (tokens[0] === SUBFILE_LINE && tokens.length > SUBFILE_REFERENCE)
        visit(tokens.slice(SUBFILE_REFERENCE).join(" "));
    }
  };
  visit(root);
  const names = new Map([...closure.keys()].map((path) => [path, embeddedName(path)] as const));
  return {
    reference: embeddedName(root),
    embedded: [...closure].map(([path, text]) => ({
      name: embeddedName(path),
      text: renamed(text, names),
    })),
  };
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
  files: ReadonlyMap<string, string>,
): ImportedPierCourses {
  const measured: MeasuredPierCourses = decodedOrThrow(
    decode(TrackGeometryResults["pier-courses"], result),
    "imported pier courses",
  );
  const course = (measuredCourse: MeasuredPierCourse): ImportedPierCourse => {
    const candidate = candidates.get(measuredCourse.part);
    const reference = candidate?.reference ?? libraryPartReference(measuredCourse.part) ?? "";
    const embedded = isCustomPart(measuredCourse.part)
      ? embeddedClosure(reference, files)
      : { reference, embedded: [] };
    return {
      ...measuredCourse,
      colors: candidate?.colors ?? [],
      ...embedded,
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
