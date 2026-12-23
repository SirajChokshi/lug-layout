import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, openMinimap } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const MINIMAP_POINT = { across: 0.3, down: 0.6 } as const;

interface MinimapClicker {
  clicks: number;
  running: boolean;
}

function customShed(): string {
  return [
    "0 FILE minimap-shed.ldr",
    "0 Minimap shed",
    "0 Name: minimap-shed.ldr",
    "0 Author: Brick Railroad e2e",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 40 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

async function keepClickingTheMinimap(page: Page): Promise<void> {
  await page.evaluate(({ across, down }) => {
    const canvas = document.querySelector<HTMLCanvasElement>(".minimap canvas");
    if (!canvas) throw new Error("the minimap is not open");
    const clicker: MinimapClicker = { clicks: 0, running: true };
    Object.assign(window, { minimapClicker: clicker });
    const click = (): void => {
      if (!clicker.running) return;
      const rect = canvas.getBoundingClientRect();
      const at = {
        clientX: rect.left + rect.width * across,
        clientY: rect.top + rect.height * down,
        button: 0,
        pointerId: 1,
        pointerType: "mouse",
        bubbles: true,
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", at));
      canvas.dispatchEvent(new PointerEvent("pointerup", at));
      clicker.clicks++;
      setTimeout(click, 0);
    };
    click();
  }, MINIMAP_POINT);
}

async function stopClickingTheMinimap(page: Page): Promise<number> {
  return page.evaluate(() => {
    const { minimapClicker } = window as unknown as { minimapClicker: MinimapClicker };
    minimapClicker.running = false;
    return minimapClicker.clicks;
  });
}

test("clicking the minimap while a model imports keeps the view on a finite ground point, so the editor runs on and the world still saves", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.placeAt(GREEN_BASEPLATE, { x: 320, z: 320 });
  await editor.escape();
  await openMinimap(page);
  const file = test.info().outputPath("minimap-shed.ldr");
  await writeFile(file, customShed());

  await keepClickingTheMinimap(page);
  const imported = await editor.importModel(file);
  const clicks = await stopClickingTheMinimap(page);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

  expect(imported.status, imported.text).toBe("placeable");
  expect(clicks).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
  const view: Record<string, unknown> = JSON.parse(
    (await page.locator("#camera-state").textContent()) ?? "",
  );
  expect({ targetX: view["targetX"], targetZ: view["targetZ"] }).toEqual({
    targetX: expect.any(Number),
    targetZ: expect.any(Number),
  });
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready");
  await editor.saved();
});

test("Build opens with the minimap folded, one click on its heading opens it, and the next visit keeps the builder's choice", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.placeAt(GREEN_BASEPLATE, { x: 0, z: 0 });
  await editor.escape();
  const minimap = page.locator(".minimap");
  const heading = minimap.locator(":scope > summary");
  await expect(minimap).toBeVisible();
  await expect(minimap).not.toHaveAttribute("open", "");
  await expect(minimap.locator("canvas")).toHaveCount(0);

  await heading.click();
  await expect(minimap.locator("canvas")).toBeVisible();
  await editor.reload();
  await expect(minimap).toHaveAttribute("open", "");

  await heading.click();
  await expect(minimap).not.toHaveAttribute("open", "");
  await editor.reload();
  await expect(minimap).not.toHaveAttribute("open", "");
});
