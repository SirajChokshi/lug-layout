import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage } from "./editor-page.ts";

const GARDEN = fileURLToPath(
  new URL("../../../packages/test-fixtures/user-files/my-friends-garden.ldr", import.meta.url),
);
const KEPT_TIMEOUT_MS = 60_000;
const REGISTRATION_WAIT_MS = 10_000;

async function keptForOffline(page: Page): Promise<void> {
  const registered = await page.evaluate(async (waitMs) => {
    const timeout = new Promise<false>((resolve) => setTimeout(() => resolve(false), waitMs));
    return Promise.race([navigator.serviceWorker.ready.then(() => true), timeout]);
  }, REGISTRATION_WAIT_MS);
  if (!registered) return;
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          if (navigator.serviceWorker.controller === null) return false;
          const keys = (
            await Promise.all(
              (await caches.keys()).map(async (name) => (await caches.open(name)).keys()),
            )
          ).flat();
          const urls = keys.map((key) => key.url);
          return (
            urls.some((url) => url.endsWith("/index.html")) &&
            urls.some((url) => /\/manifest\.[0-9a-f]{16}\.json$/u.test(url))
          );
        }),
      { timeout: KEPT_TIMEOUT_MS },
    )
    .toBe(true);
}

async function keptSettled(page: Page): Promise<void> {
  const settled = await page.evaluate(async (waitMs) => {
    const controller = navigator.serviceWorker.controller;
    if (controller === null) return false;
    const urls = performance.getEntriesByType("resource").map((entry) => entry.name);
    const channel = new MessageChannel();
    const replied = new Promise<boolean>((resolve) => {
      channel.port1.addEventListener("message", () => resolve(true), { once: true });
      channel.port1.start();
    });
    controller.postMessage(urls, [channel.port2]);
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs));
    return Promise.race([replied, timeout]);
  }, KEPT_TIMEOUT_MS);
  expect(settled, "the offline worker settles every kept write before the network goes").toBe(true);
}

async function brokenThumbnails(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLImageElement>(".palette img")].filter(
        (image) => image.complete && image.naturalWidth === 0,
      ).length,
  );
}

test("a saved world with a custom model reopens, shows its library pictures and keeps editing after the network is gone", async ({
  page,
  context,
}) => {
  const editor = await EditorPage.openStarter(page, "train-loop");
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(GARDEN);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.saved();
  const saved = await editor.poses();
  expect(saved.some((pose) => pose.item === imported.item)).toBe(true);
  await keptForOffline(page);
  await keptSettled(page);

  await context.unrouteAll({ behavior: "ignoreErrors" });
  await context.setOffline(true);

  await editor.reload();
  await expect.poll(() => editor.poses(), { timeout: 180_000 }).toEqual(saved);
  await expect(page.locator(".world-title-name")).toHaveText("Train loop");
  await expect
    .poll(() => page.locator(".palette img").count(), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect.poll(() => brokenThumbnails(page)).toBe(0);

  await editor.select({ x: 0, z: 0 });
  await editor.press("Delete");
  await expect.poll(async () => (await editor.poses()).length).toBe(saved.length - 1);
  await editor.undo();
  await expect.poll(() => editor.poses()).toEqual(saved);
  await editor.redo();
  await expect.poll(async () => (await editor.poses()).length).toBe(saved.length - 1);
  await editor.saved();
  const edited = await editor.poses();

  await editor.reload();
  await expect.poll(() => editor.poses(), { timeout: 180_000 }).toEqual(edited);
});

test("every library picture shows once the network is gone, also those never scrolled into view while online", async ({
  page,
  context,
}) => {
  const editor = await EditorPage.openStarter(page, "train-loop");
  await editor.serveLdrawLibrary();
  await editor.saved();
  await keptForOffline(page);
  await keptSettled(page);

  await context.unrouteAll({ behavior: "ignoreErrors" });
  await context.setOffline(true);

  await editor.reload();
  await expect(page.locator(".world-title-name")).toHaveText("Train loop");
  await expect
    .poll(() => page.locator(".palette img").count(), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect.poll(() => brokenThumbnails(page)).toBe(0);
});
