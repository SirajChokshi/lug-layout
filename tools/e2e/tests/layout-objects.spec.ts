import { fileURLToPath } from "node:url";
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
  await expect(page.locator(".editor")).toHaveAttribute("data-layout", "narrow");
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

test("edited objects keep their place in the list, and undoing every edit returns focus and announces once", async ({
  page,
}) => {
  await EditorPage.openStarter(page, "train-loop");
  const panel = page.locator(".layout-objects-panel");
  const status = panel.locator(".layout-objects-status");
  const overlay = page.locator(".tool-outcome");
  await page.getByRole("link", { name: "Browse placed objects" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByLabel("Filter objects")).toBeFocused();

  const models = panel
    .getByRole("list", { name: "Models", exact: true })
    .locator("[data-layout-object]");
  const order = () =>
    models.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-layout-object")));
  await expect(models.nth(2)).toBeVisible();
  const initial = await order();
  expect(initial.length).toBeGreaterThan(2);
  const first = panel.locator(`[data-layout-object="${initial[0]}"]`);
  const firstSelect = first.locator('[data-action="layout-object-select"]');
  const edit = panel.locator(".layout-objects-edit");
  const undo = panel.getByRole("button", { name: "Undo" });

  await first.locator('[data-action="layout-object-edit"]').press("Enter");
  await edit.getByLabel("Name", { exact: true }).fill("First model");
  await edit.getByRole("button", { name: "Save name" }).press("Enter");
  await expect(status).toHaveText(/^Renamed .* to First model\.$/);
  expect(await order()).toEqual(initial);

  await edit.getByRole("button", { name: /^X \+1/ }).press("Enter");
  await expect(status).toHaveText(/^Moved First model to /);
  expect(await order()).toEqual(initial);

  await edit.getByRole("button", { name: "Delete" }).press("Enter");
  await expect(status).toHaveText("Deleted First model. Undo restores it.");
  await expect(undo).toBeFocused();
  await expect(overlay).toHaveAttribute("aria-live", "off");

  for (let remaining = 3; remaining > 0; remaining--) {
    await undo.focus();
    await page.keyboard.press("Enter");
    await expect(status).toHaveText(/^Undid /);
    await expect(firstSelect).toBeFocused();
    await expect(overlay).toHaveAttribute("aria-live", "off");
    expect(await order()).toEqual(initial);
    if (remaining === 2)
      await expect(first.locator(".layout-object-name")).toHaveText("First model");
  }
  await expect(first.locator(".layout-object-name")).not.toHaveText("First model");
  await expect(undo).toHaveAttribute("aria-disabled", "true");

  const track = panel
    .getByRole("list", { name: "Track", exact: true })
    .locator("[data-layout-object]")
    .first();
  await track.locator('[data-action="layout-object-edit"]').press("Enter");
  await edit.getByRole("button", { name: "Turn", exact: true }).press("Enter");
  await expect(status).toHaveText(/^Turned /);
  await undo.press("Enter");
  await expect(status).toHaveText(/^Undid /);
  await expect(undo).toHaveAttribute("aria-disabled", "true");
  await expect(
    panel
      .getByRole("list", { name: "Track", exact: true })
      .locator('[data-layout-object][data-selected] [data-action="layout-object-select"]'),
  ).toBeFocused();
});

test("the placed objects list follows the visible level", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(600);
  for (const z of [-640, 640]) await editor.placeAt("ldraw:3811@2", { x: 0, z });
  const module = await editor.importModel(
    fileURLToPath(
      new URL("../../../packages/test-fixtures/mils/my-viaduct-module.ldr", import.meta.url),
    ),
  );
  expect(module.status, module.text).toBe("placeable");
  await editor.placeAt(module.item, { x: 0, z: 0 });
  await editor.escape();
  await page.locator('[data-action="view-plan"]').click();

  const panel = page.locator(".layout-objects-panel");
  await page.getByRole("link", { name: "Browse placed objects" }).focus();
  await page.keyboard.press("Enter");
  await panel.getByLabel("Group by").selectOption("type");
  const unavailable = panel.locator('[data-action="layout-object-select"][aria-disabled="true"]');
  await expect(panel.locator("[data-layout-object]")).toHaveCount(3);
  await expect(unavailable).toHaveCount(0);

  await page.getByRole("button", { name: "Levels" }).click();
  const raised = page.locator(
    '[data-action^="level-"]:not([data-action="level-all"]):not([data-action="level-0"])',
  );
  await raised.first().click();
  await expect(unavailable).toHaveCount(2);

  await page.getByRole("button", { name: "Levels" }).click();
  await page.locator('[data-action="level-all"]').click();
  await expect(unavailable).toHaveCount(0);
});
