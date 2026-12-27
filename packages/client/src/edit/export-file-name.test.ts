import { describe, expect, it } from "vitest";
import { exportFileName, exportFileStem, exportOwnerName } from "./export-file-name.ts";

const FILESYSTEM_FORBIDDEN = /[<>:"/\\|?*\p{Cc}]/u;

describe("export file names", () => {
  it.each([
    { world: "Spring Train Show", qualifiers: [], stem: "Spring-Train-Show" },
    { world: "  ", qualifiers: ["Plan 1"], stem: "world.plan-1" },
    { world: 'a<b>c:d"e/f\\g|h?i*j', qualifiers: [], stem: "a-b-c-d-e-f-g-h-i-j" },
    { world: "...hidden", qualifiers: [".."], stem: "hidden" },
    { world: "CON", qualifiers: ["Plan 1"], stem: "CON-world.plan-1" },
    { world: "lpt1", qualifiers: [], stem: "lpt1-world" },
    {
      world: "東京 Train Show",
      qualifiers: ["Main Plan-fit-a3"],
      stem: "東京-Train-Show.main-plan-fit-a3",
    },
    { world: "Cafe\u0301 Show", qualifiers: ["", "  "], stem: "Caf\u00e9-Show" },
  ])("names $world with $qualifiers as $stem", ({ world, qualifiers, stem }) => {
    expect(exportFileStem(world, ...qualifiers)).toBe(stem);
  });

  it.each([
    { world: "World 1", title: "Spring Train Show", owner: "Spring Train Show" },
    { world: "World 3", title: "  Club Night  ", owner: "Club Night" },
    { world: "World 1 (2)", title: "Club Night", owner: "Club Night" },
    { world: "World 1", title: undefined, owner: "World 1" },
    { world: "World 1", title: " / ", owner: "World 1" },
    { world: "Riverside layout", title: "Spring Train Show", owner: "Riverside layout" },
    { world: "World 1 annex", title: "Spring Train Show", owner: "World 1 annex" },
  ])("names exports of $world with event title $title after $owner", ({ world, title, owner }) => {
    expect(exportOwnerName(world, title)).toBe(owner);
  });

  it("keeps every part within 64 bytes of UTF-8 at a character boundary, so a long world, plan and sheet name stay under the 255-byte file name limit", () => {
    const longest = "ü".repeat(200);
    const name = exportFileName(longest, [longest, longest], "rebrickable.csv");
    const [world = "", plan = "", sheet = ""] = name.split(".");

    expect({
      world: new TextEncoder().encode(world).length,
      plan: new TextEncoder().encode(plan).length,
      sheet: new TextEncoder().encode(sheet).length,
      total: new TextEncoder().encode(name).length <= 255,
      forbidden: FILESYSTEM_FORBIDDEN.test(name),
      whole: name.endsWith(".rebrickable.csv") && !name.includes("\uFFFD"),
    }).toEqual({ world: 64, plan: 64, sheet: 64, total: true, forbidden: false, whole: true });
  });
});
