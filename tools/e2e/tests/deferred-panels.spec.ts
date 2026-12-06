import { expect, test, type Page, type Route } from "@playwright/test";
import { EditorPage, chooseShellMode } from "./editor-page.ts";

const DEFERRED_CHUNK = /\/assets\/deferred-panels-[^/]+\.js$/u;
const SHOWN = ".shell-section:not([hidden])";
const FAILURE = ".deferred-failure";
const BUILD_UI = [
  ".library",
  ".world-menu",
  ".minimap",
  '.toolbar [data-action="draw-track"]',
  ".editor canvas",
];

const FAILURES = [
  { name: "is aborted", block: (route: Route) => route.abort("failed") },
  { name: "answers 404", block: (route: Route) => route.fulfill({ status: 404, body: "" }) },
] as const;

function disconnected(route: Route): Promise<void> {
  return route.abort("internetdisconnected");
}

const PANEL_TEXTS = [
  "Event details",
  "Table library",
  "Nothing to run yet",
  "Go to a lattice point",
];

function chunkRequests(page: Page): ReadonlyArray<string> {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (DEFERRED_CHUNK.test(request.url())) urls.push(request.url());
  });
  return urls;
}

async function expectPanelsOnlyInDeferredChunk(page: Page, deferredUrl: string): Promise<void> {
  const mainSrc = await page
    .locator('script[type="module"][src*="/assets/index-"]')
    .getAttribute("src");
  expect(mainSrc).not.toBeNull();
  const [deferred, main] = await Promise.all([
    page.request.get(deferredUrl),
    page.request.get(new URL(mainSrc ?? "", page.url()).href),
  ]);
  const deferredCode = await deferred.text();
  const mainCode = await main.text();
  for (const text of PANEL_TEXTS) {
    expect(deferredCode, `the deferred chunk holds "${text}"`).toContain(text);
    expect(mainCode, `the main chunk leaves "${text}" out`).not.toContain(text);
  }
}

async function expectNotice(page: Page, heading: string): Promise<void> {
  const section = page.locator(`${SHOWN} :is(.deferred-panel, .deferred-play)`, {
    has: page.getByRole("heading", { name: heading, exact: true }),
  });
  await expect(section).toBeVisible();
  await expect(section).toContainText(/didn't load/iu);
}

async function expectBuildIntact(editor: EditorPage, page: Page): Promise<void> {
  await expect(editor.root).toHaveAttribute("data-status", "ready");
  for (const selector of BUILD_UI) await expect(page.locator(selector).first()).toBeVisible();
}

for (const failure of FAILURES) {
  test(`when the deferred panels' chunk ${failure.name}, the editor stays ready with Build intact, the Stats drawer, Event, Plan and Play each say they didn't load, Play keeps a working Leave button, Try again loads the panels once the chunk is back, and their code is in that chunk, not the main one`, async ({
    page,
  }) => {
    const requests = chunkRequests(page);
    await page.route(DEFERRED_CHUNK, failure.block);
    const editor = await EditorPage.openStarter(page, "train-loop");

    expect(requests.length).toBeGreaterThan(0);
    await expectBuildIntact(editor, page);
    await expectNotice(page, "Stats");
    await expect(page.locator(".editor-hud")).toHaveCount(0);

    await chooseShellMode(page, "plan");
    await expectNotice(page, "Event");
    await expectNotice(page, "Plan");
    await expect(page.locator(".plan-panel, .event-panel")).toHaveCount(0);

    await chooseShellMode(page, "play");
    await expectNotice(page, "Play");
    const fallback = page.locator(".deferred-play");
    const retry = fallback.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await expect(fallback.locator('[data-action="stop-play"]')).toBeEnabled();

    const beforeRetry = requests.length;
    await retry.click();
    await expect.poll(() => requests.length).toBeGreaterThan(beforeRetry);
    await expect(fallback.getByRole("alert")).toBeVisible();
    await expect(editor.root).toHaveAttribute("data-status", "ready");

    await page.unroute(DEFERRED_CHUNK, failure.block);
    await retry.click();
    await expect(page.locator("section.play-panel")).toBeVisible();
    await expect(page.locator(FAILURE)).toHaveCount(0);
    await expect(page.locator(".editor-hud")).toHaveCount(1);

    await page.locator('section.play-panel [data-action="stop-play"]').click();
    await chooseShellMode(page, "plan");
    await expect(page.locator(".plan-panel")).toBeVisible();
    await expect(page.locator(".event-panel")).toBeVisible();
    await expect(editor.root).toHaveAttribute("data-status", "ready");
    await expectPanelsOnlyInDeferredChunk(page, requests.at(-1) ?? "");
  });
}

test("when the browser is offline for the deferred panels' chunk, the editor stays ready with the notice and Try again, and coming back online loads the panels by itself", async ({
  page,
  context,
}) => {
  await page.route(DEFERRED_CHUNK, disconnected);
  const editor = await EditorPage.open(page);

  await expectBuildIntact(editor, page);
  await chooseShellMode(page, "plan");
  await expectNotice(page, "Plan");
  await expect(
    page.locator(`${SHOWN} ${FAILURE}`).getByRole("button", { name: "Try again" }).first(),
  ).toBeVisible();

  await page.unroute(DEFERRED_CHUNK, disconnected);
  await context.setOffline(true);
  await context.setOffline(false);

  await expect(page.locator(".plan-panel")).toBeVisible();
  await expect(page.locator(".event-panel")).toBeVisible();
  await expect(page.locator(FAILURE)).toHaveCount(0);
  await expect(editor.root).toHaveAttribute("data-status", "ready");
});
