import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, chooseFromFileMenu, startEmpty } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const TAN_BASEPLATE = "ldraw:3811@19";
const ROAD_CROSSROADS = "ldraw:44343p03@72";
const ROAD_STRAIGHT = "ldraw:44336p04@72";
const RAISED_ROAD = "ldraw:69958@72";
const EIGHT_STUD_CROSSROADS = "ldraw:611p01@2";
const TRIED = [
  TAN_BASEPLATE,
  ROAD_CROSSROADS,
  ROAD_STRAIGHT,
  RAISED_ROAD,
  EIGHT_STUD_CROSSROADS,
] as const;
const IMPORT_REF = /^import:[0-9a-f]{64}$/u;
const YARD_STUDS = "16×16";
const PLATE_LDU = 640;
const SPOTS = [
  { x: 0, z: 0 },
  { x: PLATE_LDU, z: 0 },
  { x: -PLATE_LDU, z: 0 },
  { x: 0, z: PLATE_LDU },
  { x: PLATE_LDU, z: PLATE_LDU },
  { x: -PLATE_LDU, z: PLATE_LDU },
  { x: 0, z: -PLATE_LDU },
] as const;

function customYard(): string {
  return [
    "0 Custom yard built for the hotbar test",
    "0 Name: hotbar-yard.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 4 -100 -24 -100 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 60 -24 80 1 0 0 0 1 0 0 0 1 3003.dat",
    "",
  ].join("\n");
}

function slotItems(page: Page): Promise<ReadonlyArray<string | undefined>> {
  return page
    .locator(".hotbar .hotbar-slot")
    .evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).dataset["item"]));
}

async function place(editor: EditorPage, item: string, at: number): Promise<void> {
  const spot = SPOTS[at % SPOTS.length];
  if (!spot) throw new Error("a spot is listed");
  const before = (await editor.poses()).length;
  await editor.placeAt(item, spot);
  await expect.poll(async () => (await editor.poses()).length).toBe(before + 1);
}

test("the hotbar takes a model only once it is placed, so an imported model joins by its footprint, and digits and clicks pick each slot again", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const yardFile = testInfo.outputPath("hotbar-yard.ldr");
  await writeFile(yardFile, customYard());
  await editor.zoom(1200);

  await editor.choose(GREEN_BASEPLATE);
  await editor.choose(TRACK_ITEM);
  const yard = await editor.importModel(yardFile);
  expect(yard.status, yard.text).toBe("placeable");
  expect(yard.item).toMatch(IMPORT_REF);
  await editor.escape();
  expect(await slotItems(page)).toEqual([]);

  await place(editor, GREEN_BASEPLATE, 0);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -PLATE_LDU, z: PLATE_LDU }, { x: 0, z: PLATE_LDU });
  await place(editor, yard.item, 1);
  await editor.escape();

  const slots = page.locator(".hotbar .hotbar-slot");
  const pressed = page.locator('.hotbar .hotbar-slot[aria-pressed="true"]');
  expect(await slotItems(page)).toEqual([GREEN_BASEPLATE, TRACK_ITEM, yard.item]);
  await expect(slots.nth(2).locator(".hotbar-size")).toHaveText(YARD_STUDS);
  await expect(pressed).toHaveCount(0);

  await editor.press("3");
  await expect(pressed).toHaveAttribute("data-item", yard.item);
  await editor.press("1");
  await expect(pressed).toHaveAttribute("data-item", GREEN_BASEPLATE);
  await slots.nth(1).click();
  await expect(pressed).toHaveAttribute("data-item", TRACK_ITEM);

  await editor.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await editor.press("3");
  await editor.escape();
  await expect(sheet).toHaveCount(0);
  await expect(pressed).toHaveAttribute("data-item", TRACK_ITEM);
  expect(await slotItems(page)).toEqual([GREEN_BASEPLATE, TRACK_ITEM, yard.item]);
});

test("a pinned slot stays put beside the last four placed, models only picked up stay off, and the hotbar comes back after a reload", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const yardFile = testInfo.outputPath("hotbar-yard.ldr");
  await writeFile(yardFile, customYard());
  await editor.zoom(1200);

  await place(editor, GREEN_BASEPLATE, 0);
  const greenSlot = page.locator(".hotbar li").first();
  await expect(greenSlot.locator(".hotbar-pin")).toBeVisible();
  await greenSlot.locator(".hotbar-pin").click();
  await expect(greenSlot).toHaveAttribute("data-pinned", "true");
  const yard = await editor.importModel(yardFile);
  expect(yard.status, yard.text).toBe("placeable");
  for (const item of TRIED) await editor.choose(item);
  await editor.escape();
  expect(await slotItems(page)).toEqual([GREEN_BASEPLATE]);

  await place(editor, yard.item, 1);
  for (const [at, item] of TRIED.entries()) await place(editor, item, at + 2);
  await editor.escape();

  const kept = [
    GREEN_BASEPLATE,
    RAISED_ROAD,
    EIGHT_STUD_CROSSROADS,
    ROAD_CROSSROADS,
    ROAD_STRAIGHT,
  ];
  expect(await slotItems(page)).toEqual(kept);
  await expect(page.locator('.hotbar li[data-pinned="true"]')).toHaveCount(1);

  await editor.saved();
  await editor.reload();
  await expect.poll(() => slotItems(page)).toEqual(kept);
  await expect(page.locator(".hotbar li").first()).toHaveAttribute("data-pinned", "true");

  await editor.press("1");
  await expect(page.locator('.hotbar .hotbar-slot[aria-pressed="true"]')).toHaveAttribute(
    "data-item",
    GREEN_BASEPLATE,
  );
  await page.locator(".hotbar li").first().locator(".hotbar-pin").click();
  await expect(page.locator('.hotbar li[data-pinned="true"]')).toHaveCount(0);
  await expect
    .poll(() => slotItems(page))
    .toEqual([GREEN_BASEPLATE, RAISED_ROAD, EIGHT_STUD_CROSSROADS, ROAD_STRAIGHT]);
});

test("an imported model left out of a new world's catalog leaves the hotbar there after a reload, and comes back with its own world", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const yardFile = testInfo.outputPath("hotbar-yard.ldr");
  await writeFile(yardFile, customYard());
  await editor.zoom(1200);

  const yard = await editor.importModel(yardFile);
  expect(yard.status, yard.text).toBe("placeable");
  await place(editor, yard.item, 0);
  await place(editor, GREEN_BASEPLATE, 1);
  await editor.escape();
  const yardSlot = page.locator(".hotbar li").first();
  await yardSlot.locator(".hotbar-pin").click();
  await expect(yardSlot).toHaveAttribute("data-pinned", "true");
  expect(await slotItems(page)).toEqual([yard.item, GREEN_BASEPLATE]);
  await editor.saved();
  const worldOne = await page.locator(".world-title").getAttribute("data-world-id");

  await chooseFromFileMenu(page, "new-world");
  const worlds = page.getByRole("dialog", { name: "Worlds" });
  await worlds.getByLabel("New world").fill("Elsewhere");
  await worlds.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".world-title-name")).toHaveText("Elsewhere");
  await expect(page.locator(".welcome")).toHaveCount(0);
  await editor.saved();
  await editor.reload();
  await startEmpty(page);
  await expect.poll(() => slotItems(page)).toEqual([GREEN_BASEPLATE]);

  await chooseFromFileMenu(page, "open-world");
  await page
    .getByRole("dialog", { name: "Worlds" })
    .locator(`[data-world-row="${worldOne}"]`)
    .getByRole("button", { name: "Open" })
    .click();
  await expect(page.locator(".world-title-name")).not.toHaveText("Elsewhere");
  await expect.poll(() => slotItems(page)).toEqual([yard.item, GREEN_BASEPLATE]);
  await expect(page.locator(".hotbar li").first()).toHaveAttribute("data-pinned", "true");
});

test("a pin made less than a quarter second before a reload is still there after it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await place(editor, GREEN_BASEPLATE, 0);
  await editor.escape();
  await editor.saved();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("brr.hotbar")))
    .toContain(GREEN_BASEPLATE);
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  const greenSlot = page.locator(".hotbar li").first();
  await greenSlot.locator(".hotbar-pin").click();
  await expect(greenSlot).toHaveAttribute("data-pinned", "true");
  const waiting = await page.evaluate(() => localStorage.getItem("brr.hotbar"));
  expect(waiting).toContain('"pinned":false');
  await page.reload();
  await page.clock.resume();
  await editor.reopened();

  await expect.poll(() => slotItems(page)).toEqual([GREEN_BASEPLATE]);
  await expect(page.locator(".hotbar li").first()).toHaveAttribute("data-pinned", "true");
});
