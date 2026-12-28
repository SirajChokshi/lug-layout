import { expect, test, type Locator } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const LONG_MODEL = `${"my-long-named-cottage-".repeat(8)}.ldr`;

function hiddenPx(part: Locator): Promise<number> {
  return part.evaluate((element) => element.scrollWidth - element.clientWidth);
}

test("the status bar shows a short tool's message whole and keeps the detail beside a long name", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const hud = page.locator(".tool-hud");
  const name = hud.locator(".tool-name");
  const detail = hud.locator(".tool-detail");

  const filter = page.locator(".select-filter");
  if ((await filter.getAttribute("open")) === null) await filter.locator("> summary").click();
  await filter.locator('[data-pick="track"]').click();
  await filter.locator('[data-shape="side"]').click();
  await expect(name).toHaveText("Select");
  await expect(detail).toHaveText("Picking only track · drag from a line toward the side to take");
  expect(await hiddenPx(detail)).toBe(0);

  const file = test.info().outputPath(LONG_MODEL);
  await writeFile(file, `0 ${LONG_MODEL}\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n`);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.choose(imported.item);
  await expect(name).toContainText(LONG_MODEL);
  await expect(detail).toContainText("0°");
  expect(await hiddenPx(name)).toBeGreaterThan(0);
  expect(await hiddenPx(detail)).toBe(0);
});
