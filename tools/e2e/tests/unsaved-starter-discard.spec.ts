import { expect, test, type Page } from "@playwright/test";
import {
  EditorPage,
  serveLdrawLibrary,
  chooseFromFileMenu,
  type LatticePoint,
} from "./editor-page.ts";

const READY_TIMEOUT_MS = 150_000;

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

test("the welcome card's Discard unsaved edits and open asks first, keeps the edits when declined, and when accepted goes back to the last save and opens the starter", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, SAVED_AT);
  await editor.escape();
  await editor.saved();
  const worldOne = await page.locator(".world-title").getAttribute("data-world-id");
  await refuseWorldWrites(page, true);
  await editor.placeAt(BASEPLATE, UNSAVED_AT);
  await editor.escape();
  await expect(page.locator(".world-title")).toHaveAttribute("data-save", "failed");
  await serveLdrawLibrary(page.context());
  await chooseFromFileMenu(page, "show-starters");
  await page.locator(`.welcome [data-starter="${TRAIN_LOOP}"]`).click();
  const discard = page.locator('[data-action="discard-unsaved-and-open"]');
  await expect(discard).toBeVisible();
  const asked: string[] = [];

  const confirmation = page.getByRole("alertdialog");
  await discard.click();
  await expect(confirmation).toBeVisible();
  asked.push((await confirmation.getByRole("heading").innerText()).trim());
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toHaveCount(0);
  const declined = await editor.poses();
  await refuseWorldWrites(page, false);
  await discard.click();
  await expect(confirmation).toBeVisible();
  asked.push((await confirmation.getByRole("heading").innerText()).trim());
  await confirmation.getByRole("button", { name: "Discard and open" }).click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  const opened = await page.locator(".world-title").getAttribute("data-world-id");
  await chooseFromFileMenu(page, "open-world");
  await page
    .locator(`.worlds-dialog [data-world-row="${worldOne}"]`)
    .getByRole("button", { name: "Open" })
    .click();
  await expect(page.locator(".world-title")).toHaveAttribute("data-world-id", worldOne ?? "");

  expect(asked).toEqual([ASKED, ASKED]);
  expect(declined.map(({ x, z }) => ({ x, z }))).toEqual([SAVED_AT, UNSAVED_AT]);
  expect(opened).not.toBe(worldOne);
  expect((await editor.poses()).map(({ x, z }) => ({ x, z }))).toEqual([SAVED_AT]);
});
