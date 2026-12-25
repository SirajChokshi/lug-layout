import { expect, test, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, chooseFromFileMenu } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const COTTAGE_FILE = "my-cottage.ldr";
const USER_COTTAGE = [
  `0 ${COTTAGE_FILE}, a user's own cottage of official parts on a 6 x 8 plate`,
  `0 Name: ${COTTAGE_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 15 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -20 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "",
].join("\n");

function worlds(page: Page): Locator {
  return page.getByRole("dialog", { name: "Worlds" });
}

function row(page: Page, name: string): Locator {
  return worlds(page).locator(".world-row", {
    has: page.locator(".world-row-name", { hasText: name }),
  });
}

async function drawnPixels(picture: Locator): Promise<number> {
  return picture.evaluate(async (node) => {
    const image = node as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return 0;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let drawn = 0;
    for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 0) drawn++;
    return drawn;
  });
}

async function rename(page: Page, from: string, to: string): Promise<void> {
  await row(page, from).getByRole("button", { name: "Rename" }).click();
  const field = worlds(page).getByLabel(`New name for ${from}`);
  await field.fill(to);
  await field.press("Enter");
  await expect(row(page, to)).toBeVisible();
}

test("the Worlds list shows each saved world's picture, what it holds and when it was saved, and a renamed world keeps its new name after a reload", async ({
  page,
}) => {
  const cottageFile = test.info().outputPath(COTTAGE_FILE);
  await writeFile(cottageFile, USER_COTTAGE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(cottageFile);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(cottage.item, { x: 16 * STUD, z: 0 });
  await editor.escape();
  await editor.saved();
  const first = (await page.locator(".world-title-name").innerText()).trim();

  await chooseFromFileMenu(page, "show-starters");
  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".world-title-name")).toHaveText("Train loop", { timeout: 120_000 });
  await editor.worldOpened();
  await editor.saved();

  await chooseFromFileMenu(page, "open-world");
  const cottageRow = row(page, first);
  const trainRow = row(page, "Train loop");
  await expect(cottageRow.locator('[data-world-picture="drawn"]')).toBeVisible({ timeout: 60_000 });
  await expect(trainRow.locator('[data-world-picture="drawn"]')).toBeVisible({ timeout: 60_000 });
  expect(await drawnPixels(cottageRow.locator("img"))).toBeGreaterThan(0);
  expect(await drawnPixels(trainRow.locator("img"))).toBeGreaterThan(0);
  await expect(cottageRow.locator("[data-world-contents]")).toHaveText("2 placements");
  await expect(trainRow.locator("[data-world-contents]")).toHaveText(/32 track pieces/);
  await expect(cottageRow.locator("time")).toHaveText(/^Saved /);

  await rename(page, first, "Cottage garden");
  await rename(page, "Train loop", "Night freight");
  await expect(page.locator(".world-title-name")).toHaveText("Night freight");
  await row(page, "Cottage garden").getByRole("button", { name: "Open" }).click();
  await expect(page.locator(".world-title-name")).toHaveText("Cottage garden");
  await editor.worldOpened();
  await expect
    .poll(async () => (await editor.catalog()).some((entry) => entry.id === cottage.item))
    .toBe(true);
  await editor.reload();
  await expect(page.locator(".world-title-name")).toHaveText("Night freight");
  await expect(page.locator(".welcome")).toHaveCount(0);
  await chooseFromFileMenu(page, "open-world");
  await expect(row(page, "Night freight").locator('[data-world-picture="drawn"]')).toBeVisible({
    timeout: 60_000,
  });
  await expect(row(page, first)).toHaveCount(0);
  await expect(row(page, "Cottage garden").locator('[data-world-picture="drawn"]')).toBeVisible({
    timeout: 60_000,
  });
});
