import type { IPartBundleLoader } from "@brr/catalog";
import type { ImportedPierCourse, ImportedPierCourses } from "@brr/import";
import {
  CUSTOM_PART_NAMESPACE,
  type BundleLod,
  type MeasuredPierCourse,
  type PierCourse,
  type PierCourses,
} from "@brr/schema/bundle";
import { producedColors } from "./produced-colors.ts";

type KitFile = { readonly name: string; readonly text: string };

type KitBuilder<K> = (courses: PierCourses) => K;
const PIER_PARTS_LOD: BundleLod = "standard";
const LDR_SUFFIX = /\.ldr$/u;
const EMBEDDED_END = "brr-embedded-end.ldr";
const PART_EXTENSION = /\.dat$/u;

type PierWriter<K, S> = (kit: K, stack: S, colors: ReadonlyArray<number>) => KitFile | null;

export interface LearnedPierCourses {
  readonly version: number;
  readonly courses: ReadonlyArray<ImportedPierCourse>;
  readonly caps: ReadonlyArray<ImportedPierCourse>;
  readonly stacks: ReadonlySet<string>;
  readonly capStacks: ReadonlySet<string>;
}

export function pierPair(lower: string, upper: string): string {
  return `${lower}\u0000${upper}`;
}

function mergeCourses(
  known: ReadonlyArray<ImportedPierCourse>,
  added: ReadonlyArray<ImportedPierCourse>,
): ReadonlyArray<ImportedPierCourse> {
  const merged = new Map(known.map((course) => [course.part, course] as const));
  for (const course of added) {
    const before = merged.get(course.part);
    merged.set(
      course.part,
      before === undefined
        ? course
        : {
            ...before,
            colors: [...new Set([...before.colors, ...course.colors])].toSorted((a, b) => a - b),
          },
    );
  }
  return [...merged.values()];
}

function mergePairs(
  known: ReadonlySet<string>,
  added: ReadonlyArray<readonly [string, string]>,
): ReadonlySet<string> {
  return new Set([...known, ...added.map(([lower, upper]) => pierPair(lower, upper))]);
}

export const NO_LEARNED_PIERS: LearnedPierCourses = {
  version: 0,
  courses: [],
  caps: [],
  stacks: new Set(),
  capStacks: new Set(),
};

export function learnedPiers(
  known: LearnedPierCourses,
  added: ImportedPierCourses | undefined,
): LearnedPierCourses {
  const learned = new Set([...known.courses, ...known.caps].map((course) => course.part));
  const unpaired =
    (pairs: ReadonlySet<string>) =>
    ([lower, upper]: readonly [string, string]) =>
      (learned.has(lower) || learned.has(upper)) && !pairs.has(pierPair(lower, upper));
  const newPairs =
    added !== undefined &&
    (added.stacks.some(unpaired(known.stacks)) || added.capStacks.some(unpaired(known.capStacks)));
  if (added === undefined || (added.courses.length === 0 && added.caps.length === 0 && !newPairs)) {
    return known;
  }
  return {
    version: known.version + 1,
    courses: mergeCourses(known.courses, added.courses),
    caps: mergeCourses(known.caps, added.caps),
    stacks: mergePairs(known.stacks, added.stacks),
    capStacks: mergePairs(known.capStacks, added.capStacks),
  };
}

function shippedColors(
  course: PierCourse | MeasuredPierCourse,
  shipped: ReadonlyArray<PierCourse>,
): ReadonlyArray<number> {
  const alike = shipped.filter(
    (other) => other.columns === course.columns && other.rows === course.rows,
  );
  return [
    ...new Set((alike.length > 0 ? alike : shipped).flatMap((other) => other.producedColors)),
  ];
}

function learnedCourse(
  { colors, ...course }: ImportedPierCourse,
  produced: ReadonlyMap<string, ReadonlyArray<number>>,
  shipped: ReadonlyArray<PierCourse>,
): PierCourse {
  const listed = course.part.startsWith(CUSTOM_PART_NAMESPACE)
    ? []
    : (produced.get(course.part) ?? []);
  const own = [...listed, ...colors.filter((color) => !listed.includes(color))];
  return {
    part: course.part,
    plates: course.plates,
    columns: course.columns,
    rows: course.rows,
    centreX: course.centreX,
    centreZ: course.centreZ,
    topSixteenths: course.topSixteenths,
    bottomSixteenths: course.bottomSixteenths,
    producedColors: own.length > 0 ? own : [...shippedColors(course, shipped)],
  };
}

function pairsOf(
  lower: ReadonlyArray<PierCourse>,
  upper: ReadonlyArray<PierCourse>,
  learned: ReadonlySet<string>,
  bundled: ReadonlyArray<readonly [number, number]>,
): Array<[number, number]> {
  const known = new Set(bundled.map(([l, u]) => `${l}:${u}`));
  const pairs: Array<[number, number]> = bundled.map(([l, u]) => [l, u]);
  lower.forEach((below, l) => {
    upper.forEach((above, u) => {
      if (learned.has(pierPair(below.part, above.part)) && !known.has(`${l}:${u}`)) {
        pairs.push([l, u]);
      }
    });
  });
  return pairs;
}

export function withLearnedCourses(
  bundled: PierCourses,
  learned: LearnedPierCourses,
  produced: ReadonlyMap<string, ReadonlyArray<number>>,
): PierCourses {
  const known = new Set([...bundled.courses, ...bundled.caps].map((course) => course.part));
  const added = (courses: ReadonlyArray<ImportedPierCourse>, shipped: ReadonlyArray<PierCourse>) =>
    courses
      .filter((course) => !known.has(course.part))
      .map((course) => learnedCourse(course, produced, shipped));
  const courses = [...bundled.courses, ...added(learned.courses, bundled.courses)];
  const caps = [...bundled.caps, ...added(learned.caps, bundled.caps)];
  return {
    courses,
    stacks: pairsOf(courses, courses, learned.stacks, bundled.stacks),
    caps,
    capStacks: pairsOf(courses, caps, learned.capStacks, bundled.capStacks),
  };
}

export class PierKitBook<K> {
  private produced: Promise<ReadonlyMap<string, ReadonlyArray<number>>> | null = null;
  private pending: Promise<K> | null = null;
  private version = -1;
  private learned: LearnedPierCourses = NO_LEARNED_PIERS;
  current: K | null = null;

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly source: () => LearnedPierCourses,
    private readonly build: KitBuilder<K>,
    private readonly rebuilt: () => void,
  ) {}

  stale(): boolean {
    return this.current === null || this.version !== this.source().version;
  }

  ready(): Promise<K> {
    const learned = this.source();
    if (this.pending === null || learned.version !== this.version) {
      this.version = learned.version;
      this.learned = learned;
      this.current = null;
      const pending: Promise<K> = this.courses(learned).then(
        (table) => {
          const kits = this.build(table);
          if (this.pending === pending) {
            this.current = kits;
            this.rebuilt();
          }
          return kits;
        },
        (error: unknown) => {
          if (this.pending === pending) this.pending = null;
          throw error;
        },
      );
      this.pending = pending;
    }
    return this.pending;
  }

  file<Kit, S extends ReadonlyArray<PierCourse>>(
    kit: Kit,
    stack: S,
    colors: ReadonlyArray<number>,
    write: PierWriter<Kit, ReadonlyArray<PierCourse>>,
  ): KitFile | null {
    const custom = new Map(
      [...this.learned.courses, ...this.learned.caps]
        .filter((course) => course.embedded.length > 0)
        .map((course) => [course.part, course] as const),
    );
    const used = stack.flatMap((course) => custom.get(course.part) ?? []);
    if (used.length === 0) return write(kit, stack, colors);
    const reserved = new Map<string, string>();
    for (const course of used) {
      for (const file of course.embedded) reserved.set(file.name, file.text);
    }
    const written = write(
      kit,
      stack.map((course) => {
        const own = custom.get(course.part);
        return own === undefined
          ? course
          : { ...course, part: own.reference.replace(PART_EXTENSION, "") };
      }),
      colors,
    );
    if (written === null) return null;
    const file = written.name.replace(LDR_SUFFIX, ".mpd");
    const embedded = [...reserved].map(
      ([section, body]) => `0 FILE ${section}\n${body.endsWith("\n") ? body : `${body}\n`}`,
    );
    return {
      name: file,
      text: `0 FILE ${file}\n${written.text}${embedded.join("")}0 FILE ${EMBEDDED_END}\n`,
    };
  }

  private async courses(learned: LearnedPierCourses): Promise<PierCourses> {
    const { pierCourses } = await this.loader.loadManifest(PIER_PARTS_LOD);
    if (learned.version === 0) return pierCourses;
    this.produced ??= this.colorsProduced();
    return withLearnedCourses(pierCourses, learned, await this.produced);
  }

  private async colorsProduced(): Promise<ReadonlyMap<string, ReadonlyArray<number>>> {
    try {
      const [crosswalk, library] = await Promise.all([
        this.loader.loadCrosswalk(PIER_PARTS_LOD),
        this.loader.loadLibraryParts(PIER_PARTS_LOD),
      ]);
      return library ? producedColors(library, crosswalk) : new Map();
    } catch (error) {
      this.produced = null;
      throw error;
    }
  }
}
