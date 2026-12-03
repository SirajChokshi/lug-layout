import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const TABLE_FROM: LatticePoint = { x: -800, z: -320 };
const TABLE_TO: LatticePoint = { x: 640, z: 320 };
const SHED_AT: LatticePoint = { x: -1120, z: -480 };
const SHED = "my-shed.ldr";
const ISSUE_INK = { r: 224, g: 17, b: 95 };
const INK_TOLERANCE = 40;
const OUTLINE_SEEN_PX = 40;
const PLAN_ZOOM_STEP = -300;
const PLAN_ZOOM_STEPS = 3;

function shed(): string {
  return [
    "0 My shed",
    `0 Name: ${SHED}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

async function issueInkPixels(page: Page): Promise<number> {
  const png = await page.locator("canvas.scene").screenshot();
  return page.evaluate(
    async ([bytes, ink, tolerance]) => {
      const bitmap = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2D canvas to read the scene back");
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let inked = 0;
      for (let i = 0; i < data.length; i += 4) {
        const near =
          Math.abs((data[i] ?? 0) - ink.r) <= tolerance &&
          Math.abs((data[i + 1] ?? 0) - ink.g) <= tolerance &&
          Math.abs((data[i + 2] ?? 0) - ink.b) <= tolerance;
        if (near) inked++;
      }
      return inked;
    },
    [[...png], ISSUE_INK, INK_TOLERANCE] as const,
  );
}

test("in the 2D plan a plan issue's outline is drawn over the model it rings: a user's own model off the table shows its outline", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  const file = test.info().outputPath(SHED);
  await writeFile(file, shed());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, SHED_AT);
  await editor.escape();
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.goTo(SHED_AT);
  for (let step = 0; step < PLAN_ZOOM_STEPS; step++) await editor.zoomAt(SHED_AT, PLAN_ZOOM_STEP);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: test.info().outputPath("issue-outline-in-the-plan.png") });

  expect(await issueInkPixels(page)).toBeGreaterThan(OUTLINE_SEEN_PX);
});
