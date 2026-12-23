import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const NEW_NAME = "Ore Runner";
const SECOND_RUN_Z = 400;

async function placeOnTrack(page: Page, editor: EditorPage, item: string, z: number) {
  await editor.choose(item);
  const onTrack = await editor.screenOf({ x: 0, z });
  await page.mouse.move(onTrack.sx, onTrack.sy);
  await expect.poll(() => editor.toolHud()).toContain("follows the rails");
  await page.mouse.down();
  await page.mouse.up();
  await editor.escape();
}

test("a builder renames their own train on track they laid, and the layout marks which train is driven", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  for (const z of [0, SECOND_RUN_Z]) {
    const run = await editor.dragTrack({ x: -800, z }, { x: 800, z });
    expect(run.pieces).toBeGreaterThan(0);
  }
  await editor.escape();
  await placeOnTrack(page, editor, wagons.item, 0);
  await placeOnTrack(page, editor, wagons.item, SECOND_RUN_Z);

  await page.keyboard.press("Shift+P");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await expect(panel.locator(".play-train-row")).toHaveCount(2);
  const drivenIndex = await panel.getAttribute("data-driven");
  const row = panel.locator(".play-train-row").nth(Number(drivenIndex));
  const rename = row.getByRole("button", { name: /^Rename / });
  const drive = row.locator("button[data-train]");
  const renameBox = await rename.boundingBox();
  const driveBox = await drive.boundingBox();
  expect(renameBox && driveBox && renameBox.x >= driveBox.x + driveBox.width).toBe(true);
  await rename.click();
  await expect(row.getByRole("textbox", { name: /^New name for / })).toHaveValue("");
  await row.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Escape");
  await expect(row.getByRole("textbox", { name: /^New name for / })).toHaveCount(0);
  await rename.click();
  await row.getByRole("textbox", { name: /^New name for / }).fill(NEW_NAME);
  await row.getByRole("button", { name: "Save" }).click();

  await expect(row.locator(".play-train-name")).toHaveText(NEW_NAME);
  await expect(page.locator(".play-console-train")).toHaveText(NEW_NAME);
  const driven = page.locator('.train-tag[data-driven="true"]');
  await expect(driven).toHaveCount(1);
  await expect(driven.locator(".train-tag-text")).toHaveText(new RegExp(`^Driving · ${NEW_NAME}`));
  await expect(driven).toHaveAttribute("visibility", "visible");
  await expect(driven.locator(".train-tag-pointer")).toHaveCount(1);

  await expect(page.locator(".editor")).toHaveAttribute("data-save", "saved");
  await editor.reload();
  await page.keyboard.press("Shift+P");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await expect(panel.locator(".play-train-name").filter({ hasText: NEW_NAME })).toHaveCount(1);
  await expect(page.locator('.train-tag[data-driven="true"] .train-tag-text')).toHaveText(
    new RegExp(`^Driving · ${NEW_NAME}`),
  );
  await expect(page.locator(".play-console-train")).toHaveText(NEW_NAME);
});
