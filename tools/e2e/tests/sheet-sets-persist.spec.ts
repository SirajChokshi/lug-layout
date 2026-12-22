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

async function showsYardSheet(page: Page, sheet: ShownSheet): Promise<void> {
  await chooseShellMode(page, "plan");
  const sheets = page.getByRole("region", { name: "Print sheets" });
  const choice = sheets.locator('select[name="sheet-set"]');
  await expect(choice.getByRole("option", { name: YARD_SHEET })).toHaveCount(1);
  await choice.selectOption({ label: YARD_SHEET });
  await expect(choice.locator("option")).toHaveText([...sheet.sets]);
  await expect(choice.locator("option:checked")).toHaveText(YARD_SHEET);
  await expect(sheets.locator('select[name="sheet-paper"]')).toHaveValue(sheet.paper);
  await expect(sheets.locator('select[name="sheet-format"]')).toHaveValue(sheet.format);
}

async function recordShownSets(page: Page): Promise<void> {
  await page.evaluate(() => {
    const shown: string[][] = [];
    Reflect.set(window, "shownSheetSets", shown);
    let last: string | null = null;
    const record = (): void => {
      const options = document.querySelectorAll(
        'section[aria-label="Print sheets"] select[name="sheet-set"] option',
      );
      const names = [...options].map((option) => option.textContent ?? "");
      const key = names.join("\n");
      if (key === last) return;
      last = key;
      shown.push(names);
    };
    record();
    new MutationObserver(record).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
}

const SLOW_SHEET_SET_READ_MS = 300;
const EDIT_EVERY_MS = 10;

async function slowSheetSetReads(page: Page): Promise<void> {
  await page.evaluate((delayMs) => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function slowSheetSets(
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["get"]>
    ): IDBRequest {
      const request = get.apply(this, args);
      if (this.name !== "sheet-sets") return request;
      const listen = request.addEventListener.bind(request);
      request.addEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ): void => {
        if (type !== "success") return listen(type, listener, options);
        listen(
          type,
          (event) =>
            setTimeout(() => {
              if (typeof listener === "function") listener.call(request, event);
              else listener.handleEvent(event);
            }, delayMs),
          options,
        );
      };
      return request;
    };
  }, SLOW_SHEET_SET_READ_MS);
}

async function keepEditingWhatSheetsShow(page: Page): Promise<void> {
  await page.evaluate((everyMs) => {
    const tried = { edits: 0, whileDisabled: 0 };
    const timer = setInterval(() => {
      const shows = document.querySelector<HTMLSelectElement>(
        'section[aria-label="Print sheets"] select[name="sheet-content"]',
      );
      if (shows?.disabled) tried.whileDisabled += 1;
      else if (shows) {
        tried.edits += 1;
        shows.value = shows.value === "tables" ? "placements" : "tables";
        shows.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, everyMs);
    Reflect.set(window, "stopEditing", () => {
      clearInterval(timer);
      return tried;
    });
  }, EDIT_EVERY_MS);
}

async function stopEditing(page: Page): Promise<{ edits: number; whileDisabled: number }> {
  return page.evaluate(() => {
    const stop: unknown = Reflect.get(window, "stopEditing");
    const tried: unknown = typeof stop === "function" ? stop() : null;
    const count = (key: string): number => {
      const value: unknown = typeof tried === "object" && tried ? Reflect.get(tried, key) : 0;
      return typeof value === "number" ? value : 0;
    };
    return { edits: count("edits"), whileDisabled: count("whileDisabled") };
  });
}

async function shrinkingShownSets(page: Page): Promise<ReadonlyArray<ReadonlyArray<string>>> {
  const shown = await page.evaluate(() => {
    const recorded: unknown = Reflect.get(window, "shownSheetSets");
    return Array.isArray(recorded)
      ? recorded.map((names) => (Array.isArray(names) ? names.map(String) : []))
      : [];
  });
  return shown.filter((names, at) => names.length < (shown[at - 1]?.length ?? 0));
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
    sets: ["Main plan", "Table setup sheets", "Table plan", YARD_SHEET],
    paper: "a4",
    format: "png",
  });
  expect({ reloaded, reopened }).toEqual({ reloaded: made, reopened: made });
});

test("a read-only second tab on a world with a user's own model shows a sheet set the first tab adds, with no other edit and no reload, never shows its sheet sets emptied or cut short as the first tab's saves arrive, and takes no edit that would throw while it reloads", async ({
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
  await expect(readerSets).toHaveText(["Main plan", "Table setup sheets", "Table plan"]);
  await recordShownSets(readerTab);
  const readerErrors: string[] = [];
  readerTab.on("pageerror", (error) => readerErrors.push(error.message));
  await slowSheetSetReads(readerTab);
  await keepEditingWhatSheetsShow(readerTab);

  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill(YARD_SHEET);
  await sheets.locator('select[name="sheet-paper"]').selectOption("a4");
  await owner.saved();
  const added = await yardSheet(page);

  await showsYardSheet(readerTab, added);
  const readerEdits = await stopEditing(readerTab);

  expect({
    errors: readerErrors,
    shrank: await shrinkingShownSets(readerTab),
    edited: readerEdits.edits > 0,
  }).toEqual({ errors: [], shrank: [], edited: true });
  await readerTab.close();
});

const TRIES_OF_A_REFUSED_WRITE = 2;
const STORAGE_FULL_ERROR =
  "saving the print sheets failed: this browser's storage for the site is full. They stay in this tab and are saved with the next change.";

interface FullStorage {
  readonly holdTheRenameWhileItMakesRoom: boolean;
}

async function fillTheSheetSetStoreUntilRetry(page: Page, full: FullStorage): Promise<void> {
  await page.evaluate(
    ({ renamed, hold }) => {
      const put = IDBObjectStore.prototype.put;
      const clear = IDBObjectStore.prototype.clear;
      let storeFull = true;
      let renameRefusals = 0;
      let roomMakingHeld = false;
      Reflect.set(window, "refusedRenames", renameRefusals);
      const freeOnRetry = (event: MouseEvent): void => {
        if (!(event.target instanceof Element) || event.target.closest(".world-retry") === null) {
          return;
        }
        document.removeEventListener("click", freeOnRetry, true);
        storeFull = false;
        IDBObjectStore.prototype.put = put;
        IDBObjectStore.prototype.clear = clear;
      };
      document.addEventListener("click", freeOnRetry, true);
      IDBObjectStore.prototype.put = function refuseSheetSets(
        this: IDBObjectStore,
        ...args: Parameters<IDBObjectStore["put"]>
      ): IDBRequest<IDBValidKey> {
        if (this.name !== "sheet-sets") return put.apply(this, args);
        if (JSON.stringify(args[0]).includes(renamed)) {
          renameRefusals += 1;
          Reflect.set(window, "refusedRenames", renameRefusals);
        }
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      };
      if (!hold) return;
      IDBObjectStore.prototype.clear = function heldUntilRetry(
        this: IDBObjectStore,
      ): IDBRequest<undefined> {
        const request = clear.apply(this);
        if (renameRefusals === 0 || roomMakingHeld) return request;
        roomMakingHeld = true;
        const keepBusy = (): void => {
          if (storeFull) this.count().onsuccess = keepBusy;
        };
        keepBusy();
        return request;
      };
    },
    { renamed: YARD_SHEET, hold: full.holdTheRenameWhileItMakesRoom },
  );
}

function refusedRenames(page: Page): Promise<number> {
  return page.evaluate(() => Number(Reflect.get(window, "refusedRenames")));
}

async function addAndNameASheetSetWhileTheStorageIsFull(
  editor: EditorPage,
  page: Page,
  full: FullStorage,
): Promise<void> {
  await editor.chooseMode("plan");
  await editor.drawTable({ x: -640, z: -640 }, { x: 0, z: 640 });
  await editor.saved();
  await fillTheSheetSetStoreUntilRetry(page, full);
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill(YARD_SHEET);
}

test("a sheet set added and named while the browser's storage is full says it wasn't saved and keeps the world unsaved, and once every write of it has been refused, Retry stores it when there is room, so a reload shows it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await addAndNameASheetSetWhileTheStorageIsFull(editor, page, {
    holdTheRenameWhileItMakesRoom: false,
  });

  const world = page.locator("details.world-menu");
  await expect(world.locator(".world-outcome span")).toHaveText(STORAGE_FULL_ERROR);
  await expect.poll(() => refusedRenames(page)).toBe(TRIES_OF_A_REFUSED_WRITE);
  await expect(page.locator(".editor")).toHaveAttribute("data-save", "failed");
  await expect(page.locator(".editor")).toHaveAttribute("data-unsaved", "1");
  await expect(world).toHaveJSProperty("open", true);
  const retry = page.locator(".menubar .world-retry");
  await expect(retry).toBeVisible();
  await retry.click();
  await editor.saved();
  await expect(world.locator(".world-outcome strong")).toHaveText(
    `Saved "${await page.locator(".world-title-name").textContent()}" in this browser`,
  );
  await editor.reload();

  expect((await yardSheet(page)).sets).toEqual([
    "Main plan",
    "Table setup sheets",
    "Table plan",
    YARD_SHEET,
  ]);
});

test("a sheet set renamed while the browser's storage is full keeps its newest name after a reload when Retry is pressed while the rename is still making room, so Retry doesn't store the refused add over it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await addAndNameASheetSetWhileTheStorageIsFull(editor, page, {
    holdTheRenameWhileItMakesRoom: true,
  });

  const world = page.locator("details.world-menu");
  await expect(world.locator(".world-outcome span")).toHaveText(STORAGE_FULL_ERROR);
  await expect.poll(() => refusedRenames(page)).toBe(1);
  await expect(world).toHaveJSProperty("open", true);
  const retry = page.locator(".menubar .world-retry");
  await expect(retry).toBeVisible();
  await retry.click();
  await editor.saved();
  await expect(world.locator(".world-outcome strong")).toHaveText(
    `Saved "${await page.locator(".world-title-name").textContent()}" in this browser`,
  );
  await editor.reload();

  expect((await yardSheet(page)).sets).toEqual([
    "Main plan",
    "Table setup sheets",
    "Table plan",
    YARD_SHEET,
  ]);
});
