import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { attachPierCourseColors, libraryProducedColors } from "./pier-course-colors.ts";

const ids = (rebrickable: string | null) => ({
  rebrickable,
  bricklink: null,
  via: { rebrickable: null, bricklink: null },
});

function course(part: string) {
  return { part, plates: 1, columns: 2, rows: 4 };
}

it("gives each pier course and cap the colours its part's Rebrickable element is produced in, in the library's order, through the crosswalk, and none to a part the crosswalk maps to no element", async () => {
  const produced = libraryProducedColors(
    { rebrickable: ["3001", "3020"], colorCount: [2, 3], colors: [72, 15, 71, 72, 0] },
    {
      parts: {
        "ldraw:3001": ids("3001"),
        "ldraw:3001old": ids("3001"),
        "ldraw:3020": ids("3020"),
        "ldraw:my-custom": ids(null),
      },
    },
  );
  const manifestPath = join(await mkdtemp(join(tmpdir(), "pier-colours-")), "manifest.json");
  await writeFile(
    manifestPath,
    JSON.stringify({
      lod: "standard",
      pierCourses: {
        courses: [course("ldraw:3001old"), course("ldraw:my-custom")],
        stacks: [[0, 1]],
        caps: [course("ldraw:3020")],
        capStacks: [[0, 0]],
      },
    }),
  );

  await attachPierCourseColors(manifestPath, produced);

  expect(JSON.parse(await readFile(manifestPath, "utf8"))).toEqual({
    lod: "standard",
    pierCourses: {
      courses: [
        { ...course("ldraw:3001old"), producedColors: [72, 15] },
        { ...course("ldraw:my-custom"), producedColors: [] },
      ],
      stacks: [[0, 1]],
      caps: [{ ...course("ldraw:3020"), producedColors: [71, 72, 0] }],
      capStacks: [[0, 0]],
    },
  });
});
