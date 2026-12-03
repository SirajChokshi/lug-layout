import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage } from "./editor-page.ts";

const CUSTOM_PILE = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);

test("a world the browser clears while it's open is stored again from the tab, with the user's own model it places, says so, and is still there after a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(CUSTOM_PILE);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  const placed = await editor.poses();
  await editor.escape();
  await editor.saved();
  const name = await page.locator(".world-glance strong").innerText();

  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Storage.clearDataForOrigin", {
    origin: new URL(page.url()).origin,
    storageTypes: "indexeddb,local_storage",
  });

  await expect(page.getByRole("alert")).toContainText(
    `This browser cleared the saved copy of ${name}. It's saved again from this tab.`,
  );
  await editor.saved();
  await editor.reload();
  await expect(page.locator(".world-glance strong")).toHaveText(name);
  await expect
    .poll(() => editor.poses(), { timeout: 180_000, message: "the world comes back" })
    .toEqual(placed);
});
