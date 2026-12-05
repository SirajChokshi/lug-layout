import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, chooseShellMode } from "./editor-page.ts";

const SIGNAL_BOX = [
  "0 my-signal-box.ldr",
  "0 Name: my-signal-box.ldr",
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -20 0 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 72 -20 -32 0 1 0 0 0 1 0 0 0 1 3035.dat",
  "",
].join("\n");
const YARD_SHEET = "Yard sheet";

interface ShownSheet {
  readonly sets: ReadonlyArray<string>;
  readonly paper: string;
  readonly format: string;
}

async function yardSheet(page: Page): Promise<ShownSheet> {
  await chooseShellMode(page, "plan");
  const sheets = page.getByRole("region", { name: "Print sheets" });
  const choice = sheets.locator('select[name="sheet-set"]');
  await expect(choice.getByRole("option", { name: YARD_SHEET })).toHaveCount(1);
  await choice.selectOption({ label: YARD_SHEET });
  return {
    sets: await choice.locator("option").allTextContents(),
    paper: await sheets.locator('select[name="sheet-paper"]').inputValue(),
    format: await sheets.locator('select[name="sheet-format"]').inputValue(),
  };
}

test("a sheet set made for a plan with a user's own model on it is there after a reload and after closing the tab and opening the editor again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-signal-box.ldr");
  await writeFile(file, SIGNAL_BOX);
  const model = await editor.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await editor.placeAt(model.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.chooseMode("plan");
  await editor.drawTable({ x: -640, z: -640 }, { x: 0, z: 640 });
  await editor.drawTable({ x: 640, z: 640 }, { x: 0, z: -640 });
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill(YARD_SHEET);
  await sheets.locator('select[name="sheet-paper"]').selectOption("a4");
  await sheets.locator('select[name="sheet-format"]').selectOption("png");
  await editor.saved();
  const made = await yardSheet(page);

  await editor.reload();
  const reloaded = await yardSheet(page);
  const reopenedPage = await page.context().newPage();
  await page.close();
  await EditorPage.open(reopenedPage);
  const reopened = await yardSheet(reopenedPage);

  expect(made).toEqual({
    sets: ["Main plan", "Table plan", YARD_SHEET],
    paper: "a4",
    format: "png",
  });
  expect({ reloaded, reopened }).toEqual({ reloaded: made, reopened: made });
});

test("a read-only second tab on a world with a user's own model shows a sheet set the first tab adds, with no other edit and no reload", async ({
  page,
}) => {
  const owner = await EditorPage.open(page);
  await owner.serveLdrawLibrary();
  const file = test.info().outputPath("my-signal-box.ldr");
  await writeFile(file, SIGNAL_BOX);
  const model = await owner.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await owner.placeAt(model.item, { x: 0, z: 0 });
  await owner.escape();
  await owner.chooseMode("plan");
  await owner.drawTable({ x: -640, z: -640 }, { x: 640, z: 640 });
  await owner.saved();
  const readerTab = await page.context().newPage();
  await EditorPage.open(readerTab);
  await expect(readerTab.getByText("Read-only: open in another tab")).toHaveCount(1);
  await chooseShellMode(readerTab, "plan");
  const readerSets = readerTab
    .getByRole("region", { name: "Print sheets" })
    .locator('select[name="sheet-set"] option');
  await expect(readerSets).toHaveText(["Main plan", "Table plan"]);

  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill(YARD_SHEET);
  await sheets.locator('select[name="sheet-paper"]').selectOption("a4");
  await owner.saved();
  const added = await yardSheet(page);

  expect(await yardSheet(readerTab)).toEqual(added);
  await readerTab.close();
});

async function fillTheSheetSetStoreUntilRetry(page: Page): Promise<void> {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    const freeOnRetry = (event: MouseEvent): void => {
      if (!(event.target instanceof Element) || event.target.closest(".world-retry") === null) {
        return;
      }
      document.removeEventListener("click", freeOnRetry, true);
      IDBObjectStore.prototype.put = put;
    };
    document.addEventListener("click", freeOnRetry, true);
    IDBObjectStore.prototype.put = function full(
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ): IDBRequest<IDBValidKey> {
      if (this.name === "sheet-sets") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
}

test("a sheet set added while the browser's storage is full says it wasn't saved and keeps the world unsaved, and Retry stores it once there is room, so a reload shows it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.chooseMode("plan");
  await editor.drawTable({ x: -640, z: -640 }, { x: 0, z: 640 });
  await editor.saved();
  await fillTheSheetSetStoreUntilRetry(page);
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill(YARD_SHEET);

  const world = page.locator("details.world-menu");
  await expect(world.locator("p.error")).toHaveText(
    "saving the print sheets failed: this browser's storage for the site is full. They stay in this tab and are saved with the next change.",
  );
  await expect(page.locator(".editor")).toHaveAttribute("data-save", "failed");
  await expect(page.locator(".editor")).toHaveAttribute("data-unsaved", "1");
  await expect(world).toHaveJSProperty("open", true);
  const retry = world.locator(".world-retry");
  await expect(retry).toBeVisible();
  await retry.click();
  await editor.saved();
  await expect(world.locator("p.error")).toHaveCount(0);
  await editor.reload();

  expect((await yardSheet(page)).sets).toEqual(["Main plan", "Table plan", YARD_SHEET]);
});
