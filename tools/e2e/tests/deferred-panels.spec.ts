import { LINK_SILENCE_LIMIT_MS } from "@brr/catalog/link-silence-limit";
import { expect, test, type Page, type Route } from "@playwright/test";
import { EditorPage, chooseShellMode } from "./editor-page.ts";

const DEFERRED_CHUNK = /\/assets\/deferred-panels-[^/]+\.js$/u;
const SHOWN = ".shell-section:not([hidden])";
const FAILURE = ".deferred-failure";
const TRY_AGAIN = '[data-action="retry-deferred-panels"]';
const RELOAD = '[data-action="reload-page"]';
const BUILD_UI = [
  ".library",
  ".side-panel .layers-panel",
  ".minimap",
  '.toolbar [data-action="draw-track"]',
  ".editor canvas",
];

const FAILURES = [
  { name: "is aborted", block: (route: Route) => route.abort("failed") },
  { name: "answers 404", block: (route: Route) => route.fulfill({ status: 404, body: "" }) },
] as const;

function aborted(route: Route): Promise<void> {
  return route.abort("failed");
}

function disconnected(route: Route): Promise<void> {
  return route.abort("internetdisconnected");
}

const PANEL_TEXTS = [
  "Count parts in",
  "Event details",
  "Table library",
  "Nothing to run yet",
  "Go to a lattice point",
  "Outside any plan",
];

function chunkRequests(page: Page): ReadonlyArray<string> {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (DEFERRED_CHUNK.test(request.url())) urls.push(request.url());
  });
  return urls;
}

function chunkRequestTypes(page: Page): ReadonlyArray<string> {
  const types: string[] = [];
  page.on("request", (request) => {
    if (DEFERRED_CHUNK.test(request.url())) types.push(request.resourceType());
  });
  return types;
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

function section(page: Page, heading: string) {
  return page.locator(`${SHOWN} :is(.deferred-panel, .deferred-play)`, {
    has: page.getByRole("heading", { name: heading, exact: true }),
  });
}

async function expectNotice(page: Page, heading: string): Promise<void> {
  await expect(section(page, heading)).toBeVisible();
  await expect(section(page, heading)).toContainText(/didn't load/iu);
}

async function expectReloadOnly(page: Page, sections: number): Promise<void> {
  await expect(page.locator(`${SHOWN} ${FAILURE}`)).toHaveCount(sections);
  await expect(page.locator(`${SHOWN} ${FAILURE} ${RELOAD}`)).toHaveCount(sections);
  await expect(page.locator(`${SHOWN} ${TRY_AGAIN}`)).toHaveCount(0);
  for (const notice of await page.locator(`${SHOWN} ${FAILURE}`).all()) {
    await expect(notice).toContainText("Reload the page");
  }
}

async function expectBuildIntact(editor: EditorPage, page: Page): Promise<void> {
  await expect(editor.root).toHaveAttribute("data-status", "ready");
  for (const selector of BUILD_UI) await expect(page.locator(selector).first()).toBeVisible();
}

for (const failure of FAILURES) {
  test(`when the deferred panels' chunk ${failure.name}, the editor stays ready with Build intact, the Stats drawer, Checks, the parts list, Event, Plan and Play each say they didn't load with Try again, Play keeps a working Leave button, Try again loads the panels once the chunk is back, and their code is in that chunk, not the main one`, async ({
    page,
  }) => {
    const requests = chunkRequests(page);
    const requestTypes = chunkRequestTypes(page);
    await page.context().route(DEFERRED_CHUNK, failure.block);
    const editor = await EditorPage.openStarter(page, "train-loop");

    expect(requests.length).toBeGreaterThan(0);
    expect(
      new Set(requestTypes),
      "the chunk that failed was downloaded, not imported, so the browser has no failed import to remember",
    ).toEqual(new Set(["fetch"]));
    await expectBuildIntact(editor, page);
    await expectNotice(page, "Stats");
    await expectNotice(page, "Checks");
    await expectNotice(page, "Parts list");
    await expect(page.locator(".editor-hud")).toHaveCount(0);

    await chooseShellMode(page, "plan");
    await expectNotice(page, "Event");
    await expectNotice(page, "Plan");
    await expect(page.locator(".plan-panel, .event-panel")).toHaveCount(0);

    await chooseShellMode(page, "play");
    await expectNotice(page, "Play");
    const fallback = page.locator(".deferred-play");
    await expect(fallback.locator(TRY_AGAIN)).toBeVisible();
    await expect(fallback.locator('[data-action="stop-play"]')).toBeEnabled();

    await page.context().unroute(DEFERRED_CHUNK, failure.block);
    await fallback.locator(TRY_AGAIN).click();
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

test("when Try again fails too, the Stats drawer, Checks, the parts list, Event, Plan and Play ask for a reload instead of another try, and Reload the page brings the panels back", async ({
  page,
}) => {
  const requests = chunkRequests(page);
  await page.context().route(DEFERRED_CHUNK, aborted);
  const editor = await EditorPage.openStarter(page, "train-loop");
  await chooseShellMode(page, "play");
  await expectNotice(page, "Play");

  const beforeRetry = requests.length;
  await page.locator(`.deferred-play ${TRY_AGAIN}`).click();
  await expect.poll(() => requests.length).toBeGreaterThan(beforeRetry);
  await expectReloadOnly(page, 2);
  await expect(page.locator('.deferred-play [data-action="stop-play"]')).toBeEnabled();
  await expect(editor.root).toHaveAttribute("data-status", "ready");

  await page.locator('.deferred-play [data-action="stop-play"]').click();
  await expect(editor.root).toHaveAttribute("data-shell-mode", "build");
  await expectReloadOnly(page, 3);
  await chooseShellMode(page, "plan");
  await expectNotice(page, "Event");
  await expectNotice(page, "Plan");
  await expectNotice(page, "Parts list");
  await expectReloadOnly(page, 4);

  await page.context().unroute(DEFERRED_CHUNK, aborted);
  await expect(editor.root).toHaveAttribute("data-unsaved", "0");
  const reloaded = page.waitForEvent("load");
  await page.locator(`${SHOWN} ${FAILURE} ${RELOAD}`).first().click();
  await reloaded;
  await expect(editor.root).toHaveAttribute("data-status", "ready", { timeout: 150_000 });
  await expect(page.locator(".editor-hud")).toHaveCount(1);
  await expect(page.locator(FAILURE)).toHaveCount(0);
});

test("when the deferred panels' chunk never answers, the sections say Loading… until LINK_SILENCE_LIMIT_MS, then ask for a reload, and the chunk arriving after all still shows the panels", async ({
  page,
}) => {
  const held: Route[] = [];
  let holding = true;
  await page.clock.install();
  await page.context().route(DEFERRED_CHUNK, (route) => {
    if (holding) {
      held.push(route);
      return;
    }
    return route.continue();
  });
  const editor = await EditorPage.open(page);
  await expectBuildIntact(editor, page);
  await chooseShellMode(page, "plan");
  for (const heading of ["Checks", "Event", "Plan", "Parts list", "Stats"]) {
    await expect(section(page, heading)).toContainText("Loading…");
  }
  await expect(page.locator(FAILURE)).toHaveCount(0);
  expect(held.length).toBeGreaterThan(0);

  await page.clock.fastForward(LINK_SILENCE_LIMIT_MS);
  await expectReloadOnly(page, 4);
  await expect(editor.root).toHaveAttribute("data-status", "ready");

  holding = false;
  for (const route of held.splice(0)) await route.continue();
  await expect(page.locator(".plan-panel")).toBeVisible();
  await expect(page.locator(".event-panel")).toBeVisible();
  await expect(page.locator(".layout-checks")).toBeVisible();
  await expect(page.locator(".bom")).toBeVisible();
  await expect(page.locator(".editor-hud")).toHaveCount(1);
  await expect(page.locator(FAILURE)).toHaveCount(0);
});

test("when the browser is offline for the deferred panels' chunk, the editor stays ready with the notice and Try again, and coming back online loads the panels by itself", async ({
  page,
  context,
}) => {
  await page.context().route(DEFERRED_CHUNK, disconnected);
  const editor = await EditorPage.open(page);

  await expectBuildIntact(editor, page);
  await chooseShellMode(page, "plan");
  await expectNotice(page, "Plan");
  await expect(page.locator(`${SHOWN} ${FAILURE} ${TRY_AGAIN}`).first()).toBeVisible();

  await page.context().unroute(DEFERRED_CHUNK, disconnected);
  await context.setOffline(true);
  await context.setOffline(false);

  await expect(page.locator(".plan-panel")).toBeVisible();
  await expect(page.locator(".event-panel")).toBeVisible();
  await expect(page.locator(FAILURE)).toHaveCount(0);
  await expect(editor.root).toHaveAttribute("data-status", "ready");
});
