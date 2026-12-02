import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const RELOAD_TIMEOUT_MS = 120_000;
const BASEPLATE = "ldraw:3811@2";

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
  await expect(page.locator(".welcome")).toHaveCount(0);
}

test("skip links lead the Tab order, hidden until focused, and reach the side panel's World within a handful of keys", async ({
  page,
}) => {
  await savedWorld(page);
  const links = page.getByRole("navigation", { name: "Skip links" }).getByRole("link");
  const toPanel = page.getByRole("link", { name: "Skip to the side panel" });
  const world = page.locator("details.world-menu > summary");
  const hiddenWidths = await links.evaluateAll((all) =>
    all.map((link) => Math.round(link.getBoundingClientRect().width)),
  );
  await fromTheTop(page);

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the layout" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(toPanel).toBeFocused();
  expect((await toPanel.boundingBox())?.width ?? 0).toBeGreaterThan(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("complementary", { name: "Side panel" })).toBeFocused();
  await page.keyboard.press("Tab");

  await expect(world).toBeFocused();
  expect(hiddenWidths).toEqual([1, 1, 1]);
});

test("the menubar and the toolstrip share the banner, and the plan's scale sits in the layout", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("group", { name: "Mode" })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Fit all" })).toBeVisible();
  await editor.chooseMode("plan");
  await expect(
    page.getByRole("main", { name: "Layout" }).getByRole("img", { name: /^Scale: / }),
  ).toBeVisible();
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
  await page.keyboard.press("Enter");
  await expect(page.locator("aside.library")).toBeFocused();
  await fromTheTop(page);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("canvas.scene")).toBeFocused();
  await page.keyboard.press("t");

  await expect(page.locator(".editor")).toHaveAttribute("data-mode", "track");
});
