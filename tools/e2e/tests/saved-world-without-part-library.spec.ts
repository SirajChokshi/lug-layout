import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";
import { STARTER_VIEWPORT } from "./starter-walk.ts";

const PART_LIBRARY = /^\/(?:bundle|library-bake|library-connectors|shadow-library)\//u;
const PALETTE_PICTURE = /^\/bundle\/[^/]+\/thumb\//u;
const HTTP_NOT_FOUND = 404;

test.use({ viewport: STARTER_VIEWPORT });

test("a saved world reopens from this device, with its trains, after the browser's cache is emptied and while the part library and GitHub serve nothing, and asks them again for no file they gave it before", async ({
  page,
}) => {
  const appOrigin = (url: URL): boolean => url.origin === new URL(page.url()).origin;
  const servedElsewhere = (url: URL): boolean => !appOrigin(url) || PART_LIBRARY.test(url.pathname);
  const given = new Set<string>();
  page.context().on("response", (response) => {
    const url = new URL(response.url());
    if (response.ok() && servedElsewhere(url) && !PALETTE_PICTURE.test(url.pathname)) {
      given.add(url.href);
    }
  });
  const editor = await EditorPage.openStarter(page, "train-loop");
  await editor.saved();
  const placed = await editor.poses();
  const name = await page.locator(".world-title-name").innerText();
  const trains = await page.locator("section.play-panel").getAttribute("data-trains");
  expect(given.size).toBeGreaterThan(0);

  await expect
    .poll(() =>
      page.evaluate(
        async (urls) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("brr-assets");
            request.addEventListener("success", () => resolve(request.result));
            request.addEventListener("error", () => reject(request.error));
          });
          try {
            const keys = await new Promise<Set<IDBValidKey>>((resolve, reject) => {
              const request = db.transaction("bytes").objectStore("bytes").getAllKeys();
              request.addEventListener("success", () => resolve(new Set(request.result)));
              request.addEventListener("error", () => reject(request.error));
            });
            return urls.filter((href) => {
              const url = new URL(href);
              if (url.origin !== location.origin) {
                const path = url.pathname.slice(1).split("/").map(decodeURIComponent).join("/");
                return !keys.has(`ldraw-file/${path}`);
              }
              const library =
                /^\/(?:bundle|library-bake|library-connectors|shadow-library)\//u.exec(
                  url.pathname,
                );
              return library !== null && !keys.has(url.pathname.slice(library[0].length));
            });
          } finally {
            db.close();
          }
        },
        [...given],
      ),
    )
    .toEqual([]);

  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Network.clearBrowserCache");
  const askedAgain: string[] = [];
  await page.context().route(servedElsewhere, (route) => {
    const url = route.request().url();
    if (given.has(url)) askedAgain.push(url);
    return route.fulfill({ status: HTTP_NOT_FOUND });
  });
  await editor.reload();

  await expect(page.locator(".world-title-name")).toHaveText(name);
  await editor.waitForFarTierAndMeshesSettled();
  expect(await editor.poses()).toEqual(placed);
  await expect(page.locator("section.play-panel")).toHaveAttribute("data-trains", trains ?? "");
  await expect(page.locator(".editor .error")).toHaveCount(0);
  await expect(
    page.locator(".editor-hud dl > div").filter({ hasText: "Parts not drawn" }).locator("dd"),
  ).not.toContainText("failed to load");
  expect(askedAgain).toEqual([]);
});
