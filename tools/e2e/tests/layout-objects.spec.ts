import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

test("a keyboard user browses placed objects by type and table, selects, frames, edits and deletes them, hearing each result", async ({
  page,
}) => {
  const editor = await EditorPage.openStarter(page, "train-loop");
  const panel = page.locator(".layout-objects-panel");
  const status = panel.locator(".layout-objects-status");
  const open = async (): Promise<void> => {
    await page.getByRole("link", { name: "Browse placed objects" }).focus();
    await page.keyboard.press("Enter");
    await expect(panel.getByLabel("Filter objects")).toBeFocused();
  };

  await open();
  await expect(panel.getByLabel("Group by")).toHaveValue("type");
  await expect(panel.locator(".layout-objects-group > summary")).toHaveText([
    /^Models \(\d+\)$/,
    /^Track \(\d+\)$/,
    "Trains (1)",
    /^Baseplates \(\d+\)$/,
  ]);

  await expect(panel.locator('[data-action="layout-object-edit"]').first()).toBeInViewport({
    ratio: 1,
  });
  await page.keyboard.type("6064b");
  await page.keyboard.press("Enter");
  const plant = panel.locator("[data-layout-object]").first();
  await expect(plant.locator('[data-action="layout-object-select"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(plant.locator('[data-action="layout-object-select"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(status).toHaveText(/^Selected 6064b Plant Bush/);
  await expect(page.locator(".editor")).toHaveAttribute("data-selection-count", "1");

  const camera = await page.locator("#camera-state").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(plant.locator('[data-action="layout-object-frame"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toHaveText(/^Framed 6064b Plant Bush/);
  await expect(page.locator("#camera-state")).not.toHaveText(camera ?? "");

  await page.keyboard.press("ArrowRight");
  await expect(plant.locator('[data-action="layout-object-edit"]')).toBeFocused();
  await page.keyboard.press("Enter");
  const edit = panel.getByRole("region", { name: /^Edit / });
  await expect(edit.getByRole("heading")).toBeFocused();
  await expect(status).toHaveText(/^Editing 6064b Plant Bush/);

  await edit.getByLabel("Name", { exact: true }).fill("Station bush");
  await edit.getByRole("button", { name: "Save name" }).press("Enter");
  await expect(status).toHaveText("Renamed 6064b Plant Bush, Green to Station bush.");
  await expect(edit.getByRole("button", { name: "Save name" })).toBeFocused();

  await panel.getByLabel("Filter objects").fill("Station bush");
  const renamed = panel.locator("[data-layout-object]");
  await expect(renamed).toHaveCount(1);
  const before = await renamed.innerText();
  await edit.getByRole("button", { name: /^X \+1/ }).press("Enter");
  await expect(status).toHaveText(/^Moved Station bush to /);
  await expect(renamed).not.toHaveText(before);
  await edit.getByRole("button", { name: "Turn", exact: true }).press("Enter");
  await expect(status).toHaveText(/^Turned Station bush/);

  await edit.getByRole("button", { name: "Delete" }).press("Enter");
  await expect(status).toHaveText("Deleted Station bush. Undo restores it.");
  await expect(renamed).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Undo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toHaveText(/^Undid /);
  await expect(renamed).toHaveCount(1);

  await panel.getByLabel("Filter objects").fill("");
  await editor.chooseMode("plan");
  const check = page.locator('[data-action="check-this-layout"]');
  if (!(await check.isVisible())) await page.locator("details.layout-checks > summary").click();
  await check.click();
  await expect.poll(async () => (await editor.plans()).length).toBe(1);
  await panel.getByLabel("Group by").selectOption("table");
  await expect(status).toHaveText(/^Grouped by table\./);
  await expect(panel.locator(".layout-objects-group > summary")).toHaveText(["Table 1 (80)"]);

  await panel.getByLabel("Filter objects").fill("Burlington");
  const train = panel.locator("[data-layout-object]");
  await expect(train).toHaveCount(1);
  await train.locator('[data-action="layout-object-edit"]').press("Enter");
  await expect(status).toHaveText(/^Editing .*Burlington.*Table 1/);
  await panel
    .locator(".layout-objects-edit")
    .getByRole("button", { name: "Turn round" })
    .press("Enter");
  await expect(status).toHaveText(/^Turned .*, Table 1\.$/);
  await expect(panel.locator(".layout-objects-edit")).toBeVisible();

  await panel.getByLabel("Filter objects").fill("nothing matches this");
  await expect(panel.getByText("No placed objects match “nothing matches this”.")).toBeVisible();

  await page.setViewportSize({ width: 393, height: 852 });
  await open();
  await expect(panel).toBeVisible();
  await panel.getByLabel("Filter objects").fill("Station bush");
  await expect(panel.locator("[data-layout-object]")).toBeVisible();
  await expect(panel.locator("[data-layout-object]")).toBeInViewport();
  const panelBox = await page.locator(".side-panel").boundingBox();
  const editBox = await panel.locator('[data-action="layout-object-edit"]').boundingBox();
  expect(panelBox).not.toBeNull();
  expect(editBox).not.toBeNull();
  if (panelBox !== null && editBox !== null) {
    expect(editBox.x + editBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
  }
});

test("the placed objects list says when an empty world has nothing placed", async ({ page }) => {
  await EditorPage.open(page);
  await page.getByRole("link", { name: "Browse placed objects" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.locator(".layout-objects-panel").getByText("Nothing is placed in this layout yet."),
  ).toBeVisible();
});
