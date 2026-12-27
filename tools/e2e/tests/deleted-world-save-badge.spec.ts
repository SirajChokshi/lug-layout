import { expect, test, type Page } from "@playwright/test";
import { EditorPage, chooseFromFileMenu, newWorldFromFileMenu, startEmpty } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const DELETED =
  "World 1 was deleted, but the next world couldn't open (the disk failed). Open another world, or export a .brr.zip to keep what's here.";

async function otherWorldsUnreadable(page: Page, readable: string | null): Promise<void> {
  await page.evaluate((id) => {
    (window as unknown as { storageFailure: { readable: string | null } }).storageFailure.readable =
      id;
  }, readable);
}

async function dismissWelcome(page: Page): Promise<void> {
  await page
    .locator(".welcome")
    .waitFor({ state: "visible", timeout: 3_000 })
    .catch(() => undefined);
  await startEmpty(page);
}

async function worldId(page: Page): Promise<string> {
  return (await page.locator(".world-title").getAttribute("data-world-id")) ?? "";
}

test("hides the save badge and Retry and opens the World card with what happened, when the open world was deleted and the next world couldn't be read", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const flags: { readable: string | null } = { readable: null };
    (window as unknown as { storageFailure: object }).storageFailure = flags;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["get"]>
    ) {
      const name = this.transaction?.db.name ?? "";
      if (
        flags.readable !== null &&
        name.startsWith("brr-world-") &&
        name !== `brr-world-${flags.readable}`
      ) {
        throw new DOMException("the disk failed", "UnknownError");
      }
      return get.apply(this, args);
    };
  });
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.escape();
  await editor.saved();
  const first = await worldId(page);
  await newWorldFromFileMenu(page, "World 2");
  await dismissWelcome(page);
  await editor.saved();
  await chooseFromFileMenu(page, "open-world");
  await page
    .locator(`.worlds-dialog [data-world-row="${first}"]`)
    .getByRole("button", { name: "Open" })
    .click();
  await expect(page.locator(".world-title")).toHaveAttribute("data-world-id", first);
  await dismissWelcome(page);
  await editor.saved();

  await otherWorldsUnreadable(page, first);
  const firstName = await page.locator(".world-title-name").innerText();
  await chooseFromFileMenu(page, "open-world");
  const worlds = page.locator(".worlds-dialog");
  await worlds
    .locator(`[data-world-row="${first}"]`)
    .getByRole("button", { name: "Delete World 1", exact: true })
    .click();
  await page
    .getByRole("alertdialog", { name: 'Delete "World 1"?' })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  const confirmation = page.getByRole("alertdialog", { name: `Delete "${firstName}"?` });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(worlds.locator(`[data-world-row="${first}"]`)).toHaveCount(0);
  await worlds.getByRole("button", { name: /^Close/u }).click();
  await otherWorldsUnreadable(page, null);
  await editor.placeAt(BASEPLATE, { x: 0, z: 640 });
  await editor.escape();

  const title = page.locator(".world-title");
  const card = page.locator(".world-menu");
  await expect(card).toHaveAttribute("open", "");
  await expect(card.locator(".world-outcome")).toContainText(DELETED);
  await expect(card.locator(".world-outcome")).toBeVisible();
  await expect(title).toHaveAttribute("data-save", "deleted");
  await expect(title.locator(".world-save")).toHaveCount(0);
  await expect(page.locator(".world-retry")).toHaveCount(0);
  await expect(card.getByText("Not saved", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Discard unsaved edits" })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("deleted-world.png") });
});
