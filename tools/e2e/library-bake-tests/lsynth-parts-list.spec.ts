import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EditorPage, type LatticePoint } from "../tests/editor-page.ts";

const FREIGHT_LOADING_STATION = fileURLToPath(
  new URL("../../../packages/import/test-data/4557-1.mpd", import.meta.url),
);
const MY_FUEL_PUMP = fileURLToPath(
  new URL("../../../packages/import/test-data/my-fuel-pump.ldr", import.meta.url),
);
const STATION_AT: LatticePoint = { x: 0, z: 0 };
const PUMPS_AT: ReadonlyArray<LatticePoint> = [
  { x: 3200, z: 0 },
  { x: 3200, z: 640 },
];
const BAKE_BUCKET = /\/library-bake\/buckets\//u;
const CSV_ROW = "\r\n";
const NOT_COUNTED_ROW = "not counted (";
const LSYNTH_SEGMENT_ROW = /^(?:[^,]*ls\d+[^,]*|ldraw:75[56]),/iu;
const LSYNTH_SEGMENT_LINE = /(?:[/:]|- )(?:ls\d+|755|756)(?:\.dat)?@\d+$/u;

test("lists 4557-1's LSynth string and a user's own LSynth hose once each, rather than per segment, and counts the set's own parts as the app's full listing serves them from the library bake", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(new URL(request.url()).pathname));
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const station = await editor.importModel(FREIGHT_LOADING_STATION);
  expect(station.status, station.text).toBe("placeable");
  expect(
    requested.some((path) => BAKE_BUCKET.test(path)),
    "the import reads the set's parts outside the bundle from the library bake",
  ).toBe(true);
  await editor.goTo(STATION_AT);
  await editor.placeAt(station.item, STATION_AT);
  await editor.escape();
  const pump = await editor.importModel(MY_FUEL_PUMP);
  expect(pump.status, pump.text).toBe("placeable");
  for (const site of PUMPS_AT) {
    await editor.goTo(site);
    await editor.placeAt(pump.item, site);
    await editor.escape();
  }
  await editor.chooseMode("plan");
  const bom = page.getByRole("region", { name: "Parts list" });
  await expect(bom).toHaveAttribute("data-parts-list", "current");
  await expect(bom.locator("dl")).toHaveCount(1);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    bom
      .getByRole("group", { name: "Whole list" })
      .getByRole("button", { name: "Spreadsheet (.csv)" })
      .click(),
  ]);
  const rows = (await readFile(await download.path(), "utf8")).split(CSV_ROW);
  const shown = async (selector: string): Promise<ReadonlyArray<string>> =>
    bom.locator(selector).allInnerTexts();

  expect({
    headings: await shown(".shopping-group h3"),
    myModels: (await shown(".shopping-line")).map((line) => line.split("\n")),
    partsAndLines: await bom
      .locator("dl > div", { hasText: "Parts placed" })
      .locator("dd")
      .innerText(),
    hosesAndStrings: await shown('[data-kind="lsynth"] li'),
    customParts: await bom.locator('[data-kind="customParts"]').count(),
    segmentsCounted: rows.filter((row) => LSYNTH_SEGMENT_ROW.test(row)),
    notCounted: rows.filter((row) => row.includes(NOT_COUNTED_ROW)),
  }).toEqual({
    headings: ["Sets\n1", "My models\n2"],
    myModels: [
      ["4557-1 Freight Loading Station (1999)", "251 parts each", "× 1"],
      ["my-fuel-pump.ldr", "5 parts each", "× 2"],
    ],
    partsAndLines: "261 in 109 part and colour lines",
    hosesAndStrings: [
      "1× Short Straight String Segment · Black · 4557-1 · 89 segments not counted",
      "2× HOSE_FLEXIBLE_8.5L · Black · my-fuel-pump.ldr · 100 segments not counted",
    ],
    customParts: 0,
    segmentsCounted: [],
    notCounted: [
      `Short Straight String Segment,0,1,,,,,,"not counted (4557-1 Freight Loading Station (1999)): LSynth hose or string, counted once rather than per segment: its 89 segments aren't counted"`,
      `HOSE_FLEXIBLE_8.5L,0,2,,,,,,"not counted (my-fuel-pump.ldr): LSynth hose or string, counted once rather than per segment: its 100 segments aren't counted"`,
    ],
  });

  await bom.getByText("Show sets as parts").click();
  const partLines = await bom
    .locator(".shopping-line")
    .evaluateAll((lines) => lines.map((line) => line.getAttribute("data-line") ?? ""));
  expect({
    headings: await shown(".shopping-group h3"),
    segmentsAsParts: partLines.filter((line) => LSYNTH_SEGMENT_LINE.test(line)),
  }).toEqual({
    headings: ["My models\n2", "Loose parts\n251"],
    segmentsAsParts: [],
  });
});
