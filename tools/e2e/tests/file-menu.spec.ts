import { expect, test, type Locator, type Page } from "@playwright/test";
import { EditorPage, chooseFromFileMenu, newWorldFromFileMenu } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const SHORT_WINDOW = { width: 740, height: 360 } as const;
const WORLDS_PAST_A_SHORT_LIST = 9;
const PHONE = { width: 393, height: 852 } as const;

function storageNotPersisted(): void {
  Object.defineProperty(navigator.storage, "persisted", { value: () => Promise.resolve(false) });
  Object.defineProperty(navigator.storage, "persist", { value: () => Promise.resolve(false) });
}

function bottom(control: Locator): Promise<number> {
  return control.evaluate((element) => element.getBoundingClientRect().bottom);
}

async function closeWorlds(page: Page, how: "Escape" | "Close"): Promise<void> {
  const worlds = page.getByRole("dialog", { name: "Worlds" });
  await expect(worlds).toBeVisible();
  if (how === "Escape") await page.keyboard.press("Escape");
  else await worlds.getByRole("button", { name: /^Close/u }).click();
  await expect(worlds).toHaveCount(0);
}

test("the Worlds dialog gives focus back to the File menu when Esc or Close closes it after a keyboard pick, and to the layout after a mouse pick", async ({
  page,
}) => {
  await EditorPage.open(page);
  const file = page.locator(".menubar .menu-button", { hasText: "File" });

  await file.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Worlds" }).getByLabel("New world")).toBeFocused();
  await closeWorlds(page, "Escape");
  await expect(file).toBeFocused();

  await chooseFromFileMenu(page, "open-world");
  await closeWorlds(page, "Close");
  await expect(page.locator("#layout")).toBeFocused();
});

test("with many saved worlds in a short window, the Worlds dialog keeps the new world's name and Create inside the dialog and on screen, and the last world scrolls into reach", async ({
  page,
}) => {
  await EditorPage.open(page);
  for (let made = 0; made < WORLDS_PAST_A_SHORT_LIST; made++) {
    await newWorldFromFileMenu(page, `Show ${made}`);
    await expect(page.locator(".welcome")).toHaveCount(0);
  }
  await page.setViewportSize(SHORT_WINDOW);
  await chooseFromFileMenu(page, "new-world");
  const worlds = page.getByRole("dialog", { name: "Worlds" });
  const create = worlds.getByRole("button", { name: "Create" });
  await expect(create).toBeInViewport({ ratio: 1 });
  expect(await bottom(create)).toBeLessThanOrEqual(await bottom(worlds));

  const last = worlds.getByRole("listitem").last().getByRole("button", { name: "Delete" });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
});

test("the File menu opens from the keyboard and moves by arrows, Home, End and a letter, and Esc closes it back to File", async ({
  page,
}) => {
  await EditorPage.open(page);
  const file = page.locator(".menubar .menu-button", { hasText: "File" });
  const focused = () =>
    page.evaluate(() => document.activeElement?.getAttribute("data-action") ?? null);
  await file.focus();
  await page.keyboard.press("Enter");
  const seen = [await focused()];
  for (const key of ["ArrowDown", "ArrowUp", "ArrowUp", "Home", "End", "e"]) {
    await page.keyboard.press(key);
    seen.push(await focused());
  }
  await page.keyboard.press("Escape");

  expect(seen).toEqual([
    "new-world",
    "open-world",
    "new-world",
    "save-picture-2x",
    "new-world",
    "save-picture-2x",
    "export-world",
  ]);
  await expect(file).toBeFocused();
  await expect(file).toHaveAttribute("aria-expanded", "false");
});

test("Escape closes the note that the browser may clear the world and keeps what was selected", async ({
  page,
}) => {
  await page.addInitScript(storageNotPersisted);
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 320, z: 320 });
  await editor.escape();
  await editor.press("Control+a");
  await expect(editor.root).toHaveAttribute("data-selection-count", "1");
  const flag = page.getByRole("button", { name: /may clear .+, download a copy$/u });
  await flag.press("Enter");
  const note = page.getByRole("dialog", { name: "Browser may clear it" });
  await expect(note).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(note).toBeHidden();
  await expect(flag).toBeFocused();
  await expect(editor.root).toHaveAttribute("data-selection-count", "1");
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("when the browser may clear the world, the menubar shows the world's whole name and an icon named for what it does, and a tap explains and downloads a copy", async ({
    page,
  }) => {
    await page.addInitScript(storageNotPersisted);
    const editor = await EditorPage.open(page);
    await editor.placeAt(BASEPLATE, { x: 320, z: 320 });
    await editor.escape();
    await editor.saved();
    const flag = page.getByRole("button", {
      name: "This browser may clear this world, download a copy",
    });
    await expect(flag).toBeVisible();
    const name = page.locator(".menubar .world-title-name");
    await page.screenshot({ path: test.info().outputPath("phone-menubar.png") });

    expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(
      await flag.evaluate((element) => element.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(PHONE.width);

    await flag.tap();
    const note = page.getByRole("dialog", { name: "Browser may clear it" });
    await expect(note).toBeVisible();
    await expect(note).toContainText("This browser can clear saved worlds");
    const box = await note.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= PHONE.width).toBe(true);
    await page.screenshot({ path: test.info().outputPath("phone-backup-note.png") });
    const download = page.waitForEvent("download");
    await note.getByRole("button", { name: "Download a copy" }).tap();
    expect((await download).suggestedFilename()).toMatch(/\.brr\.zip$/u);
    await expect(note).toBeHidden();
  });
});

test("deleting a saved world asks in the editor's own confirmation, keeps it on Cancel or Esc, and deletes it on Delete", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.saved();
  const first = await page.locator(".world-title-name").innerText();
  await newWorldFromFileMenu(page, "Harbor");
  await page.getByRole("button", { name: "Start with an empty table" }).click();
  await expect(page.locator(".welcome")).toHaveCount(0);
  await chooseFromFileMenu(page, "open-world");
  const worlds = page.getByRole("dialog", { name: "Worlds" });
  const row = worlds.locator(".world-row", { hasText: first });
  const confirmation = page.getByRole("alertdialog", { name: `Delete "${first}"?` });
  const browserDialogs: string[] = [];
  page.on("dialog", (dialog) => {
    browserDialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await row.getByRole("button", { name: "Delete" }).click();
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("button", { name: "Delete" })).toBeFocused();

  await row.getByRole("button", { name: "Delete" }).click();
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(confirmation.getByRole("button", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(worlds).toBeVisible();
  await expect(row).toHaveCount(1);

  await row.getByRole("button", { name: "Delete" }).click();
  await confirmation.getByRole("button", { name: "Delete" }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await expect(worlds).toBeVisible();
  await expect(worlds).toBeFocused();
  expect(browserDialogs).toEqual([]);
});

test("Print sheets is one step away: File opens the print sheet controls for a layout with no plan yet, and Plan mode shows them at the top of the Plan section", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(400);
  await editor.placeAt("ldraw:3811@2", { x: 0, z: 0 });
  await editor.escape();
  await expect(page.locator(".plan-panel")).toHaveAttribute("data-active-plan", "");

  await chooseFromFileMenu(page, "print-sheets");
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await expect(page.locator(".plan-panel")).not.toHaveAttribute("data-active-plan", "");
  await expect(sheets.getByRole("button", { name: "Download sheet" })).toBeInViewport();
  await expect(sheets.locator('select[name="sheet-layout"]')).toHaveValue("fit");

  await editor.chooseMode("build");
  await editor.chooseMode("plan");
  await page.locator(".plan-panel > summary").scrollIntoViewIfNeeded();
  await expect(
    page.locator(".plan-panel .plan-actions").first().locator('[data-action="print-sheets"]'),
  ).toBeInViewport();

  await page.locator('.view-controls [data-action="toggle-showcase"]').click();
  await expect(page.locator(".editor")).toHaveAttribute("data-showcase", "on");
  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  await find.locator(".cmdk-input").fill("Print sheets");
  await find.locator('.cmdk-result[data-result="command:print-sheets"]').click();
  await expect(page.locator(".editor")).toHaveAttribute("data-showcase", "off");
  await expect(sheets.getByRole("button", { name: "Download sheet" })).toBeInViewport();
});
