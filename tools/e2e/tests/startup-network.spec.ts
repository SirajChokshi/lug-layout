import { expect, test, type Route } from "@playwright/test";

const BUNDLE_REQUESTS = "**/bundle/**";
const START_TIMEOUT_MS = 60_000;
const UNREACHABLE = "Can't reach the part library. Check your connection.";
const STILL_WAITING = "Still waiting for the part library…";

test("a cold start that can't reach the part library says so plainly, offers Try again with the detail behind a disclosure, and starts by itself once the browser is back online, with no reload", async ({
  page,
  context,
}) => {
  let reachable = false;
  let bundleRequests = 0;
  await page.context().route(BUNDLE_REQUESTS, (route) => {
    bundleRequests++;
    return reachable ? route.continue() : route.abort("internetdisconnected");
  });
  let loads = 0;
  page.on("load", () => loads++);
  await page.goto("/?api=webgl2&state=1&dev=1");
  const editor = page.locator(".editor");
  const hud = page.locator(".tool-hud");
  const detail = hud.locator(".tool-start-detail");

  await expect(editor).toHaveAttribute("data-status", "error", { timeout: START_TIMEOUT_MS });
  await expect(hud.locator(".tool-title")).toHaveText(UNREACHABLE);
  await expect(detail).not.toHaveAttribute("open");
  await detail.locator("summary").click();
  await expect(detail.locator("p")).toContainText("The part bundle is unreachable");
  const beforeTryAgain = bundleRequests;
  await hud.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => bundleRequests).toBeGreaterThan(beforeTryAgain);
  await expect(editor).toHaveAttribute("data-status", "error");
  await expect(hud.locator(".tool-title")).toHaveText(UNREACHABLE);

  reachable = true;
  await context.setOffline(true);
  await context.setOffline(false);

  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: START_TIMEOUT_MS });
  await expect(hud.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(loads).toBe(1);
});

test("a start that loses the catalog pack after reaching the part library offers Try again and starts without a reload", async ({
  page,
}) => {
  test.setTimeout(100_000);
  const catalogPack = "**/catalog-pack*";
  await page.route(catalogPack, (route) => route.abort("internetdisconnected"));
  await page.goto("/?api=webgl2&state=1&dev=1");
  const editor = page.locator(".editor");
  const hud = page.locator(".tool-hud");

  await expect(editor).toHaveAttribute("data-status", "error", { timeout: START_TIMEOUT_MS });
  await expect(hud.locator(".tool-title")).toHaveText(UNREACHABLE);
  await page.unroute(catalogPack);
  await hud.getByRole("button", { name: "Try again" }).click();
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: START_TIMEOUT_MS });
});

test("a start with an unreadable catalog pack keeps the detail behind a disclosure, and its Reload button starts the editor", async ({
  page,
}) => {
  test.setTimeout(100_000);
  const catalogPack = "**/catalog-pack*";
  await page.route(catalogPack, (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream", body: "corrupt" }),
  );
  await page.goto("/?api=webgl2&state=1&dev=1");
  const editor = page.locator(".editor");
  const hud = page.locator(".tool-hud");

  await expect(editor).toHaveAttribute("data-status", "error", { timeout: START_TIMEOUT_MS });
  await expect(hud.locator(".tool-title")).toHaveText(
    "The editor couldn't start. Check your connection, then reload the page.",
  );
  await expect(hud.locator(".tool-start-detail")).not.toHaveAttribute("open");
  await hud.locator(".tool-start-detail summary").click();
  await expect(hud.locator(".tool-start-detail p")).toContainText(
    "isn't a whole gzip-compressed catalog pack",
  );
  await page.unroute(catalogPack);
  await hud.getByRole("button", { name: "Reload" }).click();
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: START_TIMEOUT_MS });
});

test("a start whose part library requests hang says it is still waiting after 10 s, and starts once they answer", async ({
  page,
}) => {
  const held: Route[] = [];
  let holding = true;
  await page.context().route(BUNDLE_REQUESTS, (route) => {
    if (holding) {
      held.push(route);
      return;
    }
    return route.continue();
  });
  await page.goto("/?api=webgl2&state=1&dev=1");
  const editor = page.locator(".editor");
  const detail = page.locator(".tool-hud .tool-detail");

  await expect(editor).toHaveAttribute("data-status", "loading");
  await expect(detail).toHaveCount(0);
  await expect(detail).toHaveText(STILL_WAITING, { timeout: 20_000 });

  holding = false;
  for (const route of held.splice(0)) await route.continue();

  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: START_TIMEOUT_MS });
  await expect(page.locator(".tool-hud")).not.toContainText(STILL_WAITING);
});
