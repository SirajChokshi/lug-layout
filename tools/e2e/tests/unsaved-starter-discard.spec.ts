import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const SAVED_AT: LatticePoint = { x: 0, z: 0 };
const UNSAVED_AT: LatticePoint = { x: 0, z: 640 };
const TRAIN_LOOP = "train-loop";
const ASKED = 'Discard the edits made since "World 1" was last saved, and open "Train loop"?';

async function refuseWorldWrites(page: Page, refuse: boolean): Promise<void> {
  await page.evaluate((on) => {
    const flags = window as unknown as { refuseWorldWrites?: boolean; writesWrapped?: boolean };
    flags.refuseWorldWrites = on;
    if (flags.writesWrapped) return;
    flags.writesWrapped = true;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      if (flags.refuseWorldWrites && (this.name === "shards" || this.name === "manifest")) {
        this.transaction.abort();
        throw new DOMException("", "QuotaExceededError");
      }
      return put.apply(this, args);
    } as IDBObjectStore["put"];
  }, refuse);
}

async function worldMenu(page: Page) {
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
  return menu;
}

test("the welcome card's Discard unsaved edits and open asks first, keeps the edits when declined, and when accepted goes back to the last save and opens the starter", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, SAVED_AT);
  await editor.escape();
  await editor.saved();
  const worldOne = await page.locator(".world-name").getAttribute("data-world-id");
  await refuseWorldWrites(page, true);
  await editor.placeAt(BASEPLATE, UNSAVED_AT);
  await editor.escape();
  await expect(page.locator(".world-name")).toHaveAttribute("data-save", "failed");
  await (await worldMenu(page)).locator('[data-action="show-starters"]').click();
  await page.locator(`.welcome [data-starter="${TRAIN_LOOP}"]`).click();
  const discard = page.locator('[data-action="discard-unsaved-and-open"]');
  await expect(discard).toBeVisible();
  const asked: string[] = [];

  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await discard.click();
  await expect.poll(() => asked.length).toBe(1);
  const declined = await editor.poses();
  await refuseWorldWrites(page, false);
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await discard.click();
  await expect(page.locator(".welcome")).toHaveCount(0);
  const opened = await page.locator(".world-name").getAttribute("data-world-id");
  await (
    await worldMenu(page)
  )
    .locator(`[data-world-row="${worldOne}"]`)
    .getByRole("button", { name: "Open" })
    .click();
  await expect(page.locator(".world-name")).toHaveAttribute("data-world-id", worldOne ?? "");

  expect(asked).toEqual([ASKED, ASKED]);
  expect(declined.map(({ x, z }) => ({ x, z }))).toEqual([SAVED_AT, UNSAVED_AT]);
  expect(opened).not.toBe(worldOne);
  expect((await editor.poses()).map(({ x, z }) => ({ x, z }))).toEqual([SAVED_AT]);
});
