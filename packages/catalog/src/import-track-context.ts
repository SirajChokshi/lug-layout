import type {
  BundleManifest,
  CompilerVehicles,
  MeasuredPierCourse,
  PierCourse,
} from "@brr/schema/bundle";
import type { ImportPierCourses, ImportTrackContext, ImportTrackRail } from "./part-bundle.ts";

const LDRAW_NAMESPACE = "ldraw:";
const MINUS = "-";

function withMating({
  producedColors: _producedColors,
  mating,
  ...course
}: PierCourse): MeasuredPierCourse[] {
  return mating === undefined ? [] : [{ ...course, mating }];
}

function pierCoursesOf({ courses, caps }: BundleManifest["pierCourses"]): {
  pierCourses?: ImportPierCourses;
} {
  const known = { courses: courses.flatMap(withMating), caps: caps.flatMap(withMating) };
  return known.courses.length === courses.length && known.caps.length === caps.length
    ? { pierCourses: known }
    : {};
}

function libraryReference(partId: string): string | null {
  return partId.startsWith(LDRAW_NAMESPACE) ? partId.slice(LDRAW_NAMESPACE.length) : null;
}

function negated(decimal: string): string {
  return decimal.startsWith(MINUS) ? decimal.slice(MINUS.length) : `${MINUS}${decimal}`;
}

function railsOf(vehicles: CompilerVehicles): ReadonlyArray<ImportTrackRail> {
  const rails = new Map<string, Array<readonly [string, string]>>();
  for (const { railPart, inner, outer } of vehicles.railHeads) {
    const heads = rails.get(railPart) ?? [];
    heads.push([negated(outer), negated(inner)], [inner, outer]);
    rails.set(railPart, heads);
  }
  return [...rails].map(([part, heads]) => ({
    part,
    heads: heads.toSorted((a, b) => Number(a[0]) - Number(b[0])),
  }));
}

export function importTrackContext(
  manifest: Pick<BundleManifest, "trackCatalog" | "trackGate" | "compiler" | "pierCourses">,
): ImportTrackContext | null {
  const { trackCatalog, trackGate } = manifest;
  const vehicles = manifest.compiler?.vehicles;
  if (
    trackCatalog.interlock === undefined ||
    trackGate?.endFaceParts === undefined ||
    vehicles === undefined
  ) {
    return null;
  }
  return {
    catalogParts: [...new Set(trackCatalog.pieces.map((piece) => piece.part))].flatMap(
      (part) => libraryReference(part) ?? [],
    ),
    contactColors: trackCatalog.contactColors ?? [],
    rails: railsOf(vehicles),
    railwayWheelsets: trackGate.railwayWheelsets.flatMap(({ part, wheelset }) => {
      const reference = libraryReference(part);
      return reference === null ? [] : [{ reference, wheelset }];
    }),
    interlock: trackCatalog.interlock,
    endFaceParts: [...trackGate.endFaceParts, ...(trackGate.unsurveyedParts ?? [])],
    placedBy: trackCatalog.placedBy ?? [],
    ...pierCoursesOf(manifest.pierCourses),
  };
}
