import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const GROCER = "omr:10185-1";
const TREE = "3470";
const TREE_ROW = `.palette-ranked [data-library-part="${TREE}"]`;
const TREE_SWATCH = `${TREE_ROW} [data-library-item="${TREE}@2"]`;
const TREE_NAME = "3470 Plant Tree Oval 4 x 4 x 6 in Green";
const LIBRARY_SOURCE = /\/library-bake\/records\/|githubusercontent\.com/u;
const MODEL_RECORD = /\/standard\/model-[^/]+\.json$/u;
const SHED = "my-shed.ldr";
const SHED_SOURCE = /\/library-bake\/records\/(?:3958|3001)\.|\/(?:3958|3001)\.dat/u;
const SPINDLE = "30055";
const SPINDLE_ROW = `.palette-ranked [data-library-part="${SPINDLE}"]`;
const SPINDLE_SOURCE = /\/library-bake\/records\/30055\.|\/30055\.dat/u;

async function heldRequests(
  page: Page,
  source: RegExp,
  outcome: "pass" | "fail",
): Promise<() => void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.context().route(
    (url) => source.test(url.href),
    async (route) => {
      await promise;
      if (outcome === "fail") await route.fulfill({ status: 404, body: "gone" });
      else await route.fallback();
    },
  );
  return resolve;
}

function shed(): string {
  return [
    "0 My shed",
    `0 Name: ${SHED}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

test("the cursor says a picked set is loading, and a click made meanwhile places it there once it has loaded", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(400);
  const point = await editor.screenOf({ x: -640, z: 0 });
  const release = await editor.holdModelRecords();

  await editor.pick(GROCER);
  await page.mouse.move(point.sx, point.sy);
  await expect(page.locator(".placement-chip")).toContainText("Loading 10185-1 Green Grocer");
  await page.mouse.click(point.sx, point.sy);
  await expect(page.locator(".tool-hud")).toContainText(
    "Queued 32 studs left from the layout's starting point",
  );
  const whileLoading = { tables: await editor.heldTables(), poses: await editor.poses() };
  release();

  expect(whileLoading).toEqual({ tables: "loading", poses: [] });
  await expect
    .poll(() => editor.poses())
    .toEqual([{ item: GROCER, x: -640, z: 0, yPlates: 0, rot: 0 }]);
  expect(await editor.heldTables()).toBe("ready");
});

test("a library part picked from search says at the cursor that it is loading until its ghost is held, and a model file of the builder's own does the same", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  const point = await editor.screenOf({ x: -640, z: 0 });
  await editor.searchPalette(TREE);
  await page.locator(`${TREE_ROW} .part-color .color-choice-button`).click();
  const swatch = page.locator(TREE_SWATCH);
  await swatch.waitFor();
  const release = await heldRequests(page, LIBRARY_SOURCE, "pass");
  await swatch.click();
  await page.mouse.move(point.sx, point.sy);
  const chip = page.locator(".placement-chip");
  await expect(chip).toContainText(`Loading ${TREE_NAME}…`);
  await expect(page.locator(".tool-hud")).toContainText(`Loading ${TREE_NAME}`);
  release();
  await expect(chip).not.toContainText("Loading");
  await expect(chip).toContainText("Fits");
  await editor.escape();

  const file = test.info().outputPath(SHED);
  await writeFile(file, shed());
  await editor.searchPalette(SPINDLE);
  const spindle = page.locator(`${SPINDLE_ROW} .palette-result-main`);
  await spindle.waitFor();
  const spindleRelease = await heldRequests(page, SPINDLE_SOURCE, "pass");
  await spindle.click();
  await page.mouse.move(point.sx, point.sy);
  await expect(chip).toContainText(`Loading ${SPINDLE} `);
  const shedRelease = await heldRequests(page, SHED_SOURCE, "pass");
  await page.locator("input.model-file-import").setInputFiles(file);
  await page.mouse.move(point.sx + 40, point.sy + 20);
  await expect(chip).toContainText("Loading my-shed…");
  await expect(page.locator(`${SPINDLE_ROW} .palette-result-main`)).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(chip).not.toContainText(`Loading ${SPINDLE} `);
  shedRelease();
  await expect(page.locator(".tool-hud")).toContainText("my-shed");
  spindleRelease();
  await expect(page.locator(`${SPINDLE_ROW} .palette-result-main`)).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(chip).not.toContainText("Loading");
  await expect(chip).toContainText("Fits");
});

test("a pick whose load fails says at the cursor that it can't be loaded, until the next click or Escape", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  const point = await editor.screenOf({ x: -640, z: 0 });
  const chip = page.locator(".placement-chip");

  const failSet = await heldRequests(page, MODEL_RECORD, "fail");
  await editor.pick(GROCER);
  await page.mouse.move(point.sx, point.sy);
  await expect(chip).toContainText("Loading 10185-1 Green Grocer");
  failSet();
  await expect(chip).toContainText("can't be loaded");
  await expect(chip).toContainText("10185-1 Green Grocer");
  await editor.escape();
  await expect(chip).toBeHidden();

  await editor.searchPalette(TREE);
  await page.locator(`${TREE_ROW} .part-color .color-choice-button`).click();
  const swatch = page.locator(TREE_SWATCH);
  await swatch.waitFor();
  const failPart = await heldRequests(page, LIBRARY_SOURCE, "fail");
  await swatch.click();
  await page.mouse.move(point.sx, point.sy);
  await expect(chip).toContainText(`Loading ${TREE_NAME}…`);
  failPart();
  await expect(chip).toContainText(`${TREE_NAME} can't be loaded`);
  await page.mouse.click(point.sx, point.sy);
  await expect(chip).not.toContainText("can't be loaded");

  const file = test.info().outputPath(SHED);
  await writeFile(file, shed());
  const failShed = await heldRequests(page, SHED_SOURCE, "fail");
  await page.locator("input.model-file-import").setInputFiles(file);
  await page.mouse.move(point.sx + 30, point.sy);
  await expect(chip).toContainText("Loading my-shed…");
  failShed();
  await expect(chip).toContainText("my-shed can't be loaded");
  await editor.escape();
  await expect(chip).toBeHidden();
});
