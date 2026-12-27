import { expect, test, type Locator, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, NINE_VOLT_TRACK, TRACK_ITEM } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const TAN_BASEPLATE = "ldraw:3811@19";
const TAN = 19;
const CROSSROADS = "ldraw:44343p03@72";
const PALETTE_SET = "omr:7936-1";
const PALETTE_SET_NUMBER = "7936";
const MORE_SETS_ONLY = "rattle";
const DRAGGABLE_ENTRIES = [
  "catalog-item",
  "palette-recent",
  "palette-result-main",
  "palette-row-label",
  "palette-swatch",
];
const INSIDE_THE_EDGE_PX = 0.5;

interface DraggablePresses {
  readonly entries: ReadonlyArray<string>;
  readonly onTheButtonItself: ReadonlyArray<string>;
}

async function draggablePresses(page: Page): Promise<DraggablePresses> {
  return page.evaluate((inside) => {
    const entries = new Set<string>();
    const onTheButtonItself = new Set<string>();
    for (const entry of document.querySelectorAll<HTMLElement>('[draggable="true"]')) {
      entry.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const box = entry.getBoundingClientRect();
      const border = getComputedStyle(entry);
      const left = box.left + Number.parseFloat(border.borderLeftWidth);
      const top = box.top + Number.parseFloat(border.borderTopWidth);
      const right = box.right - Number.parseFloat(border.borderRightWidth);
      const bottom = box.bottom - Number.parseFloat(border.borderBottomWidth);
      const midX = (left + right) / 2;
      const midY = (top + bottom) / 2;
      if (!entry.contains(document.elementFromPoint(midX, midY))) continue;
      entries.add(entry.className);
      const presses: ReadonlyArray<readonly [string, number, number]> = [
        ["middle", midX, midY],
        ["left edge", left + inside, midY],
        ["right edge", right - inside, midY],
        ["top edge", midX, top + inside],
        ["bottom edge", midX, bottom - inside],
      ];
      for (const [where, x, y] of presses) {
        if (document.elementFromPoint(x, y) !== entry) continue;
        const onItsOwnText = [...entry.childNodes].some((node) => {
          if (node.nodeType !== Node.TEXT_NODE) return false;
          const text = document.createRange();
          text.selectNodeContents(node);
          return [...text.getClientRects()].some(
            (line) => x >= line.left && x <= line.right && y >= line.top && y <= line.bottom,
          );
        });
        if (!onItsOwnText) onTheButtonItself.add(`${entry.className}: ${where}`);
      }
    }
    return { entries: [...entries], onTheButtonItself: [...onTheButtonItself] };
  }, INSIDE_THE_EDGE_PX);
}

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
  const swatch = page.locator(
    `.palette-results [data-group="${GREEN_BASEPLATE.split("@")[0]}"] .palette-result-main`,
  );
  await editor.dragOnto(swatch, drop);
  expect(await editor.poses()).toEqual([{ item: GREEN_BASEPLATE, ...target, yPlates: 0, rot: 0 }]);

  await swatch.dragTo(page.locator(".palette-head h2"));
  expect(await editor.poses(), "a drag dropped off the layout places nothing").toHaveLength(1);

  await search.fill("");
  await expect(crossroads).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator(`.palette [data-group="${GREEN_BASEPLATE.split("@")[0]}"] [aria-pressed="true"]`),
  ).toHaveCount(0);
});

test("clearing the library search hands keyboard focus back to the layout, so the next P switches the view instead of typing into the search, and keeps it in the search while the narrow library drawer is open", async ({
  page,
}) => {
  await EditorPage.open(page);
  const search = page.locator(".palette-search");
  const plan = page.locator('[data-action="view-plan"]');
  const planShown = async (): Promise<boolean> =>
    (await plan.getAttribute("aria-pressed")) === "true";
  const cleared = async (clear: () => Promise<void>) => {
    await search.click();
    await page.keyboard.type("brick");
    await expect(search).toHaveValue("brick");
    const before = await planShown();
    await clear();
    await expect(search).toHaveValue("");
    await expect(page.locator("#layout")).toBeFocused();
    await page.keyboard.press("p");
    await expect.poll(planShown).toBe(!before);
    return {
      value: await search.inputValue(),
      focused: await search.evaluate((input) => document.activeElement === input),
    };
  };
  const afterEscape = await cleared(() => page.keyboard.press("Escape"));
  const afterClearButton = await cleared(() =>
    page.getByRole("button", { name: "Clear the search" }).click(),
  );
  expect({ afterEscape, afterClearButton }).toEqual({
    afterEscape: { value: "", focused: false },
    afterClearButton: { value: "", focused: false },
  });

  await search.fill("b");
  await page.keyboard.press("Backspace");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();

  await page.setViewportSize({ width: 393, height: 852 });
  await expect(page.locator(".editor")).toHaveAttribute("data-layout", "narrow");
  await page.locator('[data-action="toggle-library"]').click();
  await expect(page.locator(".editor")).toHaveAttribute("data-drawer", "library");
  const keptInDrawer = async (clear: () => Promise<void>) => {
    await search.fill("");
    await search.click();
    await page.keyboard.type("brick");
    await expect(search).toHaveValue("brick");
    const before = await planShown();
    await clear();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await page.keyboard.press("p");
    await expect(search).toHaveValue("p");
    return { planUnchanged: (await planShown()) === before };
  };
  const drawerEscape = await keptInDrawer(() => page.keyboard.press("Escape"));
  const drawerClearButton = await keptInDrawer(() =>
    page.getByRole("button", { name: "Clear the search" }).click(),
  );
  expect({ drawerEscape, drawerClearButton }).toEqual({
    drawerEscape: { planUnchanged: true },
    drawerClearButton: { planUnchanged: true },
  });
});

test("a press anywhere on a draggable library entry lands on something inside it, never on the button itself, where Firefox starts no drag", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.placeAt(GREEN_BASEPLATE, { x: 0, z: 0 });
  await editor.escape();
  const browsed = await draggablePresses(page);
  await page.locator(".palette-search").fill("3811 green");
  const colorResult = page.locator(
    `.palette-results [data-group="${GREEN_BASEPLATE.split("@")[0]}"]`,
  );
  await colorResult.locator(".color-choice-button").click();
  await expect(colorResult.locator(`[data-item="${GREEN_BASEPLATE}"]`)).toBeVisible();
  const searched = await draggablePresses(page);
  await page.keyboard.press("Escape");
  const library: DraggablePresses[] = [];
  for (const [query, selector] of [
    ["3470", '.palette-ranked [data-library-part="3470"] .palette-result-main'],
    ["minifig", ".palette-ranked [data-assembly-item]"],
    ["Titanic", ".palette-ranked [data-omr-model]"],
  ] as const) {
    await page.locator(".palette-search").fill(query);
    await expect(page.locator(`${selector}[draggable="true"]`).first()).toBeVisible();
    const colors = page.locator('.palette-ranked [data-library-part="3470"] .color-choice-button');
    if (query === "3470") await colors.click();
    library.push(await draggablePresses(page));
    if (query === "3470") await page.keyboard.press("Escape");
  }

  const all = [browsed, searched, ...library];
  expect(all.flatMap((presses) => presses.entries)).toEqual(
    expect.arrayContaining(DRAGGABLE_ENTRIES),
  );
  expect(all.flatMap((presses) => presses.onTheButtonItself)).toEqual([]);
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
  await expect(row).toHaveAccessibleName("32×32 3811 Baseplate 32 × 32, Green, 12 colours");

  await shelf.locator(".section-color .color-choice-button").click();
  await shelf.locator('.palette-color[data-color="19"]').click();
  await expect(row).toHaveAttribute("data-item", TAN_BASEPLATE);
  await expect(row).toHaveAccessibleName("32×32 3811 Baseplate 32 × 32, Tan");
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

test("a search the open tab lists nothing for says so at the top of the list and offers each tab whose chip counts a match, sets matched only under More sets are the Sets tab's own and the other tabs are offered as Also on except on All, which already lists them", async ({
  page,
}) => {
  await EditorPage.open(page);
  const palette = page.locator(".palette");
  const search = palette.locator(".palette-search");
  const tab = (filter: string): Locator => palette.locator(`[role="tab"][data-filter="${filter}"]`);
  const nothing = palette.locator("[data-nothing-on-tab]");
  const alsoOn = palette.locator("[data-also-on]");
  const results = palette.locator(".palette-results [data-group]");
  const offersAndChips = async () => {
    const buttons = await palette.evaluate((root) =>
      [...root.querySelectorAll('[role="tab"], [data-show-tab]')].map((button) => ({
        offer: button.getAttribute("data-show-tab"),
        chip: button.getAttribute("data-filter"),
        open: button.getAttribute("aria-selected") === "true",
        dot: button.querySelector(".palette-tab-dot") !== null,
        offered: button.querySelector(".palette-tab-count")?.getAttribute("data-count") ?? "",
        named: /, (?<count>[\d,]+) match/u
          .exec(button.getAttribute("title") ?? "")
          ?.groups?.["count"]?.replaceAll(",", ""),
      })),
    );
    return {
      offers: buttons
        .filter((button) => button.offer !== null)
        .map((button) => [button.offer, button.offered])
        .toSorted(),
      chips: buttons
        .filter((button) => button.chip !== null && !button.open && button.dot)
        .map((button) => [button.chip, button.named])
        .toSorted(),
    };
  };

  await tab("sets").click();
  await search.fill("road");
  const moreSets = palette.locator(".palette-ranked");
  await expect(moreSets).toHaveAttribute("data-omr-status", "ready");
  await expect(moreSets.locator("[data-omr-set]").first()).toBeVisible();
  await expect(moreSets.locator("> .palette-results [data-group]")).toHaveCount(0);
  await expect(palette.locator('[data-elsewhere-tab="road"] [data-group]').first()).toBeVisible();
  await expect(moreSets.locator('> .palette-results > [data-highlighted="true"]')).toHaveCount(1);
  expect(
    await palette.evaluate((root) => {
      const own = root.querySelector(".palette-ranked > .palette-results");
      const elsewhere = root.querySelector("[data-elsewhere-results]");
      const more = root.querySelector(".palette-more-parts");
      if (own === null || elsewhere === null || more === null) return null;
      return {
        othersAfterOwn:
          (own.compareDocumentPosition(elsewhere) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        moreAfterOthers:
          (elsewhere.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      };
    }),
  ).toEqual({ othersAfterOwn: true, moreAfterOthers: true });
  const moreSetsMatched = (await moreSets.getAttribute("data-omr-total")) ?? "";
  expect(Number(moreSetsMatched)).toBeGreaterThan(0);
  await expect(tab("sets").locator(".palette-tab-count")).toHaveAttribute(
    "data-count",
    moreSetsMatched,
  );
  await expect(nothing).toHaveCount(0);
  await expect(alsoOn).toBeInViewport();
  await expect(alsoOn.locator('[data-show-tab="road"]')).toBeVisible();
  const alsoOnTabs = await offersAndChips();
  expect(alsoOnTabs.offers).toEqual(alsoOnTabs.chips);
  const roadMatches = await alsoOn
    .locator('[data-show-tab="road"] .palette-tab-count')
    .getAttribute("data-count");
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
  await expect(tab("sets").locator(".palette-tab-dot")).toBeVisible();
  await expect(alsoOn).toHaveCount(0);

  await tab("road").click();
  await search.fill(PALETTE_SET_NUMBER);
  await expect(nothing).toHaveAttribute("data-nothing-on-tab", "road");
  await nothing.locator('[data-show-tab="sets"]').click();
  await expect(tab("sets")).toHaveAttribute("aria-selected", "true");
  await expect(palette.locator(`.palette-results [data-group="${PALETTE_SET}"]`)).toHaveCount(1);
});

test("the library's tab, search and colour come back after a reload", async ({ page }) => {
  const editor = await EditorPage.open(page);
  const palette = page.locator(".palette");
  const search = palette.locator(".palette-search");
  const baseplates = palette.locator('[role="tab"][data-filter="baseplates"]');
  const tanRow = palette.locator(
    `.palette-results .color-choice-button[aria-label$="colours, Tan"]`,
  );
  const sectionColor = palette.locator(".palette-ranked .section-color [data-color-name]");
  const baseplateSearch = '"32 x 32"';
  const baseplateColor = palette.locator(`[data-section="baseplates"] .section-color`);

  await baseplates.click();
  await baseplateColor.locator(".color-choice-button").click();
  await baseplateColor.locator(`.palette-color[data-color="${TAN}"]`).click();
  await search.fill(baseplateSearch);
  await expect(sectionColor).toHaveAttribute("data-color-name", String(TAN));
  await expect(tanRow).toBeVisible();

  await editor.reload();
  await expect(baseplates).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveValue(baseplateSearch);
  await expect(sectionColor).toHaveAttribute("data-color-name", String(TAN));
  await expect(tanRow).toBeVisible();
});

const MY_TERRAIN_MODULE = fileURLToPath(
  new URL("../../../packages/import/test-data/terrain-module.ldr", import.meta.url),
);

test("searching a shelf's name lists the sets filed on it first, a locomotive and wagon on Trains and the modular buildings, and the builder's own imported file on Your models", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const mine = await editor.importModel(MY_TERRAIN_MODULE);
  expect(mine.status, mine.text).toBe("placeable");
  await editor.escape();
  const search = page.locator(".palette-search");
  const results = page.locator(".palette-results");
  const firstResult = async (query: string): Promise<string> => {
    await search.fill(query);
    await expect(page.locator(".palette-ranked")).toHaveAttribute("data-library-status", "ready");
    await expect(page.locator(".palette-ranked")).toHaveAttribute("data-omr-status", "ready");
    return (await results.locator("> li").first().getAttribute("data-group")) ?? "";
  };
  const listedAt = async (group: string): Promise<number> =>
    results
      .locator("> li")
      .evaluateAll(
        (rows, key) => rows.findIndex((row) => row.getAttribute("data-group") === key),
        group,
      );

  expect(await firstResult("train")).toMatch(/^omr:/u);
  const locomotive = await listedAt("omr:10205-1");
  const wagon = await listedAt("omr:10013-1");
  const track = await listedAt(TRACK_ITEM);
  expect(locomotive).toBeGreaterThanOrEqual(0);
  expect(wagon).toBeGreaterThanOrEqual(0);
  expect(track === -1 || track > Math.max(locomotive, wagon)).toBe(true);
  const locomotiveRow = results.locator('[data-group="omr:10205-1"] .palette-result-main');
  await locomotiveRow.click();
  await expect(locomotiveRow).toHaveAttribute("aria-pressed", "true");
  await editor.escape();
  await search.hover();

  expect(await firstResult("modular")).toBe("omr:10264-1");
  expect(await listedAt("omr:10185-1")).toBeGreaterThan(0);
  expect(await firstResult("yours")).toBe(mine.item);
});
