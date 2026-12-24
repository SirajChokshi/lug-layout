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

async function prefetchedPictures(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const data = await caches.open("brr-offline-data");
    const keys = (await data.keys()).map((key) => key.url);
    const manifestKey = keys.find((url) => /\/manifest\.[0-9a-f]{16}\.json$/u.test(url));
    if (manifestKey === undefined) return -1;
    const manifest: unknown = await (await data.match(manifestKey))?.json();
    const listed =
      typeof manifest === "object" &&
      manifest !== null &&
      "thumbnails" in manifest &&
      Array.isArray(manifest.thumbnails)
        ? manifest.thumbnails.flatMap((thumbnail: unknown) =>
            typeof thumbnail === "object" &&
            thumbnail !== null &&
            "file" in thumbnail &&
            typeof thumbnail.file === "string"
              ? [new URL(thumbnail.file, manifestKey).href]
              : [],
          )
        : [];
    const pageLoaded = new Set(performance.getEntriesByType("resource").map((entry) => entry.name));
    const kept = new Set(keys);
    return listed.filter((url) => kept.has(url) && !pageLoaded.has(url)).length;
  });
}

test("library pictures are kept for offline only after the editor has opened", async ({ page }) => {
  await page.goto("/?api=webgl2&state=1&dev=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: 180_000,
  });
  await expect(page.locator(".welcome")).toHaveCount(1);
  await keptForOffline(page);
  await page.waitForTimeout(3_000);
  await expect(page.locator(".welcome")).toHaveCount(1);
  expect(await prefetchedPictures(page)).toBe(0);

  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: 180_000 });
  await keptSettled(page);
  expect(await prefetchedPictures(page)).toBeGreaterThan(0);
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
