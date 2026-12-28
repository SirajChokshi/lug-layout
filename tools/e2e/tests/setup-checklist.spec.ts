import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const SIGNAL_BOX = [
  "0 my-signal-box.ldr",
  "0 Name: my-signal-box.ldr",
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -20 0 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

test("a builder follows a saved setup checklist offline on a phone and keeps the screen awake", async ({
  page,
  context,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-signal-box.ldr");
  await writeFile(file, SIGNAL_BOX);
  const model = await editor.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await editor.placeAt(model.item, { x: -320, z: 0 });
  await editor.placeAt(model.item, { x: 320, z: 0 });
  await editor.escape();
  await editor.chooseMode("plan");
  await editor.zoom(200);
  await editor.drawTable({ x: -640, z: -640 }, { x: 0, z: 640 });
  await editor.drawTable({ x: 640, z: 640 }, { x: 0, z: -640 });
  await editor.saved();

  await page.setViewportSize({ width: 393, height: 852 });
  await page.locator('[data-action="toggle-side-drawer"]').click();
  await page.locator('[data-action="setup-checklist"]').click();
  await expect(page).toHaveURL(/\/setup-checklist\//u);
  await expect(page.locator(".setup-offline")).toHaveText("Available offline");
  const tables = page.locator("[data-setup-table]");
  await expect(tables).toHaveCount(2);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".setup-offline")).toHaveText("Offline · saved on this device");

  await page.getByRole("button", { name: "Keep screen awake" }).click();
  await expect(page.locator('[data-action="setup-wake-lock"]')).toHaveAttribute("data-state", "on");

  await tables.first().click();
  await expect(page.locator(".setup-drawing img")).toBeVisible();
  await page.getByRole("checkbox", { name: "Table is set up" }).check();
  const contents = page.locator(".setup-items input");
  await expect(contents).toHaveCount(1);
  await contents.first().check();
  await expect(page.locator(".setup-progress")).toContainText("2 of 2 steps done");

  await page.getByRole("button", { name: "Next table" }).click();
  await page.getByRole("button", { name: "Mark whole table as set up" }).click();
  await expect(page.locator(".setup-progress")).toContainText("2 of 2 steps done");

  await page.getByRole("button", { name: "Screen stays awake" }).click();
  await expect(page.locator('[data-action="setup-wake-lock"]')).toHaveAttribute(
    "data-state",
    "off",
  );

  await page.reload();
  await expect(page.locator(".setup-progress")).toContainText("2 of 2 steps done");
  await page.getByRole("button", { name: "All tables" }).first().click();
  await expect(page.locator(".setup-progress")).toContainText("2 of 2 tables complete");

  await page.getByRole("button", { name: "Reset checklist" }).click();
  await page.getByRole("button", { name: "Clear all progress" }).click();
  await expect(page.locator(".setup-progress")).toContainText("0 of 2 tables complete");
  await context.setOffline(false);
});
