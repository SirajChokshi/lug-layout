import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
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

async function browserSession(profile: string): Promise<BrowserContext> {
  const { baseURL, viewport, deviceScaleFactor, launchOptions } = test.info().project.use;
  return chromium.launchPersistentContext(profile, {
    ...launchOptions,
    ...(baseURL === undefined ? {} : { baseURL }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
  });
}

async function offlineWorkers(page: Page): Promise<number> {
  return page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
}

async function keptPictures(page: Page): Promise<{
  readonly listed: readonly string[];
  readonly kept: ReadonlySet<string>;
  readonly pageLoaded: ReadonlySet<string>;
}> {
  const found = await page.evaluate(async () => {
    const data = await caches.open("brr-offline-data");
    const keys = (await data.keys()).map((key) => key.url);
    const listed: string[] = [];
    for (const manifestKey of keys.filter((url) => /\/manifest\.[0-9a-f]{16}\.json$/u.test(url))) {
      const manifest: unknown = await (await data.match(manifestKey))?.json();
      if (
        typeof manifest !== "object" ||
        manifest === null ||
        !("thumbnails" in manifest) ||
        !Array.isArray(manifest.thumbnails)
      ) {
        continue;
      }
      for (const thumbnail of manifest.thumbnails as readonly unknown[]) {
        if (
          typeof thumbnail === "object" &&
          thumbnail !== null &&
          "file" in thumbnail &&
          typeof thumbnail.file === "string"
        ) {
          listed.push(new URL(thumbnail.file, manifestKey).href);
        }
      }
    }
    const pageLoaded = performance.getEntriesByType("resource").map((entry) => entry.name);
    return { listed, kept: keys, pageLoaded };
  });
  return { listed: found.listed, kept: new Set(found.kept), pageLoaded: new Set(found.pageLoaded) };
}

async function listedPictures(page: Page): Promise<{ listed: number; kept: number }> {
  const { listed, kept } = await keptPictures(page);
  return { listed: listed.length, kept: listed.filter((url) => kept.has(url)).length };
}

async function prefetchedPictures(page: Page): Promise<number> {
  const { listed, kept, pageLoaded } = await keptPictures(page);
  return listed.filter((url) => kept.has(url) && !pageLoaded.has(url)).length;
}

test("the offline worker starts, and keeps library pictures, only once the editor has opened a world", async ({
  page,
}) => {
  await page.goto("/?api=webgl2&state=1&dev=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: 180_000,
  });
  await expect(page.locator(".welcome")).toHaveCount(1);
  await page.waitForTimeout(3_000);
  await expect(page.locator(".welcome")).toHaveCount(1);
  expect(await offlineWorkers(page)).toBe(0);
  expect(await prefetchedPictures(page)).toBe(0);

  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: 180_000 });
  await keptForOffline(page);
  await keptSettled(page);
  expect(await prefetchedPictures(page)).toBeGreaterThan(0);
});

test("a picture prefetch cut off by closing the browser resumes in the next session, whose worker settles only once every listed picture is kept", async () => {
  const profile = test.info().outputPath("profile");
  const first = await browserSession(profile);
  const page = first.pages()[0] ?? (await first.newPage());
  await EditorPage.openStarter(page, "train-loop");
  await keptForOffline(page);
  await expect
    .poll(async () => (await listedPictures(page)).kept, { timeout: KEPT_TIMEOUT_MS })
    .toBeGreaterThan(0);
  const cutOff = await listedPictures(page);
  await first.close();

  const second = await browserSession(profile);
  const reopened = second.pages()[0] ?? (await second.newPage());
  await reopened.goto("/?api=webgl2&state=1&dev=1");
  await reopened.waitForFunction(
    () => {
      const root = document.querySelector(".editor");
      return (
        root?.getAttribute("data-status") === "ready" &&
        root.getAttribute("data-opening") === "" &&
        (root.getAttribute("data-world") ?? "") !== "" &&
        document.querySelector(".welcome") === null
      );
    },
    null,
    { timeout: 180_000, polling: 16 },
  );
  await keptSettled(reopened);
  const settled = await listedPictures(reopened);
  await second.close();
  expect({ cutOffPartWay: cutOff.kept < cutOff.listed, settled }).toEqual({
    cutOffPartWay: true,
    settled: { listed: cutOff.listed, kept: cutOff.listed },
  });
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
