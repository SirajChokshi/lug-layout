import { expect, test, type Locator } from "@playwright/test";
import { EditorPage, NINE_VOLT_TRACK, TRACK_ITEM } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const TAN_BASEPLATE = "ldraw:3811@19";
const CROSSROADS = "ldraw:44343p03@72";
const PALETTE_SET = "omr:7936-1";
const PALETTE_SET_NUMBER = "7936";
const MORE_SETS_ONLY = "rattle";
const RELOAD_TIMEOUT_MS = 150_000;

test("a swatch dragged out of palette search lands where it is dropped, and the tool picked before comes back", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(300);
  const target = { x: 0, z: 0 };
  await editor.escape();
  const drop = await editor.screenOf(target);
  await editor.choose(CROSSROADS);
  const search = page.locator(".palette-search");
  const crossroads = page.locator(`.palette [data-item="${CROSSROADS}"]`);

  await search.fill("3811 green");
  const swatch = page.locator(`.palette-results [data-item="${GREEN_BASEPLATE}"]`);
  await editor.dragOnto(swatch, drop);
  expect(await editor.poses()).toEqual([{ item: GREEN_BASEPLATE, ...target, yPlates: 0, rot: 0 }]);

  await swatch.dragTo(page.locator(".palette-head h2"));
  expect(await editor.poses(), "a drag dropped off the layout places nothing").toHaveLength(1);

  await search.fill("");
  await expect(crossroads).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(`.palette [data-item="${GREEN_BASEPLATE}"]`)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("picking the track tool or a track piece again puts it down, and picking a part again keeps it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.chooseTrackSystem(NINE_VOLT_TRACK);
  const search = page.locator(".palette-search");
  const pickTwice = async (
    target: Locator,
    modes: readonly [string, string],
    pressedAfter: "true" | "false",
  ): Promise<void> => {
    await target.click();
    await expect(editor.root).toHaveAttribute("data-mode", modes[0]);
    await target.click();
    await expect(editor.root).toHaveAttribute("data-mode", modes[1]);
    await expect(target).toHaveAttribute("aria-pressed", pressedAfter);
  };

  const tool = page.locator(`.palette [data-section="track"] [data-item="${TRACK_ITEM}"]`);
  await pickTwice(tool, ["track", "select"], "false");
  await pickTwice(
    page.locator(".palette .palette-pieces [data-item]").first(),
    ["track", "select"],
    "false",
  );
  await pickTwice(
    page.locator(`.palette [data-section="baseplates"] [data-item="${GREEN_BASEPLATE}"]`),
    ["place", "place"],
    "true",
  );
  await editor.escape();
  await pickTwice(page.locator('[data-action="draw-track"]'), ["track", "select"], "false");

  await search.fill("9v straights");
  await pickTwice(
    page.locator(`.palette-results [data-group="${TRACK_ITEM}"] .palette-result-main`),
    ["track", "select"],
    "false",
  );
  await search.fill("3811 green");
  await pickTwice(
    page.locator('.palette-results [data-group="ldraw:3811"] .palette-result-main'),
    ["place", "place"],
    "true",
  );
});

test("a baseplate row's name says the colour it places, on Any and with a colour chosen", async ({
  page,
}) => {
  await EditorPage.open(page);
  const palette = page.locator(".palette");
  const shelf = palette.locator('[data-section="baseplates"]');
  const row = shelf.locator('.palette-row[data-group="ldraw:3811"] .palette-row-label');
  await palette.locator('[role="tab"][data-filter="baseplates"]').click();

  await expect(row).toHaveAttribute("data-item", GREEN_BASEPLATE);
  await expect(row).toHaveAccessibleName("32×32 3811 Baseplate 32 x 32, Green, 12 colours");

  await shelf.locator('.palette-color[data-color="19"]').click();
  await expect(row).toHaveAttribute("data-item", TAN_BASEPLATE);
  await expect(row).toHaveAccessibleName("32×32 3811 Baseplate 32 x 32, Tan");
});

test("mirroring a held switch shows only the mirrored switch as picked", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.chooseTrackSystem(NINE_VOLT_TRACK);
  const pieces = page.locator(".palette .palette-pieces [data-item]");
  const pressed = page.locator('.palette .palette-pieces [aria-pressed="true"]');
  const switchPiece = pieces.filter({ hasText: "Switch" }).first();
  const chosen = await switchPiece.getAttribute("data-item");

  await switchPiece.click();
  await expect(pressed).toHaveCount(1);
  await page.keyboard.press("x");
  await expect(pressed).toHaveCount(1);
  await expect(pressed).toContainText("Switch");
  await expect(pressed).not.toHaveAttribute("data-item", chosen ?? "");
});

test("a search the open tab lists nothing for says so at the top of the list and offers each tab whose chip counts a match, sets matched only under More sets are the Sets tab's own and the other tabs are offered as Also on except on All, which already lists them, and no tab is offered when each tab keeps its own search", async ({
  page,
}) => {
  await EditorPage.open(page);
  const palette = page.locator(".palette");
  const search = palette.locator(".palette-search");
  const tab = (filter: string): Locator => palette.locator(`[role="tab"][data-filter="${filter}"]`);
  const nothing = palette.locator("[data-nothing-on-tab]");
  const offered = nothing.locator("[data-show-tab]");
  const alsoOn = palette.locator("[data-also-on]");
  const results = palette.locator(".palette-results [data-group]");
  const offersAndChips = async () => {
    const buttons = await palette.evaluate((root) =>
      [...root.querySelectorAll('[role="tab"], [data-show-tab]')].map((button) => ({
        offer: button.getAttribute("data-show-tab"),
        chip: button.getAttribute("data-filter"),
        open: button.getAttribute("aria-selected") === "true",
        count: button.querySelector(".palette-tab-count")?.textContent ?? "",
      })),
    );
    return {
      offers: buttons
        .filter((button) => button.offer !== null)
        .map((button) => [button.offer, button.count])
        .toSorted(),
      chips: buttons
        .filter((button) => button.chip !== null && !button.open && button.count !== "0")
        .map((button) => [button.chip, button.count])
        .toSorted(),
    };
  };

  await tab("sets").click();
  await search.fill("road");
  const moreSets = palette.locator(".palette-more-sets");
  await expect(moreSets).toHaveAttribute("data-omr-status", "ready");
  await expect(moreSets.locator("[data-omr-set]").first()).toBeVisible();
  await expect(results).toHaveCount(0);
  const moreSetsMatched = (await moreSets.getAttribute("data-omr-total")) ?? "";
  expect(Number(moreSetsMatched)).toBeGreaterThan(0);
  await expect(tab("sets").locator(".palette-tab-count")).toHaveText(moreSetsMatched);
  await expect(nothing).toHaveCount(0);
  await expect(alsoOn).toBeInViewport();
  await expect(alsoOn.locator('[data-show-tab="road"]')).toBeVisible();
  const alsoOnTabs = await offersAndChips();
  expect(alsoOnTabs.offers).toEqual(alsoOnTabs.chips);
  const roadMatches = await tab("road").locator(".palette-tab-count").textContent();
  await alsoOn.locator('[data-show-tab="road"]').click();
  await expect(tab("road")).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveValue("road");
  await expect(alsoOn).toHaveCount(0);
  await expect(results).toHaveCount(Number(roadMatches));

  await tab("track").click();
  await expect(nothing).toHaveAttribute("data-nothing-on-tab", "track");
  await expect(nothing).toBeInViewport();
  await expect(alsoOn).toHaveCount(0);
  await expect(nothing.locator('[data-show-tab="sets"]')).toBeVisible();
  await expect(nothing.locator('[data-show-tab="road"]')).toBeVisible();
  const { offers, chips } = await offersAndChips();
  expect(offers).toEqual(chips);

  await tab("all").click();
  await search.fill(MORE_SETS_ONLY);
  await expect(moreSets.locator("[data-omr-set]").first()).toBeVisible();
  await expect(results).toHaveCount(0);
  await expect(tab("sets").locator(".palette-tab-count")).not.toHaveText("0");
  await expect(alsoOn).toHaveCount(0);

  await tab("road").click();
  await search.fill(PALETTE_SET_NUMBER);
  await expect(nothing).toHaveAttribute("data-nothing-on-tab", "road");
  await nothing.locator('[data-show-tab="sets"]').click();
  await expect(tab("sets")).toHaveAttribute("aria-selected", "true");
  await expect(palette.locator(`.palette-results [data-group="${PALETTE_SET}"]`)).toHaveCount(1);

  await palette.locator('[data-action="search-per-tab"]').click();
  await tab("road").click();
  await search.fill(PALETTE_SET_NUMBER);
  await expect(nothing).toHaveAttribute("data-nothing-on-tab", "road");
  await expect(tab("sets").locator(".palette-tab-count")).not.toHaveText("0");
  await expect(offered).toHaveCount(0);

  await tab("sets").click();
  await search.fill("road");
  await expect(moreSets.locator("[data-omr-set]").first()).toBeVisible();
  await expect(tab("all").locator(".palette-tab-count")).not.toHaveText("0");
  await expect(alsoOn).toHaveCount(0);
});

test("searching per tab, each library tab keeps its own search, and the searches come back after a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const palette = page.locator(".palette");
  const search = palette.locator(".palette-search");
  const perTab = palette.locator('[data-action="search-per-tab"]');
  const tab = (filter: string): Locator => palette.locator(`[role="tab"][data-filter="${filter}"]`);
  const baseplateSearch = '"32 x 32" -tan';

  await perTab.click();
  await tab("baseplates").click();
  await search.fill(baseplateSearch);
  await tab("track").click();
  await expect(search).toHaveValue("");
  await search.fill("switch");
  await tab("baseplates").click();
  await expect(search).toHaveValue(baseplateSearch);
  const results = palette.locator(".palette-results");
  await expect(results.locator(`[data-item="${GREEN_BASEPLATE}"]`)).toHaveCount(1);
  await expect(results.locator(`[data-item="${TAN_BASEPLATE}"]`)).toHaveCount(0);

  await page.reload();
  await expect(editor.root).toHaveAttribute("data-status", "ready", {
    timeout: RELOAD_TIMEOUT_MS,
  });
  await expect(perTab).toHaveAttribute("aria-pressed", "true");
  await expect(tab("baseplates")).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveValue(baseplateSearch);
  await expect(tab("track")).toHaveAttribute("data-filtered", "true");
  await expect(tab("road")).toHaveAttribute("data-filtered", "false");
});
