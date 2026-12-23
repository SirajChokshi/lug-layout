import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  closeDrawers,
  curveFarthestFrom,
  isCurve,
  nearestLattice,
  routeMiddle,
  showDrawer,
  type DrawerToggle,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const HALF_TURN_CURVES = HEADINGS / 2;
const MIN_TARGET_PX = 24;
const TAP_PROBES = [0.25, 0.5, 0.75];
const LAYER_NAME = "Scenery";
const COMPACT_VIEWPORT = { width: 1280, height: 800 };
const POINTERS = [
  { name: "coarse", touch: true },
  { name: "fine", touch: false },
] as const;

const VIEWPORTS = [
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
] as const;

const PHONE_VIEWPORTS = [
  { width: 393, height: 852 },
  { width: 852, height: 393 },
  { width: 412, height: 915 },
  { width: 915, height: 412 },
] as const;

interface PhoneDrawer {
  readonly toggle: DrawerToggle;
  readonly name: string;
}

const LIBRARY_DRAWER: PhoneDrawer = { toggle: "toggle-library", name: "the library drawer" };
const SIDE_DRAWER: PhoneDrawer = { toggle: "toggle-side-drawer", name: "the side panel drawer" };

const TARGETS = [
  "button",
  "input:not([type=hidden])",
  "select",
  "summary",
  "a[href]",
  "[role=button]",
  "[role=option]",
  "[role=tab]",
  "[data-item]",
].join(",");

interface TargetCount {
  readonly total: number;
  readonly small: ReadonlyArray<string>;
}

function countTargets({
  selector,
  minPx,
  probes,
}: {
  selector: string;
  minPx: number;
  probes: ReadonlyArray<number>;
}): TargetCount {
  const tappable = (element: Element, rect: DOMRect): boolean =>
    probes.some((fx) =>
      probes.some((fy) => {
        const hit = document.elementFromPoint(
          rect.left + rect.width * fx,
          rect.top + rect.height * fy,
        );
        return hit !== null && element.contains(hit);
      }),
    );
  const small: string[] = [];
  let total = 0;
  for (const element of document.querySelectorAll(selector)) {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (rect.right < 0 || rect.bottom < 0 || rect.left > innerWidth || rect.top > innerHeight) {
      continue;
    }
    if (!tappable(element, rect)) continue;
    total += 1;
    if (Math.min(rect.width, rect.height) >= minPx) continue;
    const name =
      element.getAttribute("aria-label") ||
      element.getAttribute("data-action") ||
      element.getAttribute("data-item") ||
      (element.textContent ?? "").trim().slice(0, 40) ||
      [element.tagName.toLowerCase(), ...element.classList].join(".");
    small.push(`${name} ${rect.width.toFixed(0)}×${rect.height.toFixed(0)}`);
  }
  return { total, small };
}

async function openLayersPanel(page: Page): Promise<void> {
  const panel = page.locator("details.layers-panel");
  await panel.scrollIntoViewIfNeeded();
  if (!(await panel.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await panel.locator(":scope > summary").click();
  }
  await expect(panel.locator(".layer-list")).toBeVisible();
}

async function smallTargetsShown(page: Page, where: string): Promise<string[]> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const { total, small } = await page.evaluate(countTargets, {
    selector: TARGETS,
    minPx: MIN_TARGET_PX,
    probes: TAP_PROBES,
  });
  expect(total, `${where} shows targets`).toBeGreaterThan(0);
  return small.map((target) => `${where}: ${target}`);
}

async function smallTargetsAtEveryViewport(
  page: Page,
  scope: string,
  drawers: ReadonlyArray<PhoneDrawer>,
): Promise<string[]> {
  const found: string[] = [];
  for (const viewport of PHONE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await expect(page.locator(".editor")).toHaveAttribute("data-layout", "narrow");
    const at = `${scope} at ${viewport.width}×${viewport.height}`;
    found.push(...(await smallTargetsShown(page, at)));
    for (const drawer of drawers) {
      await showDrawer(page, drawer.toggle);
      found.push(...(await smallTargetsShown(page, `${at} with ${drawer.name} open`)));
      await closeDrawers(page);
    }
  }
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    found.push(
      ...(await smallTargetsShown(page, `${scope} at ${viewport.width}×${viewport.height}`)),
    );
  }
  return found;
}

for (const pointer of POINTERS) {
  test.describe(`a ${pointer.name} pointer`, () => {
    test.use({ hasTouch: pointer.touch });

    test(`on a ${pointer.name} pointer every target a press can reach is at least 24 px across in Build with the Layers panel open, Plan and Play, at desktop and phone sizes with each phone drawer open in turn, with a user's own train and a switch lever on a hand-drawn oval`, async ({
      page,
    }) => {
      const editor = await EditorPage.open(page);
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(
        pointer.touch,
      );
      await editor.serveLdrawLibrary();
      const opened = page.viewportSize();
      if (!opened) throw new Error("the page has no viewport");
      const small = await smallTargetsAtEveryViewport(page, "Build with a fresh library", [
        LIBRARY_DRAWER,
      ]);
      await editor.press("t");
      small.push(...(await smallTargetsAtEveryViewport(page, "Draw track", [SIDE_DRAWER])));
      await editor.escape();
      await page.setViewportSize(opened);
      await editor.zoom(700);
      await editor.choose(TRACK_ITEM);
      const run = await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
      const extending = [
        ...Array<string>(HALF_TURN_CURVES).fill("a"),
        ...Array<string>(run.pieces).fill("w"),
        ...Array<string>(HALF_TURN_CURVES / 2).fill("a"),
      ];
      for (const key of extending) await editor.press(key);
      expect(await editor.trackChoice()).not.toBeNull();
      expect(await editor.loopOffers()).not.toHaveLength(0);
      small.push(
        ...(await smallTargetsAtEveryViewport(page, "Draw track while extending", [SIDE_DRAWER])),
      );
      await page.setViewportSize(opened);
      for (let step = 0; step < extending.length; step++) await editor.undo();
      const ends = await editor.trackEnds();
      const east = ends.find((end) => end.heading === EAST);
      const west = ends.find((end) => end.heading === WEST);
      if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
      expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
      await editor.escape();
      const middle = (await editor.trackRoutes())
        .filter((route) => !isCurve(route))
        .map(routeMiddle)
        .toSorted((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
      if (!middle) throw new Error("the oval has no straight");
      await editor.placeAt(RIGHT_SWITCH, middle);
      await editor.escape();
      const wagons = await editor.importModel(MY_WAGONS);
      expect(wagons.status, wagons.text).toBe("placeable");
      await editor.placeAt(wagons.item, curveFarthestFrom(await editor.trackRoutes(), [middle]));
      await editor.escape();
      expect(await editor.trainsOnRails()).toBe(1);
      await expect(page.locator(".hotbar-pin")).not.toHaveCount(0);
      await openLayersPanel(page);

      small.push(
        ...(await smallTargetsAtEveryViewport(page, "Build", [LIBRARY_DRAWER, SIDE_DRAWER])),
      );

      await chooseShellMode(page, "plan");
      await page.locator('[data-action="new-plan"]').click();
      await expect(page.locator(".plan-panel")).toHaveAttribute("data-active-plan", /.+/u);
      small.push(
        ...(await smallTargetsAtEveryViewport(page, "Plan", [LIBRARY_DRAWER, SIDE_DRAWER])),
      );

      await chooseShellMode(page, "play");
      await expect(page.locator("section.play-panel")).toHaveAttribute(
        "data-play-status",
        "running",
      );
      await expect(page.locator(".switch-lever")).toHaveCount(1);
      small.push(...(await smallTargetsAtEveryViewport(page, "Play", [SIDE_DRAWER])));

      expect(small).toEqual([]);
    });
  });
}

interface LayerNameColumn {
  readonly columnPx: number;
  readonly namePx: number;
  readonly neededPx: number;
  readonly smallTargets: ReadonlyArray<string>;
}

function layerNameColumn({
  minPx,
  name,
}: {
  readonly minPx: number;
  readonly name: string;
}): LayerNameColumn {
  const list = document.querySelector(".layer-list");
  if (!list) throw new Error("the Layers panel isn't open");
  const row = [...list.querySelectorAll(".layer-row")].find(
    (item) => item.querySelector(".layer-name")?.textContent === name,
  );
  const column = row?.querySelector(".layer-label");
  const field = row?.querySelector(".layer-name");
  if (!column || !field) throw new Error(`the Layers panel has no row named ${name}`);
  const small: string[] = [];
  for (const target of list.querySelectorAll("input, button")) {
    const box = target.getBoundingClientRect();
    if (Math.min(box.width, box.height) >= minPx) continue;
    const label = target.getAttribute("aria-label") ?? target.tagName.toLowerCase();
    small.push(`${label} ${box.width.toFixed(0)}×${box.height.toFixed(0)}`);
  }
  return {
    columnPx: Math.round(column.getBoundingClientRect().width),
    namePx: field.clientWidth,
    neededPx: field.scrollWidth,
    smallTargets: small,
  };
}

async function layerNameColumnWith(page: Page): Promise<LayerNameColumn> {
  await EditorPage.open(page);
  await openLayersPanel(page);
  await page.getByRole("button", { name: "Add a layer" }).click();
  await page.getByRole("menuitem", { name: "Parts layer" }).click();
  await page.keyboard.insertText(LAYER_NAME);
  await page.keyboard.press("Enter");
  await expect(page.locator(".layer-list .layer-name", { hasText: LAYER_NAME })).toHaveCount(1);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  return page.evaluate(layerNameColumn, { minPx: MIN_TARGET_PX, name: LAYER_NAME });
}

test.describe("the Layers panel on a coarse pointer", () => {
  test.use({ hasTouch: true, viewport: COMPACT_VIEWPORT });

  test("a coarse pointer leaves the Layers panel's name column as wide as a fine pointer does, so a layer's name still shows in full beside its 24 px targets", async ({
    page,
    browser,
    baseURL,
    deviceScaleFactor,
  }) => {
    const coarse = await layerNameColumnWith(page);

    const finePointer = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      viewport: COMPACT_VIEWPORT,
      ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
      hasTouch: false,
    });
    const fine = await layerNameColumnWith(await finePointer.newPage());
    await finePointer.close();

    expect({
      nameFitsOnACoarsePointer: coarse.neededPx <= coarse.namePx,
      columnKeepsAFinePointersWidth: coarse.columnPx >= fine.columnPx,
      smallTargets: coarse.smallTargets,
    }).toEqual({
      nameFitsOnACoarsePointer: true,
      columnKeepsAFinePointersWidth: true,
      smallTargets: [],
    });
  });
});
