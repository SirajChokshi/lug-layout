import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  serveLdrawLibrary,
  chooseFromFileMenu,
  newWorldFromFileMenu,
  startEmpty,
} from "./editor-page.ts";
import { showStarters } from "./starter-walk.ts";

const CUSTOM_PILE = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);

async function newWorld(page: Page, name: string): Promise<string> {
  await newWorldFromFileMenu(page, name);
  await dismissWelcome(page);
  return (await page.locator(".world-title").getAttribute("data-world-id")) ?? "";
}

async function openWorld(page: Page, id: string): Promise<void> {
  await chooseFromFileMenu(page, "open-world");
  await page
    .locator(`.worlds-dialog [data-world-row="${id}"]`)
    .getByRole("button", { name: "Open" })
    .click();
  await expect(page.locator(".world-title")).toHaveAttribute("data-world-id", id);
  await dismissWelcome(page);
}

async function dismissWelcome(page: Page): Promise<void> {
  await page
    .locator(".welcome")
    .waitFor({ state: "visible", timeout: 3_000 })
    .catch(() => undefined);
  await startEmpty(page);
}

async function heldState(page: Page) {
  return {
    mode: await page.locator(".editor").getAttribute("data-mode"),
    held: await page.locator("#edit-state").getAttribute("data-held-item"),
  };
}

test("a user's own model held in one world is put down when another world, a starter or a new world opens", async ({
  page,
}) => {
  page.on("dialog", (dialog) => void dialog.accept());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const first = (await page.locator(".world-title").getAttribute("data-world-id")) ?? "";
  const second = await newWorld(page, "Second");
  await openWorld(page, first);

  const pile = await editor.importModel(CUSTOM_PILE);
  expect(pile.status, pile.text).toBe("placeable");
  await editor.placeAt(pile.item, { x: 0, z: 0 });
  await editor.escape();
  const released = { mode: "select", held: null };

  await editor.choose(pile.item);
  expect(await heldState(page)).toEqual({ mode: "place", held: pile.item });
  await openWorld(page, second);
  const inSecond = await heldState(page);
  const secondPlacements = (await editor.poses()).length;

  await openWorld(page, first);
  await editor.choose(pile.item);
  expect(await heldState(page)).toEqual({ mode: "place", held: pile.item });
  await serveLdrawLibrary(page.context());
  await showStarters(page);
  await page.locator('[data-starter="train-loop"]').first().click();
  await expect(page.locator(".world-title-name")).toHaveText(/Train loop/u);
  const inStarter = await heldState(page);

  await editor.choose(pile.item);
  expect(await heldState(page)).toEqual({ mode: "place", held: pile.item });
  await newWorld(page, "Third");
  const inNew = await heldState(page);

  expect({ inSecond, secondPlacements, inStarter, inNew }).toEqual({
    inSecond: released,
    secondPlacements: 0,
    inStarter: released,
    inNew: released,
  });
});
