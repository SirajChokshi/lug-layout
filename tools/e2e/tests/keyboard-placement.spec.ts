import { STUD_LDU } from "@brr/math";
import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type Pose } from "./editor-page.ts";

const IMPORT_REF = /^import:[0-9a-f]{64}$/u;
const BASEPLATE = "ldraw:3811@2";
const TAB_LIMIT = 120;
const FAR_STUDS = 8;

function customPlate(): string {
  return [
    "0 Custom plate built for the keyboard placement test",
    "0 Name: keyboard-plate.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3035.dat",
    "",
  ].join("\n");
}

function customTower(): string {
  return [
    "0 Custom tower built for the keyboard placement test",
    "0 Name: keyboard-tower.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "",
  ].join("\n");
}

async function tabTo(page: Page, selector: string): Promise<void> {
  for (let tab = 0; tab < TAB_LIMIT; tab++) {
    const reached = await page.evaluate(
      (wanted) => document.activeElement?.matches(wanted) ?? false,
      selector,
    );
    if (reached) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${selector}`);
}

async function holdWithKeyboard(page: Page, item: string): Promise<void> {
  await tabTo(page, `#library button[data-item="${item}"], .hotbar button[data-item="${item}"]`);
  await page.keyboard.press("Enter");
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", item);
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-tables", "ready");
}

async function placeWithEnter(editor: EditorPage, page: Page): Promise<ReadonlyArray<Pose>> {
  const before = (await editor.poses()).length;
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await editor.poses()).length).toBe(before + 1);
  return editor.poses();
}

test("a held part is moved, turned and placed with the keyboard alone, from a library pick through a user's own model set on a user's own plate", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const plateFile = testInfo.outputPath("keyboard-plate.ldr");
  const towerFile = testInfo.outputPath("keyboard-tower.ldr");
  await writeFile(plateFile, customPlate());
  await writeFile(towerFile, customTower());
  const plate = await editor.importModel(plateFile);
  expect(plate.status, plate.text).toBe("placeable");
  const tower = await editor.importModel(towerFile);
  expect(tower.status, tower.text).toBe("placeable");
  expect(tower.item).toMatch(IMPORT_REF);
  await editor.escape();
  await page.locator("#layout").focus();

  await holdWithKeyboard(page, BASEPLATE);
  const [baseplate] = await placeWithEnter(editor, page);
  expect(baseplate).toMatchObject({ item: BASEPLATE, rot: 0 });

  await holdWithKeyboard(page, tower.item);
  await expect.poll(() => editor.hoverState()).not.toBeNull();
  const aimed = await editor.hoverState();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("r");
  await expect(editor.root).toHaveAttribute("data-ghost-rot", "1");
  const moved = await editor.hoverState();
  expect(moved && [moved.x - (aimed?.x ?? 0), moved.z - (aimed?.z ?? 0)]).toEqual([
    2 * STUD_LDU,
    FAR_STUDS * STUD_LDU,
  ]);
  const placedTower = (await placeWithEnter(editor, page)).find((pose) => pose.item === tower.item);
  expect(placedTower).toMatchObject({ x: moved?.x, z: moved?.z, rot: 1 });

  await holdWithKeyboard(page, plate.item);
  for (let step = 0; step < 2; step++) await page.keyboard.press("ArrowUp");
  await expect.poll(async () => (await editor.hoverPlacement())?.mode ?? null).not.toBeNull();
  const atop = await editor.hoverState();
  const placedPlate = (await placeWithEnter(editor, page)).find((pose) => pose.item === plate.item);
  expect(placedPlate).toMatchObject({ x: atop?.x, z: atop?.z });
  expect(await editor.poses()).toHaveLength(3);
});

const OTHER_BASEPLATE = "ldraw:4186@2";

async function expectCursorAimed(page: Page): Promise<void> {
  await expect(page.locator("#layout")).toBeFocused();
  await expect(page.locator(".tool-hud")).toContainText("hide the cursor");
}

async function dropHeld(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("#edit-state")).not.toHaveAttribute("data-held-item", /.+/u);
}

test("every keyboard way of picking a part aims the keyboard cursor on it, re-picking the part already held included, and arrows leave other controls alone while nothing is held", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await page.locator("#layout").focus();
  const baseplate = page.locator(`#library button[data-item="${BASEPLATE}"]`);

  await baseplate.focus();
  await page.keyboard.press("ArrowDown");
  await expect(baseplate).toBeFocused();
  await page.keyboard.press("Escape");

  await page.keyboard.press(" ");
  await expectCursorAimed(page);
  await baseplate.focus();
  await page.keyboard.press("Enter");
  await expectCursorAimed(page);
  await placeWithEnter(editor, page);

  await dropHeld(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("48 x 48");
  await expect(page.getByRole("dialog").getByText("4186").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", OTHER_BASEPLATE);
  await expectCursorAimed(page);

  await dropHeld(page);
  await page.locator("#library input").first().focus();
  await page.keyboard.type("32 x 32");
  await page.keyboard.press("Enter");
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", BASEPLATE);
  await expectCursorAimed(page);

  await page.locator('[data-action="view-plan"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-action="view-plan"]')).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("2");
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", OTHER_BASEPLATE);
  await expectCursorAimed(page);
});
