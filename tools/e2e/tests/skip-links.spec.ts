import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const RELOAD_TIMEOUT_MS = 120_000;
const BASEPLATE = "ldraw:3811@2";
const COMPACT = { width: 1024, height: 768 } as const;
const PHONE = { width: 393, height: 852 } as const;
const DRAWERS = ["Library", "Side panel"] as const;

async function savedWorld(page: Page): Promise<void> {
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 320, z: 320 });
  await editor.escape();
  await editor.saved();
}

async function fromTheTop(page: Page): Promise<void> {
  await page.reload();
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: RELOAD_TIMEOUT_MS,
  });
  await expect(page.locator(".editor")).toHaveAttribute("data-opening", "", {
    timeout: RELOAD_TIMEOUT_MS,
  });
  await expect(page.locator(".welcome")).toHaveCount(0);
}

test("skip links lead the Tab order, hidden until focused, and reach the side panel's first section within a handful of keys", async ({
  page,
}) => {
  await savedWorld(page);
  const links = page.getByRole("navigation", { name: "Skip links" }).getByRole("link");
  const toPanel = page.getByRole("link", { name: "Skip to the side panel" });
  const firstSection = page.locator("details.layers-panel > summary");
  const hiddenWidths = await links.evaluateAll((all) =>
    all.map((link) => Math.round(link.getBoundingClientRect().width)),
  );
  await fromTheTop(page);

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the layout" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Browse placed objects" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(toPanel).toBeFocused();
  expect((await toPanel.boundingBox())?.width ?? 0).toBeGreaterThan(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("complementary", { name: "Side panel" })).toBeFocused();
  await page.keyboard.press("Tab");

  await expect(firstSection).toBeFocused();
  expect(hiddenWidths).toEqual([1, 1, 1, 1]);
});

test("the menubar and the toolstrip share the banner, the tool HUD's hotbar sits in the Tool region, and the plan's scale sits in the layout", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("group", { name: "Mode" })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Fit all" })).toBeVisible();
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await expect(
    page.getByRole("region", { name: "Tool", exact: true }).getByRole("list", { name: "Hotbar" }),
  ).toBeVisible();
  await editor.chooseMode("plan");
  await expect(
    page.getByRole("main", { name: "Layout" }).getByRole("img", { name: /^Scale: / }),
  ).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test("the library and side panel drawer toggles sit in the banner by name, and each opens the landmark it names", async ({
    page,
  }) => {
    await EditorPage.open(page);
    const banner = page.getByRole("banner");
    for (const name of DRAWERS) {
      const toggle = banner.getByRole("button", { name, exact: true });
      const landmark = page.getByRole("complementary", { name, exact: true });
      await expect(landmark).toBeHidden();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(landmark).toBeVisible();
      await toggle.click();
      await expect(landmark).toBeHidden();
    }
  });
});

test("the layout, the library and the side panel are landmarks a skip link focuses, and the editor's keys still work from the layout", async ({
  page,
}) => {
  await savedWorld(page);
  await expect(page.getByRole("main", { name: "Layout" })).toHaveCount(1);
  await expect(page.getByRole("complementary", { name: "Library" })).toHaveCount(1);
  await expect(page.getByRole("complementary", { name: "Side panel" })).toHaveCount(1);
  await fromTheTop(page);

  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("aside.library")).toBeFocused();
  await fromTheTop(page);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("canvas.scene")).toBeFocused();
  await page.keyboard.press("t");

  await expect(page.locator(".editor")).toHaveAttribute("data-mode", "track");
});

async function skipToTheSidePanel(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Skip to the side panel" }).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect(panel).toBeFocused();
  const box = await panel.boundingBox();
  const viewport = page.viewportSize();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
}

async function foldEverySection(page: Page): Promise<void> {
  const open = page.locator(
    ".side-panel-body > .shell-section:not([hidden]) > details[open] > summary",
  );
  while ((await open.count()) > 0) await open.first().click();
  const column = await page.locator(".side-panel").boundingBox();
  const midHeight = (page.viewportSize()?.height ?? 0) / 2;
  expect((column?.y ?? midHeight) + (column?.height ?? 0)).toBeLessThan(midHeight);
}

test("with every section folded, the skip lands on the folded column and Tab reaches its first heading", async ({
  page,
}) => {
  await EditorPage.open(page);
  await foldEverySection(page);

  await skipToTheSidePanel(page);
  await page.keyboard.press("Tab");

  await expect(page.locator("details.layers-panel > summary")).toBeFocused();
  await expect(page.locator("details.layers-panel > summary")).toBeVisible();
});

test.describe("in the compact layout", () => {
  test.use({ viewport: COMPACT });

  test("with the column collapsed to its dock, the skip lands on the dock, Tab reaches the dock button, and Enter on it opens the column", async ({
    page,
  }) => {
    await EditorPage.open(page);
    const dock = page.locator('[data-action="toggle-side-panel"]');
    if ((await dock.getAttribute("aria-expanded")) === "true") await dock.click();
    await expect(page.locator(".side-panel")).toHaveAttribute("data-open", "false");

    await skipToTheSidePanel(page);
    await page.keyboard.press("Tab");
    await expect(dock).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page.locator(".side-panel")).toHaveAttribute("data-open", "true");
    await expect(page.locator("details.layers-panel > summary")).toBeVisible();
  });
});
