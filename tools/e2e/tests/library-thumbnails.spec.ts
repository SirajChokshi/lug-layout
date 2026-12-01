import { expect, test, type Page } from "@playwright/test";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorPage } from "./editor-page.ts";

const FIRST_MODEL = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);
const SECOND_MODEL = fileURLToPath(
  new URL("../../../packages/import/test-data/terrain-module.ldr", import.meta.url),
);
const LONG_TASK_BUDGET_MS = 200;
const THUMBNAIL_TIMEOUT_MS = 120_000;
const DRAWN_THUMBNAIL = 'img.palette-thumb[data-thumb^="import:"]';

interface LongTaskLog {
  longTasksMs?: number[];
}

async function showThumbnailOf(page: Page, file: string): Promise<void> {
  await page.locator(".palette-search").fill(basename(file));
  await page.mouse.move(1, 1);
  await expect
    .poll(() => page.locator(DRAWN_THUMBNAIL).count(), { timeout: THUMBNAIL_TIMEOUT_MS })
    .toBe(1);
}

test("draws a user's model's library thumbnail without blocking the page: once one is drawn, drawing another runs no task longer than 200 ms", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  for (const file of [FIRST_MODEL, SECOND_MODEL]) {
    const outcome = await editor.importModel(file);
    expect(outcome.status, outcome.text).toBe("placeable");
  }
  await editor.escape();
  await showThumbnailOf(page, FIRST_MODEL);
  await page.evaluate(() => {
    const log = globalThis as unknown as LongTaskLog;
    log.longTasksMs = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) log.longTasksMs?.push(entry.duration);
    }).observe({ type: "longtask" });
  });
  await showThumbnailOf(page, SECOND_MODEL);
  const longTasksMs = await page.evaluate(
    () => (globalThis as unknown as LongTaskLog).longTasksMs ?? [],
  );

  expect(longTasksMs.filter((ms) => ms > LONG_TASK_BUDGET_MS)).toEqual([]);
});
