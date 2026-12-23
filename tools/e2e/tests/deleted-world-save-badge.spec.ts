import { expect, test, type Page } from "@playwright/test";
import { EditorPage, chooseFromFileMenu } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const DELETED =
  "World 1 was deleted, but the next world couldn't open (the disk failed). Open another world, or export a .brr.zip to keep what's here.";

async function failStorage(page: Page, writes: boolean, reads: boolean): Promise<void> {
  await page.evaluate(
    (flags) => {
      Object.assign((window as unknown as { storageFailure: object }).storageFailure, flags);
    },
    { writes, reads },
  );
}

test("hides the save badge and Retry and opens the World card with what happened, when the open world was deleted and the next world failed to open", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const flags = { writes: false, reads: false };
    (window as unknown as { storageFailure: object }).storageFailure = flags;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      if (flags.writes && this.transaction?.db.name.startsWith("brr-world-")) {
        throw new DOMException("the disk is full", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["get"]>
    ) {
      if (flags.reads && this.transaction?.db.name.startsWith("brr-world-")) {
        throw new DOMException("the disk failed", "UnknownError");
      }
      return get.apply(this, args);
    };
  });
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.escape();
  await editor.saved();

  await failStorage(page, true, false);
  await editor.placeAt(BASEPLATE, { x: 0, z: 640 });
  await editor.escape();
  const title = page.locator(".world-title");
  await expect(title.locator(".world-save")).toHaveText("Not saved");
  await expect(title.locator(".world-retry")).toBeVisible();

  await failStorage(page, true, true);
  page.once("dialog", (dialog) => void dialog.accept());
  await chooseFromFileMenu(page, "open-world");
  const worlds = page.locator(".worlds-dialog");
  await worlds
    .locator(".world-row", { hasText: "World 1" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(worlds.locator(".world-row", { hasText: "World 1" })).toHaveCount(0);
  await worlds.getByRole("button", { name: /^Close/u }).click();
  await failStorage(page, false, false);

  const card = page.locator(".world-menu");
  await expect(card).toHaveAttribute("open", "");
  await expect(card.locator(".world-outcome")).toContainText(DELETED);
  await expect(card.locator(".world-outcome")).toBeVisible();
  await expect(title).toHaveAttribute("data-save", "deleted");
  await expect(title.locator(".world-save")).toHaveCount(0);
  await expect(page.locator(".world-retry")).toHaveCount(0);
  await expect(card.getByText("Not saved", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Discard unsaved edits" })).toHaveCount(0);
});
