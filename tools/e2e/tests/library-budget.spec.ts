import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, NINE_VOLT_TRACK } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const NINE_VOLT_STRAIGHT = "track-piece:ldraw:74746";
const DARK_GREY_NINE_VOLT = `${NINE_VOLT_TRACK}@8`;
const BUDGET_CSV = [
  "Part,Color,Quantity",
  "3811,2,2",
  "3001,4,4",
  "3003,1,2",
  "3024,15,3",
  "",
].join("\n");

function customCottage(): string {
  return [
    "0 Custom cottage built for the library budget test",
    "0 Name: library-budget-cottage.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    "1 4 -280 -24 -280 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 -160 -24 -280 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 15 200 -8 -200 1 0 0 0 1 0 0 0 1 3024.dat",
    "",
  ].join("\n");
}

async function loadBudget(page: Page, file: string): Promise<void> {
  const partsList = page.locator("details.bom-fold");
  if ((await partsList.getAttribute("open")) === null) await partsList.locator("> summary").click();
  await page.locator('.own-vs-buy input[type="file"]').setInputFiles(file);
  await expect(page.locator(".own-vs-buy")).toHaveAttribute("data-owned", "11");
}

test("once a parts budget is loaded, library parts, track and an imported custom model show what placing one more still costs from the budget left after the layout, and follow placements and undo", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const model = test.info().outputPath("library-budget-cottage.ldr");
  await writeFile(model, customCottage());
  const budget = test.info().outputPath("budget.csv");
  await writeFile(budget, BUDGET_CSV);
  const imported = await editor.importModel(model);
  await editor.escape();
  const palette = page.locator(".palette");
  await expect(palette.locator("[data-library-budget]")).toHaveCount(0);

  await loadBudget(page, budget);
  const baseplate = palette.locator(`[data-library-budget="${GREEN_BASEPLATE}"]`);
  const cottage = palette.locator(`[data-library-budget="${imported.item}"]`);
  const cottageTile = palette.locator(`.palette-item-row [data-item="${imported.item}"]`);
  const baseplateTile = palette.locator(`[data-item="${GREEN_BASEPLATE}"]`);
  await baseplateTile.scrollIntoViewIfNeeded();
  await expect(baseplate).toHaveText("2 left");
  await cottageTile.scrollIntoViewIfNeeded();
  await expect(cottage).toHaveText("All owned");

  const set = palette.locator('.palette-item-row [data-item^="omr:"]').first();
  await set.scrollIntoViewIfNeeded();
  const setId = (await set.getAttribute("data-item")) ?? "";
  await expect(palette.locator(`[data-library-budget="${setId}"]`)).toHaveAttribute(
    "data-to-buy",
    /^[1-9]\d*$/u,
  );

  await editor.placeAt(GREEN_BASEPLATE, { x: 0, z: 0 });
  await baseplateTile.scrollIntoViewIfNeeded();
  await expect(baseplate).toHaveText("1 left");
  await cottageTile.scrollIntoViewIfNeeded();
  await expect(cottage).toHaveText("All owned");

  await editor.placeAt(GREEN_BASEPLATE, { x: 640, z: 0 });
  await editor.escape();
  await baseplateTile.scrollIntoViewIfNeeded();
  await expect(baseplate).toHaveText("1 to buy");
  await cottageTile.scrollIntoViewIfNeeded();
  await expect(cottage).toHaveText("1 to buy");

  await editor.placeAt(imported.item, { x: 0, z: 640 });
  await editor.escape();
  await expect(cottage).toHaveText("1 to buy");
  await editor.undo();
  await editor.undo();
  await baseplateTile.scrollIntoViewIfNeeded();
  await expect(baseplate).toHaveText("1 left");
  await cottageTile.scrollIntoViewIfNeeded();
  await expect(cottage).toHaveText("All owned");

  await editor.chooseTrackSystem(NINE_VOLT_TRACK);
  const track = palette.locator(".palette-pieces [data-library-budget]").first();
  await expect(track).toHaveText("1 to buy");

  const straightBudget = test.info().outputPath("straights.csv");
  await writeFile(straightBudget, "Part,Color,Quantity\n74746,72,2\n");
  await page.locator('.own-vs-buy input[type="file"]').setInputFiles(straightBudget);
  const straight = palette.locator(`[data-library-budget="${NINE_VOLT_STRAIGHT}"]`);
  const straightPiece = palette.locator(`.palette-pieces [data-item="${NINE_VOLT_STRAIGHT}"]`);
  await straightPiece.scrollIntoViewIfNeeded();
  await expect(straight).toHaveText("2 left");
  await editor.chooseTrackSystem(DARK_GREY_NINE_VOLT);
  await straightPiece.scrollIntoViewIfNeeded();
  await expect(straight).toHaveText("1 to buy");
  await editor.chooseTrackSystem(NINE_VOLT_TRACK);
  await straightPiece.scrollIntoViewIfNeeded();
  await expect(straight).toHaveText("2 left");

  await editor.searchPalette("brick 2 x 4");
  const searched = palette.locator('.library-part[data-library-part="3001"] [data-library-budget]');
  await expect(searched).toHaveAttribute("data-parts", "1");

  await page.locator(".own-vs-buy").getByRole("button", { name: "Forget" }).click();
  await expect(palette.locator("[data-library-budget]")).toHaveCount(0);
});

const PINNED_LIBRARY = new URL("../../../.cache/ldraw/", import.meta.url);
const GEOMETRY_LINE = /^(?:[1-5] |0 BFC (?!CERTIFY))/u;

async function ownBrickWall(): Promise<string> {
  const brick = (await readFile(new URL("parts/3001.dat", PINNED_LIBRARY), "utf8"))
    .split(/\r?\n/u)
    .filter((line) => GEOMETRY_LINE.test(line));
  return [
    "0 FILE own-brick-wall.ldr",
    "0 Wall of an own brick, a red 2 x 4 and a part nobody has",
    "0 Name: own-brick-wall.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LDRAW_ORG Model",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 my-brick.dat",
    "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 99999zz.dat",
    "0 NOFILE",
    "0 FILE my-brick.dat",
    "0 Custom part my-brick.dat",
    "0 Name: my-brick.dat",
    "0 Author: lug-layout e2e (generated at test time) [James Jessiman]",
    "0 !LDRAW_ORG Unofficial_Part",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "0 !HISTORY 2026-11-20 [lug-layout] Modified from LDraw parts/3001.dat: renamed",
    "0 BFC CERTIFY CCW",
    ...brick,
    "0 NOFILE",
    "",
  ].join("\n");
}

test("a builder's model that holds an own custom part and a part nobody makes says those can't be bought instead of reading as owned", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const model = test.info().outputPath("own-brick-wall.mpd");
  await writeFile(model, await ownBrickWall());
  const budget = test.info().outputPath("budget.csv");
  await writeFile(budget, BUDGET_CSV);
  const imported = await editor.importModel(model);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  await loadBudget(page, budget);
  const palette = page.locator(".palette");
  await palette
    .locator(`.palette-item-row [data-item="${imported.item}"]`)
    .scrollIntoViewIfNeeded();
  await expect(palette.locator(`[data-library-budget="${imported.item}"]`)).toHaveText(
    "2 can't be bought",
  );
});
