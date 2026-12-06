import { expect, test, type Page, type Route } from "@playwright/test";
import { EditorPage, chooseShellMode } from "./editor-page.ts";

const DEFERRED_CHUNK = "**/assets/deferred-panels-*.js";
const FAILURE = ".deferred-failure";

function notFound(route: Route): Promise<void> {
  return route.fulfill({ status: 404, body: "" });
}

function disconnected(route: Route): Promise<void> {
  return route.abort("internetdisconnected");
}

function countRequests(page: Page): () => number {
  let requests = 0;
  page.on("request", (request) => {
    if (/\/assets\/deferred-panels-[^/]+\.js$/u.test(request.url())) requests++;
  });
  return () => requests;
}

async function expectFailedSection(page: Page, section: string, heading: string): Promise<void> {
  const shown = page
    .locator(`.shell-section:not([hidden]) ${section}`)
    .filter({ hasText: heading });
  await expect(shown).toBeVisible();
  await expect(shown).toContainText("Didn't load");
}

test("when the deferred panels' chunk answers 404, the editor stays ready, Build, Plan and Play show their headings with a message and Try again, Play keeps a working Leave button, and Try again loads the panels once the chunk is back", async ({
  page,
}) => {
  const requests = countRequests(page);
  await page.route(DEFERRED_CHUNK, notFound);
  const editor = await EditorPage.openStarter(page, "train-loop");

  await expect(editor.root).toHaveAttribute("data-status", "ready");
  await expectFailedSection(page, ".deferred-panel", "Stats");
  await expect(page.locator(".editor-hud")).toHaveCount(0);
  const statsRetry = page
    .locator(".shell-section:not([hidden])")
    .filter({ hasText: "Stats" })
    .getByRole("button", { name: "Try again" });
  await expect(statsRetry).toBeVisible();

  await chooseShellMode(page, "plan");
  await expectFailedSection(page, ".deferred-panel", "Event");
  await expectFailedSection(page, ".deferred-panel", "Plan");
  await expect(page.locator(".plan-panel, .event-panel")).toHaveCount(0);

  await chooseShellMode(page, "play");
  const fallback = page.locator(".deferred-play");
  await expect(fallback.getByRole("alert")).toContainText("didn't load");
  const retry = fallback.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await expect(fallback.locator('[data-action="stop-play"]')).toBeEnabled();

  const beforeRetry = requests();
  await retry.click();
  await expect.poll(requests).toBeGreaterThan(beforeRetry);
  await expect(fallback.getByRole("alert")).toBeVisible();
  await expect(editor.root).toHaveAttribute("data-status", "ready");

  await page.unroute(DEFERRED_CHUNK, notFound);
  await fallback.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("section.play-panel")).toBeVisible();
  await expect(page.locator(FAILURE)).toHaveCount(0);
  await expect(page.locator(".editor-hud")).toHaveCount(1);

  await page.locator('section.play-panel [data-action="stop-play"]').click();
  await chooseShellMode(page, "plan");
  await expect(page.locator(".plan-panel")).toBeVisible();
  await expect(page.locator(".event-panel")).toBeVisible();
  await expect(editor.root).toHaveAttribute("data-status", "ready");
});

test("when the browser is offline for the deferred panels' chunk, the editor stays ready with the message and Try again, and coming back online loads the panels by itself", async ({
  page,
  context,
}) => {
  await page.route(DEFERRED_CHUNK, disconnected);
  const editor = await EditorPage.open(page);

  await expect(editor.root).toHaveAttribute("data-status", "ready");
  await chooseShellMode(page, "plan");
  await expectFailedSection(page, ".deferred-panel", "Plan");
  await expect(
    page.locator(".shell-section:not([hidden]) .deferred-failure").first().getByRole("button", {
      name: "Try again",
    }),
  ).toBeVisible();

  await page.unroute(DEFERRED_CHUNK, disconnected);
  await context.setOffline(true);
  await context.setOffline(false);

  await expect(page.locator(".plan-panel")).toBeVisible();
  await expect(page.locator(".event-panel")).toBeVisible();
  await expect(page.locator(FAILURE)).toHaveCount(0);
  await expect(editor.root).toHaveAttribute("data-status", "ready");
});
