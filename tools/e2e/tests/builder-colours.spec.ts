import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const HUT_FILE = "my-crossing-hut.ldr";
const USER_HUT = [
  `0 ${HUT_FILE}, a user's own model of official parts`,
  `0 Name: ${HUT_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "1 15 -20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 15 20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 0 -32 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "",
].join("\n");

const HUTS: ReadonlyArray<LatticePoint> = [
  { x: 300, z: 300 },
  { x: 500, z: 300 },
  { x: 700, z: 300 },
];
const [ADAS_HUT, GRACES_HUT] = HUTS;
const TABLE_FROM: LatticePoint = { x: 0, z: 0 };
const TABLE_TO: LatticePoint = { x: 960, z: 640 };
const LIST_TIMEOUT_MS = 60_000;

function builderKey(page: Page) {
  return page.locator('.canvas-key-group[aria-label="Builders"] li').allInnerTexts();
}

test("a coordinator colours the 2D plan by builder, sees which of a user's own models nobody brings yet, and gives a table to a builder, whose list and printed plan then name it", async ({
  page,
}) => {
  if (!ADAS_HUT || !GRACES_HUT) throw new Error("two owned huts are placed");
  const hutFile = test.info().outputPath(HUT_FILE);
  await writeFile(hutFile, USER_HUT);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const hut = await editor.importModel(hutFile);
  expect(hut.status, hut.text).toBe("placeable");
  for (const spot of HUTS) await editor.placeAt(hut.item, spot);
  await editor.escape();
  await editor.escape();

  await page.locator(".builders-panel > summary").click();
  await expect(page.getByLabel("Colour the 2D plan by builder")).toHaveCount(0);
  for (const name of ["Ada", "Grace"]) {
    await page.locator('.builders-panel input[aria-label="New builder\'s name"]').fill(name);
    await page.getByRole("button", { name: "Add builder" }).click();
  }
  for (const [spot, builder] of [
    [ADAS_HUT, "Ada"],
    [GRACES_HUT, "Grace"],
  ] as const) {
    await editor.select(spot);
    await page.locator(".owner-field select").selectOption({ label: builder });
  }
  await editor.escape();
  await editor.goTo({ x: 480, z: 320 });
  await editor.zoom(900);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  await editor.escape();
  await editor.press("p");
  await page.locator('[data-action="fit-all"]').click();
  await page.screenshot({ path: test.info().outputPath("own-colours.png") });

  await page.getByLabel("Colour the 2D plan by builder").check();
  await page.locator(".canvas-key > summary").click();
  await expect
    .poll(() => builderKey(page))
    .toEqual(["Ada · 1 model", "Grace · 1 model", "No owner · 1 model"]);
  await page.screenshot({ path: test.info().outputPath("builder-colours.png") });

  await editor.chooseMode("plan");
  await page.locator("[data-table] .owner-field select").selectOption({ label: "Grace" });
  await editor.saved();
  await editor.reload();
  await editor.chooseMode("plan");
  await page.getByRole("radio", { name: "By builder" }).check();
  await page.locator('[data-member="1"] .member-open').click({ timeout: LIST_TIMEOUT_MS });
  await expect(page.getByRole("list", { name: "Tables to bring" })).toContainText("Table 1");

  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('select[name="sheet-set"]').selectOption({ label: "Table plan" });
  await sheets.locator('select[name="sheet-format"]').selectOption("svg");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    sheets.getByRole("button", { name: "Download sheet" }).click(),
  ]);
  const printed = await readFile(await file.path(), "utf8");
  await writeFile(test.info().outputPath("table-plan.svg"), printed);
  expect(printed).toContain("Table 1 · brought by Grace");
  expect(printed.match(/Table 1 · brought by Grace/gu)).toHaveLength(2);
});
