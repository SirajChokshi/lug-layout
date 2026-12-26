import { expect, test } from "@playwright/test";
import { EditorPage, startEmpty } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";

test("Ctrl+S and Cmd+S in a text field save the typed model name and keep the browser from saving the page", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.addEventListener(
      "keydown",
      (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "s") {
          setTimeout(() => {
            document.documentElement.dataset["savePrevented"] = String(event.defaultPrevented);
          }, 0);
        }
      },
      true,
    );
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.escape();
  await editor.saved();
  await editor.select({ x: 0, z: 0 });

  const name = page.locator(".selection-labels input[type=text]").first();
  for (const [shortcut, value] of [
    ["Control+s", "Central station"],
    ["Meta+s", "North station"],
  ] as const) {
    await page.evaluate(() => {
      delete document.documentElement.dataset["savePrevented"];
    });
    await name.fill(value);
    await page.keyboard.press(shortcut);
    await expect(page.locator("html")).toHaveAttribute("data-save-prevented", "true");
    await expect(name).toBeFocused();
    await expect(page.locator(".selection-panel")).toContainText(value);
    await editor.saved();

    await editor.reload();
    await startEmpty(page);
    await editor.select({ x: 0, z: 0 });
    await expect(name).toHaveValue(value);
  }
});
