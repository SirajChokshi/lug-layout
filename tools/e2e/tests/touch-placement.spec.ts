import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { closeDrawers, EditorPage, STUD } from "./editor-page.ts";

const CABIN = [
  "0 my-signal-cabin.ldr, a user's own signal cabin",
  "0 Name: my-signal-cabin.ldr",
  "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 4 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

interface Point {
  readonly x: number;
  readonly y: number;
}

async function drag(page: Page, from: Point, to: Point): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ ...from, id: 0 }],
  });
  for (let step = 1; step <= 8; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: from.x + ((to.x - from.x) * step) / 8,
          y: from.y + ((to.y - from.y) * step) / 8,
          id: 0,
        },
      ],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

for (const view of [
  { name: "portrait", width: 393, height: 852 },
  { name: "landscape", width: 852, height: 393 },
]) {
  test.describe(`on a phone in ${view.name}`, () => {
    test.use({
      viewport: { width: view.width, height: view.height },
      hasTouch: true,
      isMobile: true,
    });

    test("a builder previews, adjusts, cancels and confirms a custom model by touch", async ({
      page,
    }) => {
      const file = test.info().outputPath("my-signal-cabin.ldr");
      await writeFile(file, CABIN);
      const editor = await EditorPage.open(page);
      await editor.serveLdrawLibrary();
      const cabin = await editor.importModel(file);
      expect(cabin.status, cabin.text).toBe("placeable");
      await editor.escape();
      await closeDrawers(page);

      const first = await editor.screenOf({ x: -8 * STUD, z: 0 });
      const second = await editor.screenOf({ x: 8 * STUD, z: 0 });
      await editor.choose(cabin.item);
      await closeDrawers(page);
      const panel = page.getByRole("region", { name: "Placement preview" });
      await page.touchscreen.tap(first.sx, first.sy);
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("button", { name: "Place", exact: true })).toBeEnabled();
      await expect.poll(async () => (await editor.hoverPlacement())?.pose.x).toBeDefined();
      expect(await editor.poses()).toEqual([]);
      const initial = (await editor.hoverPlacement())?.pose;

      await drag(page, { x: first.sx, y: first.sy }, { x: second.sx, y: second.sy });
      await expect.poll(async () => (await editor.hoverPlacement())?.pose.x).not.toBe(initial?.x);
      expect(await editor.poses()).toEqual([]);

      const dragged = (await editor.hoverPlacement())?.pose;
      await panel.getByRole("button", { name: "Move preview up one stud" }).tap();
      await expect
        .poll(async () => {
          const pose = (await editor.hoverPlacement())?.pose;
          return pose === undefined
            ? 0
            : Math.abs(pose.x - (dragged?.x ?? 0)) + Math.abs(pose.z - (dragged?.z ?? 0));
        })
        .toBe(STUD);

      const rotation = (await editor.hoverPlacement())?.pose.rot;
      await panel.getByRole("button", { name: "Rotate" }).tap();
      await expect.poll(async () => (await editor.hoverPlacement())?.pose.rot).not.toBe(rotation);

      const box = await panel.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(view.width);
        expect(box.y + box.height).toBeLessThanOrEqual(view.height);
      }

      await expect.poll(async () => (await editor.hoverPlacement())?.accepted).toBe(true);
      const shown = (await editor.hoverPlacement())?.pose;
      await panel.getByRole("button", { name: "Place", exact: true }).tap();
      await expect.poll(async () => (await editor.poses()).length).toBe(1);
      const placed = (await editor.poses())[0];
      expect(placed && { x: placed.x, z: placed.z, rot: placed.rot }).toEqual(
        shown && { x: shown.x, z: shown.z, rot: shown.rot },
      );

      await page.touchscreen.tap(first.sx, first.sy);
      await expect(panel.getByRole("button", { name: "Place", exact: true })).toBeEnabled();
      await panel.getByRole("button", { name: "Cancel" }).tap();
      await expect(panel).toBeHidden();
      await expect(editor.root).toHaveAttribute("data-mode", "select");
      expect(await editor.poses()).toHaveLength(1);

      await editor.choose(cabin.item);
      await closeDrawers(page);
      await page.mouse.move(first.sx, first.sy);
      await page.mouse.click(first.sx, first.sy);
      await expect.poll(async () => (await editor.poses()).length).toBe(2);
    });

    test("a builder switches between hotbar parts before, during and after a touch preview", async ({
      page,
    }) => {
      const green = "ldraw:3811@2";
      const tan = "ldraw:3811@19";
      await page.addInitScript(
        (stored) => localStorage.setItem("brr.hotbar", stored),
        JSON.stringify({
          version: 1,
          clock: 2,
          slots: [
            { item: green, pick: green, lastUsed: 1, pinned: false },
            { item: tan, pick: tan, lastUsed: 2, pinned: false },
          ],
        }),
      );
      const editor = await EditorPage.open(page);
      await closeDrawers(page);
      const slot = (item: string) => page.locator(`.hotbar .hotbar-slot[data-item="${item}"]`);
      const panel = page.getByRole("region", { name: "Placement preview" });
      const place = panel.getByRole("button", { name: "Place", exact: true });
      const pick = async (item: string): Promise<void> => {
        await expect(slot(item)).toBeVisible();
        const dock = await page.locator(".hotbar-dock").boundingBox();
        const controls = await panel.boundingBox();
        expect(dock).not.toBeNull();
        expect(controls).not.toBeNull();
        if (dock && controls) {
          expect(controls.y).toBeGreaterThanOrEqual(0);
          expect(controls.y + controls.height).toBeLessThanOrEqual(dock.y);
          expect(dock.y + dock.height).toBeLessThanOrEqual(view.height);
        }
        await slot(item).tap();
        await expect(slot(item)).toHaveAttribute("aria-pressed", "true");
        await expect(place).toBeDisabled();
      };

      await slot(green).tap();
      await expect(panel).toBeVisible();
      await pick(tan);
      await pick(green);

      const first = await editor.screenOf({ x: -16 * STUD, z: 0 });
      const second = await editor.screenOf({ x: 16 * STUD, z: 0 });
      await page.touchscreen.tap(first.sx, first.sy);
      await expect(place).toBeEnabled();
      await pick(tan);
      expect(await editor.poses()).toEqual([]);

      await page.touchscreen.tap(second.sx, second.sy);
      await expect.poll(async () => (await editor.hoverPlacement())?.accepted).toBe(true);
      const shown = (await editor.hoverPlacement())?.pose;
      await place.tap();
      await expect.poll(async () => (await editor.poses()).length).toBe(1);
      const placed = (await editor.poses())[0];
      expect(placed && { x: placed.x, z: placed.z }).toEqual(shown && { x: shown.x, z: shown.z });

      await pick(green);
      await panel.getByRole("button", { name: "Cancel" }).tap();
      await expect(panel).toBeHidden();
      await expect(slot(green)).toBeVisible();
    });
  });
}
