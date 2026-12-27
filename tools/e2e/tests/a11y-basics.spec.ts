import { expect, test, type Locator } from "@playwright/test";
import { EditorPage, TRACK_ITEM, nearestLattice } from "./editor-page.ts";

const LOCOMOTIVE = "omr:10133-1";
const BASEPLATE = "ldraw:3811@2";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const FOCUS_RING = "solid 2px";
const READY_TIMEOUT_MS = 120_000;
const SHOWCASE_VIEWPORTS = [
  { width: 1440, height: 900, hasTouch: false },
  { width: 390, height: 844, hasTouch: true },
] as const;

function controlsOutsideLandmarks(): string[] {
  const landmark = [
    "header",
    "main",
    "nav",
    "aside",
    "footer",
    "section[aria-label]",
    "[role='banner']",
    "[role='main']",
    "[role='navigation']",
    "[role='complementary']",
    "[role='contentinfo']",
    "[role='region'][aria-label]",
  ].join(", ");
  return [
    ...document.querySelectorAll<HTMLElement>(
      "button, a[href], input, select, textarea, summary, [role='button']",
    ),
  ]
    .filter((control) => control.getClientRects().length > 0 && control.closest(landmark) === null)
    .map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "");
}

async function ringOf(control: Locator): Promise<string> {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return `${style.outlineStyle} ${style.outlineWidth}`;
  });
}

const tabStopsIn = (radios: Locator) =>
  radios.evaluateAll(
    (nodes) => nodes.filter((node) => node instanceof HTMLElement && node.tabIndex === 0).length,
  );

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

test("the welcome card keeps Tab and Shift+Tab inside it while it's open", async ({ page }) => {
  await page.goto("/?api=webgl2&state=1");
  const welcome = page.locator(".welcome");
  await expect(welcome.locator("[data-starter]").first()).toBeVisible({
    timeout: READY_TIMEOUT_MS,
  });
  const stops = await welcome.locator("button").count();
  const inside: boolean[] = [];
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let press = 0; press < stops + 2; press++) {
      await page.keyboard.press(key);
      inside.push(
        await page.evaluate(
          () => document.querySelector(".welcome")?.contains(document.activeElement) ?? false,
        ),
      );
    }
  }

  expect(inside).toEqual(inside.map(() => true));
});

test("the shortcut sheet adds no second banner, and Esc gives focus back to the control that opened it", async ({
  page,
}) => {
  await EditorPage.open(page);
  const fitAll = page.getByRole("button", { name: "Fit all" });
  await fitAll.focus();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole("banner")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await expect(sheet).toHaveCount(0);
  await expect(fitAll).toBeFocused();
});

test("the library search controls a list that's on the page, while browsing and while searching", async ({
  page,
}) => {
  await EditorPage.open(page);
  const search = page.getByRole("searchbox", { name: "Search parts and sets" });
  const controlled = async () =>
    page.locator(`[id="${(await search.getAttribute("aria-controls")) ?? ""}"]`).count();

  expect(await controlled()).toBe(1);
  await search.fill("3001");
  expect(await controlled()).toBe(1);
});

test("both searches say what they found, and which match Enter picks", async ({ page }) => {
  await EditorPage.open(page);
  const spoken = page.locator("[data-search-speech]");
  const search = page.getByRole("searchbox", { name: "Search parts and sets" });
  await search.fill("turnout");
  await expect(spoken).toHaveText(/^\d+ matches\. Enter picks 75541 /u);
  await page.keyboard.press("ArrowDown");
  await expect(spoken).toHaveText(/Enter picks 75542 /u);
  await search.fill("qqqqqqqq");
  await expect(spoken).toHaveText("no matches");
  await search.fill("");

  await page.keyboard.press("Control+k");
  const find = page.getByRole("combobox", { name: "Find a part or command" });
  await find.fill("undo");
  await expect(find).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("listbox", { name: "Matches" })).toBeVisible();
  await find.fill("qqqqqqqq");
  await expect(find).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("status").filter({ hasText: "Nothing matches" })).toBeVisible();
});

test("the Zoom menu button, Play's Throttle and its camera buttons show the keyboard focus ring", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  await editor.placeAt(LOCOMOTIVE, { x: 0, z: 0 });
  await editor.escape();
  await editor.startPlay();
  const zoom = page.getByRole("button", { name: "Zoom", exact: true });
  const throttle = page.locator(".play-throttle input");
  const cameraButton = page.locator('.play-camera [data-camera="free"]');

  await page.locator('[data-action="toggle-showcase"]').focus();
  await page.keyboard.press("Tab");
  await expect(zoom).toBeFocused();
  const zoomRing = await ringOf(zoom);
  await page.locator('.play-throttle [data-action="throttle-up"]').focus();
  await page.keyboard.press("Shift+Tab");
  await expect(throttle).toBeFocused();
  const throttleRing = await ringOf(throttle);
  await page.locator('[data-action="stop-play"]').focus();
  await page.keyboard.press("Tab");
  await expect(cameraButton).toBeFocused();
  const cameraRing = await ringOf(cameraButton);

  expect({ zoomRing, throttleRing, cameraRing }).toEqual({
    zoomRing: FOCUS_RING,
    throttleRing: FOCUS_RING,
    cameraRing: FOCUS_RING,
  });
});

test("each hotbar slot is named by the caption and key it shows", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 320, z: 320 });
  await editor.choose(TRACK_ITEM);
  await editor.escape();
  const slots = page.locator(".hotbar .hotbar-slot");
  await expect(slots.first()).toBeVisible();

  for (const slot of await slots.all()) {
    const caption = (await slot.locator(".hotbar-caption").innerText()).replace(/\s+/gu, " ");
    const key = (await slot.locator(".hotbar-key").innerText()).trim();
    await expect(slot).toHaveAccessibleName(
      new RegExp(`^${escaped(caption)}\\s+slot ${escaped(key)}$`, "u"),
    );
  }
});

test("each colour and track system group is one tab stop whose arrow keys choose and keep focus", async ({
  page,
}) => {
  await EditorPage.open(page);
  const systems = page.getByRole("radiogroup", { name: "Draw with" }).getByRole("radio");
  const colours = page.getByRole("radiogroup", { name: "baseplates colour" }).getByRole("radio");
  const colourMenu = page.getByRole("button", { name: /^baseplates colour:/u });
  await page.locator('[data-action="draw-track"]').click();
  await expect(systems.first()).toBeVisible();
  for (const radios of [systems, colours]) {
    if (radios === colours) {
      await colourMenu.click();
      await expect(colours.first()).toBeVisible();
    }
    expect(await tabStopsIn(radios)).toBe(1);
    await radios.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(radios.nth(1)).toBeFocused();
    await expect(radios.nth(1)).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(radios.last()).toBeFocused();
    await expect(radios.last()).toBeChecked();
    expect(await tabStopsIn(radios)).toBe(1);
  }
});

test("stepping through identical parts says where each one is, without the key hints", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(BASEPLATE, { x: 640, z: 0 });
  await editor.escape();
  await editor.escape();
  const status = page.locator(".tool-hud").getByRole("status");
  await editor.press("]");
  await expect(status).toHaveText(/ at -?\d+, -?\d+ studs$/u);
  const first = (await status.textContent()) ?? "";
  await editor.press("]");

  await expect(status).not.toHaveText(first);
  await expect(status).toHaveText(/ at -?\d+, -?\d+ studs$/u);
  await expect(page.locator(".tool-hints")).toContainText("Shift-click");
});

test.describe("high contrast", () => {
  test.use({ contextOptions: { forcedColors: "active" } });

  test("a pressed mode, a chosen tab and a colour swatch still show which is which", async ({
    page,
  }) => {
    await EditorPage.open(page);
    const build = page.locator('.mode-switch [data-action="build-mode"]');
    const plan = page.locator('.mode-switch [data-action="plan-mode"]');
    await page.getByRole("button", { name: /^baseplates colour:/u }).click();
    const red = page.locator('[data-section="baseplates"] .palette-color').first();
    await expect(red).toBeVisible();

    expect({
      build: await ringOf(build),
      plan: (await ringOf(plan)).startsWith("none"),
      tab: await ringOf(page.locator('.palette-tab[aria-selected="true"]')),
      red: await red.evaluate((node) => {
        if (!(node instanceof HTMLElement)) return false;
        return getComputedStyle(node).backgroundColor === node.style.backgroundColor;
      }),
    }).toEqual({ build: "solid 2px", plan: true, tab: "solid 2px", red: true });
  });
});

for (const { width, height, hasTouch } of SHOWCASE_VIEWPORTS) {
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch });

    test("with the showcase on, its bar is a toolbar in the Showcase region and no shown control sits outside a landmark, and the region goes when the showcase is left", async ({
      page,
    }) => {
      const editor = await EditorPage.open(page);
      const showcase = page.getByRole("region", { name: "Showcase", exact: true });
      await expect(showcase).toHaveCount(0);
      await page.keyboard.press("h");
      await expect(editor.root).toHaveAttribute("data-showcase", "on");
      await expect(showcase.getByRole("toolbar", { name: "Showcase view" })).toBeVisible();
      expect(await page.evaluate(controlsOutsideLandmarks)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(editor.root).toHaveAttribute("data-showcase", "off");
      await expect(showcase).toHaveCount(0);
    });
  });
}
