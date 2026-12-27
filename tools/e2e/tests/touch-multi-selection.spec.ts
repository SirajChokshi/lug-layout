import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import {
  closeDrawers,
  EditorPage,
  editStateText,
  newWorldFromFileMenu,
  STUD,
  type LatticePoint,
} from "./editor-page.ts";

const MODEL = [
  "0 FILE my-phone-cabin.ldr",
  "0 My cabin with a separate roof",
  "0 Name: my-phone-cabin.ldr",
  "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 my-phone-roof.ldr",
  "0 NOFILE",
  "0 FILE my-phone-roof.ldr",
  "0 My roof",
  "1 4 0 -16 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 NOFILE",
  "",
].join("\n");

const A: LatticePoint = { x: -240, z: 0 };
const B: LatticePoint = { x: 0, z: 0 };
const C: LatticePoint = { x: 240, z: 0 };
const EMPTY: LatticePoint = { x: 0, z: -240 };

async function point(editor: EditorPage, at: LatticePoint): Promise<{ x: number; y: number }> {
  const screen = await editor.screenOf(at);
  return { x: screen.sx, y: screen.sy };
}

async function tap(page: Page, editor: EditorPage, at: LatticePoint): Promise<void> {
  const screen = await point(editor, at);
  await page.touchscreen.tap(screen.x, screen.y);
}

async function drag(
  page: Page,
  editor: EditorPage,
  from: LatticePoint,
  to: LatticePoint,
): Promise<void> {
  const start = await point(editor, from);
  const end = await point(editor, to);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  for (let step = 1; step <= 12; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: start.x + ((end.x - start.x) * step) / 12,
          y: start.y + ((end.y - start.y) * step) / 12,
        },
      ],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

interface SavedWorld {
  readonly world: {
    readonly placements: { readonly group: ReadonlyArray<number | null> };
  };
}

for (const view of [
  { name: "portrait", width: 393, height: 852 },
  { name: "landscape", width: 852, height: 393 },
]) {
  test.describe(view.name, () => {
    test.use({
      viewport: { width: view.width, height: view.height },
      hasTouch: true,
      isMobile: true,
    });

    test(`a phone builder in ${view.name} taps to select separate models, then moves, assigns and groups them`, async ({
      page,
    }) => {
      const file = test.info().outputPath("my-phone-cabin.mpd");
      await writeFile(file, MODEL);
      const editor = await EditorPage.open(page);
      await editor.serveLdrawLibrary();
      const imported = await editor.importModel(file);
      expect(imported.status, imported.text).toBe("placeable");
      for (const at of [A, B, C]) await editor.placeAt(imported.item, at);
      await editor.escape();
      await editor.escape();
      await closeDrawers(page);
      await editor.waitForFarTierAndMeshesSettled();

      const bar = page.getByRole("group", { name: "Multiple selection" });
      await tap(page, editor, A);
      await expect(editor.root).toHaveAttribute("data-selection-count", "1");
      await bar.getByRole("button", { name: "Select several" }).tap();
      await tap(page, editor, C);
      await expect(editor.root).toHaveAttribute("data-selection-count", "2");
      await expect(bar).toContainText("2 models selected");

      await tap(page, editor, B);
      await expect(editor.root).toHaveAttribute("data-selection-count", "3");
      await tap(page, editor, B);
      await expect(editor.root).toHaveAttribute("data-selection-count", "2");
      await tap(page, editor, EMPTY);
      await expect(editor.root).toHaveAttribute("data-selection-count", "2");

      const box = await bar.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(view.width);
        expect(box.y + box.height).toBeLessThanOrEqual(view.height);
      }

      const before = await editor.poses();
      await drag(page, editor, A, { x: A.x, z: A.z + 8 * STUD });
      await expect
        .poll(async () => (await editor.poses()).map((pose) => pose.z))
        .toEqual(before.map((pose) => (pose.x === B.x ? pose.z : pose.z + 8 * STUD)));
      await expect(editor.root).toHaveAttribute("data-selection-count", "2");

      await bar.getByRole("button", { name: "Selection actions" }).tap();
      const panel = page.locator(".side-panel .selection-panel");
      await expect(panel).toBeVisible();
      await panel.getByLabel("Owner").selectOption({ label: "New builder…" });
      await panel.getByRole("textbox", { name: "New builder's name" }).fill("Test builder");
      await panel.getByRole("button", { name: "Add", exact: true }).tap();
      await expect(panel.getByLabel("Owner").locator("option:checked")).toHaveText("Test builder");
      await closeDrawers(page);

      for (const at of [A, C]) {
        const moved = { x: at.x, z: at.z + 8 * STUD };
        await tap(page, editor, moved);
        await expect(editor.root).toHaveAttribute("data-selection-count", "1");
        await bar.getByRole("button", { name: "Selection actions" }).tap();
        await expect(panel.getByLabel("Owner").locator("option:checked")).toHaveText(
          "Test builder",
        );
        await closeDrawers(page);
        await tap(page, editor, moved);
        await expect(editor.root).toHaveAttribute("data-selection-count", "2");
      }
      await tap(page, editor, B);
      await tap(page, editor, { x: A.x, z: A.z + 8 * STUD });
      await tap(page, editor, { x: C.x, z: C.z + 8 * STUD });
      await expect(editor.root).toHaveAttribute("data-selection-count", "1");
      await bar.getByRole("button", { name: "Selection actions" }).tap();
      await expect(panel.getByLabel("Owner").locator("option:checked")).toHaveText("No owner");
      await closeDrawers(page);
      await tap(page, editor, B);
      await tap(page, editor, { x: A.x, z: A.z + 8 * STUD });
      await tap(page, editor, { x: C.x, z: C.z + 8 * STUD });
      await expect(editor.root).toHaveAttribute("data-selection-count", "2");

      await bar.getByRole("button", { name: "Group", exact: true }).tap();
      await expect
        .poll(async () => {
          const state: SavedWorld = JSON.parse(await editStateText(page));
          return state.world.placements.group.filter((group) => group !== null).length;
        })
        .toBe(2);

      await bar.getByRole("button", { name: "Clear" }).tap();
      await expect(editor.root).toHaveAttribute("data-selection-count", "0");
      await page.locator('[data-action="view-plan"]').tap();
      await tap(page, editor, B);
      await expect(editor.root).toHaveAttribute("data-selection-count", "1");
      await tap(page, editor, { x: C.x, z: C.z + 8 * STUD });
      await expect(editor.root).toHaveAttribute("data-selection-count", "3");

      await bar.getByRole("button", { name: "Done" }).tap();
      await expect(editor.root).toHaveAttribute("data-selection-count", "3");
      await tap(page, editor, B);
      await expect(editor.root).toHaveAttribute("data-selection-count", "1");

      await bar.getByRole("button", { name: "Select several" }).tap();
      await page.locator('[data-action="draw-track"]').tap();
      await expect(editor.root).toHaveAttribute("data-mode", "track");
      await expect(bar).toBeHidden();
      await page.locator(".toolbar").getByRole("button", { name: "Select", exact: true }).tap();
      await expect(bar.getByRole("button", { name: "Select several" })).toBeVisible();

      await bar.getByRole("button", { name: "Select several" }).tap();
      await expect(bar.getByRole("button", { name: "Done" })).toBeVisible();
      await editor.saved();
      await newWorldFromFileMenu(page, "Another world");
      await editor.worldOpened();
      await expect(bar.getByRole("button", { name: "Select several" })).toBeVisible();
      await expect(bar.getByRole("button", { name: "Done" })).toHaveCount(0);
    });
  });
}
