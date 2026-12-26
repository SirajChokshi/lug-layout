import { PANEL_LAYOUT_STORAGE_KEY, PANEL_LAYOUT_VERSION } from "@brr/client/startup-shell";
import { expect, test, type Page } from "@playwright/test";

const APP_SCRIPT = "**/assets/index-*.js";
const BUNDLE_REQUESTS = "**/bundle/**";
const COULD_NOT_LOAD = "The editor couldn't load.";
const PAST_THE_PAGES_POLICY_AS_AN_EXTENSIONS_SCRIPT_IS = { bypassCSP: true };

type Box = readonly [number, number, number, number];
type Region = "menubar" | "brand" | "toolstrip" | "library" | "side" | "toolStatus" | "statusBar";

const SHELL: Readonly<Record<Region, string>> = {
  menubar: ".startup-menubar",
  brand: ".startup-brand",
  toolstrip: ".startup-toolstrip",
  library: ".startup-library",
  side: ".startup-side",
  toolStatus: ".startup-status",
  statusBar: ".startup-footer",
};

const EDITOR: Readonly<Record<Region, string>> = {
  menubar: ".menubar",
  brand: ".brand",
  toolstrip: ".toolstrip",
  library: '.library[data-open="true"]:not([hidden])',
  side: '.side-panel[data-open="true"]:not([hidden])',
  toolStatus: ".tool-hud",
  statusBar: ".editor-footer",
};

interface Layout {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly folded: { readonly library?: false; readonly side?: false };
}

const LAYOUTS: ReadonlyArray<Layout> = [
  { name: "wide", width: 1440, height: 900, folded: {} },
  { name: "wide with the library folded", width: 1440, height: 900, folded: { library: false } },
  { name: "compact", width: 1280, height: 800, folded: {} },
  {
    name: "compact with the library and side panel folded",
    width: 1280,
    height: 800,
    folded: { library: false, side: false },
  },
  { name: "narrow", width: 393, height: 852, folded: {} },
];

function regionBoxes(page: Page, selectors: Readonly<Record<Region, string>>) {
  return page.evaluate(
    (regions) =>
      Object.fromEntries(
        Object.entries(regions).map(([region, selector]): [string, Box | null] => {
          const rect = document.querySelector(selector)?.getBoundingClientRect();
          return [
            region,
            rect !== undefined && rect.width > 0 && rect.height > 0
              ? [rect.x, rect.y, rect.width, rect.height]
              : null,
          ];
        }),
      ),
    selectors,
  );
}

function reportAsFirefoxNamesAnInsertedScript(): void {
  dispatchEvent(
    new ErrorEvent("error", {
      filename: `${document.URL} line 6 > injectedScript`,
      error: new Error("a page script outside the app threw"),
    }),
  );
}

test("when the app's script can't load, the startup shell stops saying it's loading and offers a reload", async ({
  page,
}) => {
  await page.context().route(APP_SCRIPT, (route) => route.abort());
  await page.goto("/", { waitUntil: "commit" });
  const shell = page.locator(".startup-shell");

  await expect(shell.getByRole("alert")).toContainText(COULD_NOT_LOAD);
  await expect(shell.getByRole("link", { name: "Reload the page" })).toBeVisible();
  await expect(shell.getByRole("status")).toBeHidden();
  await expect(shell).not.toHaveAttribute("aria-busy");
});

test("when the app throws before it renders, as a link with ?tier=bogus does, the startup shell says why it couldn't load", async ({
  page,
}) => {
  await page.goto("/?tier=bogus", { waitUntil: "commit" });
  const alert = page.locator(".startup-shell").getByRole("alert");

  await expect(alert).toContainText(COULD_NOT_LOAD);
  await expect(alert).toContainText("tier=bogus is not one of auto, near, mid, far");
});

test("an error from a script that isn't the app's, thrown before the app renders, leaves the startup shell saying Loading until the editor mounts", async ({
  browser,
}) => {
  const page = await browser.newPage(PAST_THE_PAGES_POLICY_AS_AN_EXTENSIONS_SCRIPT_IS);
  const appScript = Promise.withResolvers<void>();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.context().route(APP_SCRIPT, async (route) => {
    await appScript.promise;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await page.waitForFunction(() => document.readyState === "interactive");
  const shell = page.locator(".startup-shell");

  await page.evaluate(() => {
    const outsider = document.createElement("script");
    outsider.textContent = 'throw new Error("a page script outside the app threw");';
    document.head.append(outsider);
  });
  await expect.poll(() => pageErrors).toContain("a page script outside the app threw");
  await expect(shell.getByRole("alert")).toBeHidden();
  await expect(shell.getByRole("status")).toHaveText("Loading…");

  await page.evaluate(reportAsFirefoxNamesAnInsertedScript);
  await expect(shell.getByRole("alert")).toBeHidden();
  await expect(shell.getByRole("status")).toHaveText("Loading…");

  appScript.resolve();
  await expect(page.locator(".editor")).toBeAttached();
  await expect(shell).toHaveCount(0);
});

for (const layout of LAYOUTS) {
  test(`the startup shell puts the chrome, columns, tool status and status bar where the editor's loading screen does: ${layout.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: layout.width, height: layout.height });
    await page.addInitScript(([key, layoutJson]) => localStorage.setItem(key, layoutJson), [
      PANEL_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: PANEL_LAYOUT_VERSION,
        library: layout.folded.library ?? true,
        stats: false,
        ...layout.folded,
      }),
    ] as const);

    await page.context().route(APP_SCRIPT, () => undefined);
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator(".startup-shell")).toBeVisible();
    await expect(page.locator(".startup-shell")).toHaveCSS("display", "grid");
    const shell = await regionBoxes(page, SHELL);

    await page.context().unroute(APP_SCRIPT);
    await page.context().route(BUNDLE_REQUESTS, () => undefined);
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator(".editor")).toHaveAttribute("data-status", "loading");

    await expect.poll(() => regionBoxes(page, EDITOR)).toEqual(shell);
  });
}
