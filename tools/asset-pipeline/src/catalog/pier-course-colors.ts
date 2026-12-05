import { readFile, writeFile } from "node:fs/promises";
import type { CrosswalkFile, LibraryPartsFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";

const MeasuredPart = v.looseObject({ part: v.string() });

const MeasuredCourses = v.looseObject({
  pierCourses: v.looseObject({
    courses: v.array(MeasuredPart),
    caps: v.array(MeasuredPart),
  }),
});

const NOTHING_PRODUCED: ReadonlyArray<number> = [];

export type ProducedColumns = Pick<
  LibraryPartsFile["parts"],
  "rebrickable" | "colorCount" | "colors"
>;

export function libraryProducedColors(
  { rebrickable, colorCount, colors }: ProducedColumns,
  crosswalk: Pick<CrosswalkFile, "parts">,
): ReadonlyMap<string, ReadonlyArray<number>> {
  const byRebrickable = new Map<string, ReadonlyArray<number>>();
  let at = 0;
  for (let i = 0; i < rebrickable.length; i++) {
    const count = colorCount[i] ?? 0;
    const element = rebrickable[i] ?? "";
    if (!byRebrickable.has(element)) byRebrickable.set(element, colors.slice(at, at + count));
    at += count;
  }
  const byPart = new Map<string, ReadonlyArray<number>>();
  for (const [part, ids] of Object.entries(crosswalk.parts)) {
    const produced = ids.rebrickable === null ? undefined : byRebrickable.get(ids.rebrickable);
    if (produced) byPart.set(part, produced);
  }
  return byPart;
}

export async function attachPierCourseColors(
  manifestPath: string,
  produced: ReadonlyMap<string, ReadonlyArray<number>>,
): Promise<void> {
  const manifest = decodedOrThrow(
    decode(MeasuredCourses, JSON.parse(await readFile(manifestPath, "utf8"))),
    manifestPath,
  );
  const withColors = (course: v.InferOutput<typeof MeasuredPart>) => ({
    ...course,
    producedColors: produced.get(course.part) ?? NOTHING_PRODUCED,
  });
  const pierCourses = {
    ...manifest.pierCourses,
    courses: manifest.pierCourses.courses.map(withColors),
    caps: manifest.pierCourses.caps.map(withColors),
  };
  await writeFile(manifestPath, `${JSON.stringify({ ...manifest, pierCourses }, null, 2)}\n`);
}
