import { expect, test } from "@playwright/test";

const READY_TIMEOUT_MS = 150_000;
const NEW_NAME = "Morning Express";

test("a builder renames a train in Play, and the layout marks which train is driven", async ({
  page,
}) => {
  await page.goto("/?api=webgl2&state=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  const welcome = page.locator(".welcome");
  await welcome.locator('[data-starter="train-loop"]').click();
  await expect(welcome).toHaveCount(0);
  await page.keyboard.press("Shift+P");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  const row = panel.locator(".play-train-row").first();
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
  await expect(panel.locator(".play-driving")).toHaveText(`Driving ${NEW_NAME}`);
  const driven = page.locator('.train-tag[data-driven="true"]');
  await expect(driven).toHaveCount(1);
  await expect(driven.locator(".train-tag-text")).toHaveText(new RegExp(`^Driving · ${NEW_NAME}`));
  await expect(driven).toHaveAttribute("visibility", "visible");
  await expect(driven.locator(".train-tag-pointer")).toHaveCount(1);

  await expect(page.locator(".editor")).toHaveAttribute("data-save", "saved");
  await page.reload();
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  await page.keyboard.press("Shift+P");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await expect(panel.locator(".play-driving")).toHaveText(`Driving ${NEW_NAME}`);
  await expect(page.locator('.train-tag[data-driven="true"] .train-tag-text')).toHaveText(
    new RegExp(`^Driving · ${NEW_NAME}`),
  );
});
