import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";

function openWorldId(page: Page): Promise<string | null> {
  return page.locator(".world-name").getAttribute("data-world-id");
}

test("reopens the world New world just made after a reload, when the world it left was saved in the same millisecond", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const startedAt = Date.now();
    let made = 0;
    crypto.randomUUID = () => {
      made += 1;
      const hex = (startedAt * 1000 + made).toString(16).padStart(32, "0");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}` as const;
    };
  });
  const editor = await EditorPage.open(page);
  await page.evaluate(() => {
    const frozenAt = Date.now();
    Date.now = () => frozenAt;
  });
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  const left = await openWorldId(page);
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
  await menu.getByLabel("New world name").fill("Fresh");
  await menu.getByRole("button", { name: "New", exact: true }).click();
  await expect(page.locator(".world-glance strong")).toHaveText("Fresh");
  const fresh = await openWorldId(page);
  await editor.reload();

  expect({ freshIsNew: fresh !== left, reopened: await openWorldId(page) }).toEqual({
    freshIsNew: true,
    reopened: fresh,
  });
});
