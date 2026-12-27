import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  EditorPage,
  STUD,
  TRACK_ITEM,
  chooseShellMode,
  closeDrawers,
  showDrawer,
  startEmpty,
  serveLdrawLibrary,
} from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const FIVE_STUDS_OVER = { x: 100, z: 0 };
const RAISED_RUN_PLATE_XS = [-320, 320];
const RAISED_RUN_END_LDU = 16 * STUD;
const RAISED_RUN_PLATES = 4;

const VIEWPORTS = [
  { width: 1024, height: 768, layout: "compact" },
  { width: 1280, height: 800, layout: "compact" },
  { width: 1440, height: 900, layout: "wide" },
] as const;

const PHONE_VIEWPORTS = [
  { width: 393, height: 852, layout: "narrow" },
  { width: 852, height: 393, layout: "narrow" },
  { width: 412, height: 915, layout: "narrow" },
  { width: 915, height: 412, layout: "narrow" },
] as const;

const POINTERS = [
  { name: "fine", hasTouch: false, viewports: VIEWPORTS },
  { name: "coarse", hasTouch: true, viewports: [...VIEWPORTS, ...PHONE_VIEWPORTS] },
] as const;

const SHELL_MODES = ["build", "plan", "play"] as const;

const MODES = ["select", "place", "track", "road", "notes", "plan"] as const;
type Mode = (typeof MODES)[number];

const COLUMN_STATES = [
  { name: "both closed", open: [] },
  { name: "library open", open: ["toggle-library"] },
  { name: "side panel open", open: ["toggle-side-drawer"] },
  { name: "library, then side panel opened", open: ["toggle-library", "toggle-side-drawer"] },
] as const;

const COLUMN_TOGGLES = ["toggle-library", "toggle-side-panel"] as const;

const READY_TIMEOUT_MS = 150_000;
const ACTION_TIMEOUT_MS = 30_000;
const CLICK_SAMPLE_STEP_PX = 8;
const CONTROL_SAMPLE_STEP_PX = 3;
const MIN_LIBRARY_LIST_SHARE = 0.5;
const SINGLE_ROW_BARS = [".menubar", ".toolstrip", ".editor-footer"] as const;
const WHEEL_PX = 120;
const SCROLL_REST_FRAMES = 10;

const OPENED_NOTICE = 'Imported world "Station Street"';
const UNDRAWN_FILE = {
  name: "nothing-drawn.ldr",
  mimeType: "text/plain",
  buffer: Buffer.from("0 Nothing drawn\n"),
};

interface NoticeOverDrawer {
  readonly painted: boolean;
  readonly noticeBottom: number;
  readonly drawerTop: number;
}

function noticeOverDrawer(drawerSelector: string): NoticeOverDrawer {
  const notice = document.querySelector(".toasts .toast");
  const drawer = document.querySelector(drawerSelector);
  if (!notice || !drawer) throw new Error("the notice or the drawer is not mounted");
  const rect = notice.getBoundingClientRect();
  const inside = (box: DOMRect): boolean =>
    rect.left >= box.left &&
    rect.top >= box.top &&
    rect.right <= box.right &&
    rect.bottom <= box.bottom;
  let painted =
    notice.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    inside(new DOMRect(0, 0, innerWidth, innerHeight));
  for (let clip = notice.parentElement; painted && clip !== null; clip = clip.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(clip);
    if (
      (overflowX !== "visible" || overflowY !== "visible") &&
      !inside(clip.getBoundingClientRect())
    ) {
      painted = false;
    }
  }
  return { painted, noticeBottom: rect.bottom, drawerTop: drawer.getBoundingClientRect().top };
}

interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly layout: "wide" | "compact" | "narrow";
}

interface OverlayBox {
  readonly name: string;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly spillPx: number;
  readonly clicksCaughtBy: ReadonlyArray<string>;
}

async function openEditor(page: Page, starter: string | null = null): Promise<void> {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) =>
    pageErrors.push(`${request.url()} failed: ${request.failure()?.errorText ?? "unknown"}`),
  );
  await page.goto("/?api=webgl2");
  const editor = page.locator(".editor");
  await expect(editor).toHaveAttribute("data-status", /^(?:ready|error)$/u, {
    timeout: READY_TIMEOUT_MS,
  });
  if ((await editor.getAttribute("data-status")) === "error") {
    const shown = await editor.locator(".error").allTextContents();
    throw new Error(`the editor couldn't start: ${[...shown, ...pageErrors].join(" | ")}`);
  }
  if (starter === null) {
    await startEmpty(page);
    return;
  }
  await serveLdrawLibrary(page.context());
  await page.locator(`.welcome [data-starter="${starter}"]`).click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
}

async function enterMode(page: Page, mode: Mode): Promise<void> {
  const toolHud = page.locator(".tool-hud");
  switch (mode) {
    case "select":
      await expect(toolHud).toHaveAttribute("data-tone", "idle");
      return;
    case "place":
      await showDrawer(page, "toggle-library");
      await page.locator('.palette [data-section="baseplates"] [data-item]').first().click();
      await expect(toolHud).toHaveAttribute("data-tone", "place");
      return;
    case "track":
      await page.locator('.toolbar [data-action="draw-track"]').click();
      await expect(toolHud).toHaveAttribute("data-tone", "track");
      return;
    case "road": {
      await showDrawer(page, "toggle-library");
      await page.locator('.palette [data-section="road"] [data-item]').first().click();
      await expect(toolHud).toHaveAttribute("data-tone", "place");
      return;
    }
    case "plan":
      await chooseShellMode(page, "plan");
      await showDrawer(page, "toggle-side-drawer");
      await page.locator('[data-action="new-plan"]').click();
      await expect(page.locator(".plan-panel")).toHaveAttribute("data-active-plan", /.+/u);
      await closeDrawers(page);
      await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
      await expect(page.locator(".scale-bar")).toBeVisible();
      return;
    case "notes":
      await page.getByRole("button", { name: "Annotate", exact: true }).click();
      await page.locator('.menu-list [data-action="zone-tool"]').click();
      await expect(page.locator(".note-panel")).toHaveAttribute("data-note-tool", "zone");
      return;
    default: {
      const unhandled: never = mode;
      throw new Error(`unhandled mode ${String(unhandled)}`);
    }
  }
}

function measureOverlays(stepPx: number): OverlayBox[] {
  const root = document.querySelector(".editor");
  if (!root) throw new Error("the editor is not mounted");
  const landmarks = [...root.querySelectorAll(":scope > main, :scope > section")];
  const panels = [...root.children, ...landmarks.flatMap((landmark) => [...landmark.children])]
    .filter((element): element is HTMLElement => element instanceof HTMLElement)
    .filter(
      (element) => !element.matches("canvas.scene, svg.scene-labels, .overlay, .placement-chip"),
    )
    .filter((element) => getComputedStyle(element).position === "fixed")
    .map((element) => ({
      element,
      name: [element.tagName.toLowerCase(), ...element.classList].join("."),
      rect: element.getBoundingClientRect(),
    }))
    .filter(({ rect }) => rect.width > 0 && rect.height > 0);
  return panels.map(({ element, name, rect }) => {
    const caught = new Set<string>();
    for (let y = rect.top + 1; y < rect.bottom - 1; y += stepPx) {
      for (let x = rect.left + 1; x < rect.right - 1; x += stepPx) {
        const hit = document.elementFromPoint(x, y);
        const owner = panels.find((panel) => hit !== null && panel.element.contains(hit));
        if (owner !== undefined && owner.element !== element) caught.add(owner.name);
      }
    }
    const style = getComputedStyle(element);
    const spillX = style.overflowX === "visible" ? element.scrollWidth - element.clientWidth : 0;
    const spillY = style.overflowY === "visible" ? element.scrollHeight - element.clientHeight : 0;
    return {
      name,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      spillPx: Math.max(spillX, spillY),
      clicksCaughtBy: [...caught],
    };
  });
}

function intersections(boxes: ReadonlyArray<OverlayBox>): string[] {
  const found: string[] = [];
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1)) {
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (width > 0 && height > 0) {
        found.push(`${a.name} and ${b.name} overlap by ${width.toFixed(0)}×${height.toFixed(0)}`);
      }
    }
  });
  return found;
}

function offScreen(boxes: ReadonlyArray<OverlayBox>, viewport: Viewport): string[] {
  return boxes
    .filter(
      (box) =>
        box.left < 0 || box.top < 0 || box.right > viewport.width || box.bottom > viewport.height,
    )
    .map((box) => `${box.name} leaves the screen`);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function expectLibraryListInView(page: Page, viewport: Viewport): Promise<void> {
  await showDrawer(page, "toggle-library");
  await settle(page);
  const list = await page.locator(".library .palette-list").boundingBox();
  expect(list, "the library list is laid out").not.toBeNull();
  if (!list) return;
  expect(list.y).toBeGreaterThanOrEqual(0);
  expect(list.y + list.height).toBeLessThanOrEqual(viewport.height);
  expect(list.height / viewport.height).toBeGreaterThan(MIN_LIBRARY_LIST_SHARE);
}

function coveredLibraryControls(stepPx: number): string[] {
  const controls = document.querySelectorAll(
    ".library .library-bar button, .library .palette-head button",
  );
  const found: string[] = [];
  for (const control of controls) {
    const rect = control.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const covers = new Set<string>();
    for (let y = rect.top + 1; y < rect.bottom - 1; y += stepPx) {
      for (let x = rect.left + 1; x < rect.right - 1; x += stepPx) {
        const hit = document.elementFromPoint(x, y);
        if (hit && hit !== control && !control.contains(hit)) {
          const cover = hit.closest("button, input, select, a, summary") ?? hit;
          covers.add([cover.tagName.toLowerCase(), ...cover.classList].join("."));
        }
      }
    }
    const name = [control.tagName.toLowerCase(), ...control.classList].join(".");
    for (const cover of covers) found.push(`${cover} covers ${name}`);
  }
  return found;
}

function unreachableToolstripControls(): string[] {
  const strip = document.querySelector(".toolstrip");
  if (!strip) throw new Error("the toolstrip is not mounted");
  const found: string[] = [];
  for (const control of strip.querySelectorAll("button, select")) {
    control.scrollIntoView({ block: "nearest", inline: "nearest" });
    const rect = control.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const name = control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "";
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const onScreen = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
    const hit = document.elementFromPoint(x, y);
    if (!onScreen) found.push(`${name} stays off the screen`);
    else if (!hit || !control.contains(hit)) found.push(`${name} is covered`);
  }
  return found;
}

interface FocusStop {
  readonly name: string;
  readonly inStrip: boolean;
  readonly left: number;
  readonly right: number;
}

function focusStop(): FocusStop {
  const focused = document.activeElement;
  const rect = focused?.getBoundingClientRect();
  return {
    name: focused?.getAttribute("aria-label") ?? focused?.textContent?.trim() ?? "",
    inStrip: focused?.closest(".toolstrip") !== null,
    left: rect?.left ?? 0,
    right: rect?.right ?? 0,
  };
}

async function toolstripStopsClippedByTab(page: Page): Promise<ReadonlyArray<string>> {
  await page.locator(".toolstrip").locator("button, select").first().focus();
  const clipped: string[] = [];
  const width = page.viewportSize()?.width ?? 0;
  for (
    let stop = await page.evaluate(focusStop);
    stop.inStrip;
    stop = await page.evaluate(focusStop)
  ) {
    if (Math.round(stop.left) < 0 || Math.round(stop.right) > width)
      clipped.push(`${stop.name} is clipped when Tab reaches it`);
    await page.keyboard.press("Tab");
  }
  return clipped;
}

function focusedToolTip(): { readonly inStrip: boolean; readonly offScreen: string | null } {
  const focused = document.activeElement;
  const inStrip = focused !== null && focused.closest(".toolstrip") !== null;
  const tip = focused?.querySelector(".tool-tip") ?? null;
  if (!inStrip || tip === null) return { inStrip, offScreen: null };
  const { left, right, width } = tip.getBoundingClientRect();
  const whole = width > 0 && left >= 0 && right <= window.innerWidth;
  return { inStrip, offScreen: whole ? null : (tip.textContent ?? "") };
}

async function toolTipsOffScreenByTab(page: Page): Promise<ReadonlyArray<string>> {
  await page.locator(".toolstrip button").first().focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const clipped: string[] = [];
  for (
    let stop = await page.evaluate(focusedToolTip);
    stop.inStrip;
    stop = await page.evaluate(focusedToolTip)
  ) {
    if (stop.offScreen !== null) clipped.push(stop.offScreen);
    await page.keyboard.press("Tab");
  }
  return clipped;
}

function barsHoldingMoreThanTheyShow(selectors: ReadonlyArray<string>): string[] {
  return selectors.flatMap((selector) => {
    const bar = document.querySelector(selector);
    if (!bar) return [`${selector} is not mounted`];
    const hiddenPx = bar.scrollHeight - bar.clientHeight;
    return hiddenPx > 0 ? [`${selector} holds ${hiddenPx}px more than it shows`] : [];
  });
}

function scrollTopAtRest({
  selector,
  restFrames,
}: {
  selector: string;
  restFrames: number;
}): Promise<number> {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`${selector} is not mounted`);
  return new Promise((resolve) => {
    let last = element.scrollTop;
    let still = 0;
    const tick = (): void => {
      const now = element.scrollTop;
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= restFrames) resolve(now);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function expectLibraryHeadClickable(page: Page): Promise<void> {
  await settle(page);
  expect(await page.evaluate(coveredLibraryControls, CONTROL_SAMPLE_STEP_PX)).toEqual([]);
}

function barControlsOffScreen(): string[] {
  return [...document.querySelectorAll(".menubar :is(a, button), .editor-footer :is(a, button)")]
    .filter((control) => {
      const rect = control.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      return (
        Math.round(rect.left) < 0 ||
        Math.round(rect.top) < 0 ||
        Math.round(rect.right) > window.innerWidth ||
        Math.round(rect.bottom) > window.innerHeight
      );
    })
    .map((control) => `${control.textContent?.trim() ?? ""} sits off the screen`);
}

async function expectOverlaysApart(page: Page, viewport: Viewport): Promise<void> {
  await settle(page);
  const boxes = await page.evaluate(measureOverlays, CLICK_SAMPLE_STEP_PX);
  expect(boxes.length).toBeGreaterThan(1);
  expect(intersections(boxes)).toEqual([]);
  expect(offScreen(boxes, viewport)).toEqual([]);
  expect(await page.evaluate(barControlsOffScreen)).toEqual([]);
  expect(
    boxes.filter((box) => box.spillPx > 0).map((box) => `${box.name} spills out of its box`),
  ).toEqual([]);
  expect(await page.evaluate(barsHoldingMoreThanTheyShow, SINGLE_ROW_BARS)).toEqual([]);
  expect(
    boxes.flatMap((box) =>
      box.clicksCaughtBy.map((other) => `${other} catches clicks aimed at ${box.name}`),
    ),
  ).toEqual([]);
}

function centreSpills(): string[] {
  const editor = document.querySelector(".editor");
  if (!editor) throw new Error("the editor is not mounted");
  const reach = (token: string): number => {
    const probe = document.createElement("div");
    probe.style.width = `var(${token})`;
    editor.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  };
  const [hud, status, hotbar, key] = [
    ".tool-hud",
    ".tool-hud .tool-status",
    ".hotbar-dock .hotbar",
    ".canvas-key",
  ].map((selector) => {
    const element = editor.querySelector<HTMLElement>(selector);
    if (element === null || element.getClientRects().length === 0) return null;
    return {
      width: Math.round(element.getBoundingClientRect().width),
      hidden: element.scrollWidth - element.clientWidth,
    };
  });
  const spills: string[] = [];
  const centre = Math.round(innerWidth - reach("--centre-left") - reach("--centre-right"));
  if (centre <= 0) spills.push(`the centre is ${centre} px wide`);
  const statusWidth = status?.width ?? 0;
  if (hud && (hud.hidden > 0 || statusWidth === 0)) {
    spills.push(
      `the tool HUD is ${hud.width} px wide with ${hud.hidden} px hidden and a ${statusWidth} px status line`,
    );
  }
  if (hotbar && hotbar.hidden > 0) {
    spills.push(`the hotbar is ${hotbar.width} px wide with ${hotbar.hidden} px of slots hidden`);
  }
  if (key && key.hidden > 0) {
    spills.push(`the canvas key is ${key.width} px wide with ${key.hidden} px overflowing`);
  }
  return spills;
}

interface ChipPlacement {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly pointerEvents: string;
}

interface MenuPlacement {
  readonly listOnScreen: boolean;
  readonly noSidewaysScroll: boolean;
  readonly lastInList: boolean;
  readonly spilling: ReadonlyArray<string | null>;
}

const MENU_IN_VIEW: MenuPlacement = {
  listOnScreen: true,
  noSidewaysScroll: true,
  lastInList: true,
  spilling: [],
};

function menuPlacement(list: Element): MenuPlacement {
  const items = [...list.querySelectorAll('[role^="menuitem"]')];
  const last = items.at(-1);
  last?.scrollIntoView({ block: "nearest" });
  const box = list.getBoundingClientRect();
  const end = last?.getBoundingClientRect();
  const spilling = items.flatMap((item) => {
    const row = item.getBoundingClientRect();
    const label = item.querySelector(".menu-item-label");
    const parts = [label, item.querySelector(".menu-item-keys")].flatMap((part) =>
      part === null ? [] : [part.getBoundingClientRect()],
    );
    const fits = parts.every(
      (part) =>
        part.left >= row.left &&
        part.right <= row.right &&
        part.top >= row.top &&
        part.bottom <= row.bottom,
    );
    return label !== null && fits ? [] : [item.getAttribute("data-action")];
  });
  return {
    listOnScreen:
      box.left >= 0 &&
      box.right <= window.innerWidth &&
      box.top >= 0 &&
      box.bottom <= window.innerHeight,
    noSidewaysScroll: list.scrollWidth <= list.clientWidth,
    lastInList: end !== undefined && end.top >= box.top && end.bottom <= box.bottom,
    spilling,
  };
}

function withoutAnchorPositioning(): void {
  const anchoredProperty =
    /^(anchor-|position-anchor|position-try|position-area|position-visibility)/u;
  const strip = (parent: CSSStyleSheet | CSSGroupingRule): void => {
    for (let index = parent.cssRules.length - 1; index >= 0; index--) {
      const rule = parent.cssRules[index];
      if (rule instanceof CSSSupportsRule && rule.conditionText.startsWith("not (anchor-name")) {
        const inner = [...rule.cssRules].map((child) => child.cssText);
        parent.deleteRule(index);
        inner.forEach((text, offset) => parent.insertRule(text, index + offset));
        continue;
      }
      if (rule instanceof CSSStyleRule) {
        for (let at = rule.style.length - 1; at >= 0; at--) {
          const name = rule.style.item(at);
          if (
            anchoredProperty.test(name) ||
            rule.style.getPropertyValue(name).includes("anchor(")
          ) {
            rule.style.removeProperty(name);
          }
        }
      }
      if (rule instanceof CSSGroupingRule) strip(rule);
    }
  };
  for (const sheet of document.styleSheets) strip(sheet);
}

function overItsButton(list: Element): boolean {
  const button = list.closest(".menu")?.querySelector(".menu-button")?.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  return button !== undefined && box.left < button.right && box.right > button.left;
}

async function expectChipOnScreen(page: Page, viewport: Viewport): Promise<void> {
  const chip = page.locator(".placement-chip");
  await expect(chip).toBeVisible();
  const placed = await chip.evaluate((element): ChipPlacement => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      pointerEvents: getComputedStyle(element).pointerEvents,
    };
  });
  expect({
    onScreen:
      placed.left >= 0 &&
      placed.top >= 0 &&
      placed.right <= viewport.width &&
      placed.bottom <= viewport.height,
    pointerEvents: placed.pointerEvents,
  }).toEqual({ onScreen: true, pointerEvents: "none" });
}

async function expectOverlaysApartIn(page: Page, viewport: Viewport, mode: Mode): Promise<void> {
  await enterMode(page, mode);
  await expectLibraryListInView(page, viewport);
  await expectLibraryHeadClickable(page);
  await expectOverlaysApart(page, viewport);
  const toggle = page.locator('[data-action="toggle-library"]');
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expectOverlaysApart(page, viewport);
  const { layout } = viewport;
  const sideToggle = page.locator('[data-action="toggle-side-panel"]');
  await expect(sideToggle).toHaveCount(layout === "compact" ? 1 : 0);
  switch (layout) {
    case "wide":
      return;
    case "compact":
      await sideToggle.click();
      await expect(sideToggle).toHaveAttribute("aria-expanded", "false");
      await expectOverlaysApart(page, viewport);
      return;
    case "narrow": {
      const drawerToggle = page.locator('.toolstrip [data-action="toggle-side-drawer"]');
      await drawerToggle.click();
      await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator(".side-panel")).toBeVisible();
      await expectOverlaysApart(page, viewport);
      return;
    }
    default: {
      const unhandled: never = layout;
      throw new Error(`unhandled layout ${String(unhandled)}`);
    }
  }
}

async function backToSelecting(page: Page, { layout }: Viewport): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".tool-hud")).toHaveAttribute("data-tone", "idle");
  if (layout === "narrow") {
    await closeDrawers(page);
    return;
  }
  for (const action of COLUMN_TOGGLES) {
    const folded = page.locator(`[data-action="${action}"][aria-expanded="false"]`);
    if ((await folded.count()) > 0) await folded.click();
    await expect(folded).toHaveCount(0);
  }
}

async function expectStatusInTheStatusBar(page: Page): Promise<void> {
  const placed = (): Promise<{
    readonly footer: string;
    readonly statusInFooter: boolean;
    readonly dock: string;
  }> =>
    page.evaluate(() => {
      const editor = document.querySelector(".editor");
      const footer = document.querySelector(".editor-footer");
      const status = document.querySelector(".tool-hud");
      const dock = document.querySelector(".hotbar-dock")?.getBoundingClientRect();
      if (!editor || !footer || !status || !dock) {
        return { footer: "missing", statusInFooter: false, dock: "missing" };
      }
      const bar = footer.getBoundingClientRect();
      const reach = (token: string): number =>
        Number.parseFloat(getComputedStyle(editor).getPropertyValue(token));
      const library = document.querySelector(".library")?.getBoundingClientRect();
      const libraryDown = library !== undefined && library.bottom >= bar.top - 1;
      const left = (libraryDown ? library.right : 0) + reach("--panel-gap");
      const right = innerWidth - reach("--side-column") - reach("--panel-gap");
      const floats =
        dock.height === 0 ||
        (Math.abs(bar.top - dock.bottom - reach("--panel-gap")) < 1 &&
          Math.abs(dock.left - left - (right - dock.right)) < 1);
      return {
        footer: [bar.top, bar.height].map(Math.round).join(" "),
        statusInFooter: footer.contains(status),
        dock: floats
          ? "floats"
          : `at ${[dock.left, dock.top, dock.right, dock.bottom].map(Math.round).join(" ")}`,
      };
    });
  const seen: Array<Awaited<ReturnType<typeof placed>>> = [];
  for (const mode of ["select", "place", "track"] as const) {
    await enterMode(page, mode);
    await settle(page);
    seen.push(await placed());
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
  const [selecting] = seen;

  expect(seen.map(({ footer }) => footer)).toEqual(seen.map(() => selecting?.footer));
  expect(seen.map(({ statusInFooter, dock }) => ({ statusInFooter, dock }))).toEqual(
    seen.map(() => ({ statusInFooter: true, dock: "floats" })),
  );
}

async function expectStatusBarUnscrolledByTheWheel(page: Page): Promise<void> {
  const bar = page.locator(".editor-footer");
  await bar.getByRole("link", { name: "Credits" }).hover();
  await page.mouse.wheel(0, WHEEL_PX);
  const scrolledPx = await page.evaluate(scrollTopAtRest, {
    selector: ".editor-footer",
    restFrames: SCROLL_REST_FRAMES,
  });
  const hiddenPx = await bar.evaluate((footer) => footer.scrollHeight - footer.clientHeight);
  expect({ hiddenPx, scrolledPx }).toEqual({ hiddenPx: 0, scrolledPx: 0 });
}

async function expectMenusInView(page: Page): Promise<void> {
  const placements: Record<string, MenuPlacement> = {};
  for (const [name, trigger] of [
    ["File", page.locator(".menubar .menu-button", { hasText: "File" })],
    ["Annotate", page.getByRole("button", { name: "Annotate", exact: true })],
    ["Zoom", page.getByRole("button", { name: "Zoom", exact: true })],
  ] as const) {
    await trigger.click();
    placements[name] = await page.locator(".menu-list").evaluate(menuPlacement);
    await page.keyboard.press("Escape");
  }
  expect(placements).toEqual({
    File: MENU_IN_VIEW,
    Annotate: MENU_IN_VIEW,
    Zoom: MENU_IN_VIEW,
  });
}

async function expectMenusOverTheirButtonsWithoutAnchors(page: Page): Promise<void> {
  await page.evaluate(withoutAnchorPositioning);
  const placements: Record<string, MenuPlacement & { readonly overButton: boolean }> = {};
  for (const name of ["Annotate", "Zoom"] as const) {
    await page.getByRole("button", { name, exact: true }).click();
    const list = page.locator(".toolstrip .menu-list");
    placements[name] = {
      ...(await list.evaluate(menuPlacement)),
      overButton: await list.evaluate(overItsButton),
    };
    await page.keyboard.press("Escape");
  }
  const inView = { ...MENU_IN_VIEW, overButton: true };
  expect(placements).toEqual({ Annotate: inView, Zoom: inView });
}

async function expectTipsDownWhileDrawersAreOpen(page: Page): Promise<void> {
  const tipsShown: Record<string, boolean> = {};
  for (const toggle of ["toggle-library", "toggle-side-drawer"] as const) {
    const button = page.locator(`.toolstrip [data-action="${toggle}"]`);
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(button).toBeFocused();
    tipsShown[toggle] = await button.locator(".tool-tip").isVisible();
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "false");
  }
  expect(tipsShown).toEqual({ "toggle-library": false, "toggle-side-drawer": false });
}

async function expectLayersCommandToOpenTheLayersPanel(page: Page): Promise<void> {
  const drawerToggle = page.locator('.toolstrip [data-action="toggle-side-drawer"]');
  await expect(drawerToggle).toHaveAttribute("aria-expanded", "false");
  await page.locator('.toolstrip [data-action="open-palette"]').tap();
  await page.locator(".cmdk-input").fill("layers");
  await page.locator('.cmdk-result[data-result="command:show-layers"]').tap();
  await expect(page.locator(".cmdk")).toHaveCount(0);
  await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
  const layers = page.locator(".side-panel .layers-panel");
  await expect(layers).toHaveJSProperty("open", true);
  await expect(layers.locator("> summary")).toBeFocused();
  await expect(layers.locator(".layer-list")).toBeInViewport();
}

async function expectRefusedHoverInItsBoxes(
  page: Page,
  viewport: Viewport,
  editor: EditorPage,
): Promise<void> {
  await editor.placeAt(GREEN_BASEPLATE, { x: 0, z: 0 });
  await editor.aim(GREEN_BASEPLATE, FIVE_STUDS_OVER);
  await expect(page.locator(".tool-hud")).toHaveAttribute("data-tone", "warn");
  await expectChipOnScreen(page, viewport);
  await expectOverlaysApart(page, viewport);
  await page.keyboard.down("Alt");
  await expect(page.locator('[data-action="placement-mode"]')).toHaveAttribute("data-held", "");
  await expectChipOnScreen(page, viewport);
  await expectOverlaysApart(page, viewport);
  await page.keyboard.up("Alt");
}

async function expectHeightKeyAndLevelsClear(
  page: Page,
  viewport: Viewport,
  editor: EditorPage,
): Promise<void> {
  await editor.serveLdrawLibrary();
  for (const x of RAISED_RUN_PLATE_XS) await editor.placeAt(GREEN_BASEPLATE, { x, z: 0 });
  await page.keyboard.press("p");
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.choose(TRACK_ITEM);
  for (let plate = 0; plate < RAISED_RUN_PLATES; plate++) await editor.press("PageUp");
  await editor.dragTrack({ x: -RAISED_RUN_END_LDU, z: 0 }, { x: RAISED_RUN_END_LDU, z: 0 });
  await expect.poll(async () => (await editor.laidTrack()).length).toBeGreaterThan(0);
  await page.locator(".canvas-key summary").click();
  await expect(page.locator(".scale-bar")).toBeVisible();
  await expect(page.locator(".height-key")).toBeVisible();
  await expect(page.locator(".canvas-key li[data-cue='end-open']")).toBeVisible();
  const levels = page.getByRole("button", { name: "Levels" });
  await levels.scrollIntoViewIfNeeded();
  await expect(levels).toBeInViewport({ ratio: 1 });
  await expect(levels).toHaveAttribute("aria-expanded", "false");
  await expectOverlaysApart(page, viewport);
  const menu = page.locator(".toolstrip .menu-list");
  await levels.click();
  await expect(levels).toHaveAttribute("aria-expanded", "true");
  expect(await menu.evaluate(menuPlacement)).toEqual(MENU_IN_VIEW);
  await menu.locator(`[data-action="level-${RAISED_RUN_PLATES}"]`).click();
  await expect(menu).toHaveCount(0);
  await expect(levels).toHaveAttribute("aria-expanded", "false");
  await expect(levels).toContainText(`${RAISED_RUN_PLATES} plates`);
  await expectOverlaysApart(page, viewport);
  await levels.click();
  await expect(levels).toHaveAttribute("aria-expanded", "true");
  expect(await menu.evaluate(menuPlacement)).toEqual(MENU_IN_VIEW);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(levels).toHaveAttribute("aria-expanded", "false");
  await expectOverlaysApart(page, viewport);
}

async function expectLevelsInReachByTouch(page: Page, viewport: Viewport): Promise<void> {
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  const levels = page.locator(".toolstrip").getByRole("button", { name: "Levels" });
  await levels.scrollIntoViewIfNeeded();
  await expect(levels).toBeInViewport({ ratio: 1 });
  await expect(levels).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(unreachableToolstripControls)).toEqual([]);
  await expectOverlaysApart(page, viewport);
  const menu = page.locator(".toolstrip .menu-list");
  for (const chosen of [RAISED_RUN_PLATES, 0] as const) {
    await levels.tap();
    await expect(levels).toHaveAttribute("aria-expanded", "true");
    expect(await menu.evaluate(menuPlacement)).toEqual(MENU_IN_VIEW);
    await menu.locator(`[data-action="level-${chosen}"]`).tap();
    await expect(menu).toHaveCount(0);
    await expect(levels).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(unreachableToolstripControls)).toEqual([]);
    await expectOverlaysApart(page, viewport);
  }
  await levels.tap();
  await expect(levels).toHaveAttribute("aria-expanded", "true");
  expect(await menu.evaluate(menuPlacement)).toEqual(MENU_IN_VIEW);
  await levels.tap();
  await expect(menu).toHaveCount(0);
  await expect(levels).toHaveAttribute("aria-expanded", "false");
}

async function expectTipsWholeByTab(page: Page): Promise<void> {
  const clipped: Record<string, ReadonlyArray<string>> = {};
  for (const mode of ["build", "play"] as const) {
    await chooseShellMode(page, mode);
    clipped[mode] = await toolTipsOffScreenByTab(page);
  }
  expect(clipped).toEqual({ build: [], play: [] });
}

async function expectCanvasKeyClear(page: Page, viewport: Viewport): Promise<void> {
  const key = page.locator(".canvas-key");
  await expect(key).toBeVisible();
  await expect(key.locator("[data-cue]")).not.toHaveCount(0);
  await expectOverlaysApart(page, viewport);
  await page.keyboard.press("p");
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await expect(page.locator(".scale-bar")).toBeVisible();
  await expect(key).toBeVisible();
  await expectOverlaysApart(page, viewport);
}

async function expectOverlaysApartInPlay(page: Page, viewport: Viewport): Promise<void> {
  await chooseShellMode(page, "play");
  await showDrawer(page, "toggle-side-drawer");
  const cab = page.locator("section.play-panel");
  await expect(cab).toBeVisible();
  await expect(page.locator(".library")).toBeHidden();
  await expect(cab).toHaveAttribute("data-play-status", "running");
  await expectOverlaysApart(page, viewport);
  await page.keyboard.press("]");
  await expect.poll(async () => Number(await cab.getAttribute("data-speed"))).toBeGreaterThan(0);
  await expectOverlaysApart(page, viewport);
}

async function expectToolstripInReach(page: Page): Promise<void> {
  const unreachable: Record<string, ReadonlyArray<string>> = {};
  for (const mode of SHELL_MODES) {
    await chooseShellMode(page, mode);
    await settle(page);
    unreachable[mode] = [
      ...(await page.evaluate(unreachableToolstripControls)),
      ...(await toolstripStopsClippedByTab(page)),
    ];
  }
  expect(unreachable).toEqual({ build: [], plan: [], play: [] });
}

async function expectOpenDrawersOverTheCanvasKey(page: Page, viewport: Viewport): Promise<void> {
  await expect(page.locator(".canvas-key")).toBeVisible();
  for (const toggle of ["toggle-library", "toggle-side-drawer"] as const) {
    await showDrawer(page, toggle);
    await expectOverlaysApart(page, viewport);
    await closeDrawers(page);
  }
}

function raisedNotice(page: Page): Locator {
  return page.getByRole("region", { name: "Notices" }).getByRole("alert");
}

async function raiseNotice(page: Page): Promise<void> {
  await page.locator("input.model-file-import").setInputFiles(UNDRAWN_FILE);
  await expect(raisedNotice(page)).toContainText(UNDRAWN_FILE.name);
}

async function dismissNotice(page: Page): Promise<void> {
  await raisedNotice(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByRole("region", { name: "Notices" })).toHaveCount(0);
}

async function expectNoticesAboveDrawers(page: Page, viewport: Viewport): Promise<void> {
  for (const [toggle, drawer] of [
    ["toggle-library", ".library"],
    ["toggle-side-drawer", ".side-panel"],
  ] as const) {
    await showDrawer(page, toggle);
    await settle(page);
    await raiseNotice(page);
    await settle(page);
    const placed = await page.evaluate(noticeOverDrawer, drawer);
    expect({
      painted: placed.painted,
      aboveDrawer: placed.noticeBottom <= placed.drawerTop,
    }).toEqual({
      painted: true,
      aboveDrawer: true,
    });
    await expectOverlaysApart(page, viewport);
    await dismissNotice(page);
    await closeDrawers(page);
  }
}

for (const pointer of POINTERS) {
  for (const viewport of pointer.viewports) {
    test.describe(`${viewport.width}×${viewport.height}, ${pointer.name} pointer`, () => {
      test.use({
        viewport: { width: viewport.width, height: viewport.height },
        hasTouch: pointer.hasTouch,
        actionTimeout: ACTION_TIMEOUT_MS,
      });

      test("in an empty world the overlays, menus and status bar keep apart, on screen and in reach, whichever tool or mode is on", async ({
        page,
      }) => {
        await openEditor(page);
        await expect(page.locator(".editor")).toHaveAttribute("data-layout", viewport.layout);
        if (viewport.layout === "narrow") {
          await test.step("a drawer toggle opened from the keyboard keeps its tip down while its drawer is open", () =>
            expectTipsDownWhileDrawersAreOpen(page));
          await test.step("every toolstrip button's tip is whole on screen when Tab reaches the button, in Build and Play", () =>
            expectTipsWholeByTab(page));
          await chooseShellMode(page, "build");
        }
        await test.step("the tool's status sits in the status bar, which keeps one height, and the hotbar floats a panel gap above it, centred between the columns, whether selecting, holding a part or laying track", () =>
          expectStatusInTheStatusBar(page));
        await backToSelecting(page, viewport);
        await test.step("the status bar fits its 24 px Credits and About links, so a wheel over them leaves it unscrolled", () =>
          expectStatusBarUnscrolledByTheWheel(page));
        await test.step("the open File, Annotate and Zoom menus each stay on screen without scrolling sideways, each label and key hint stays inside its row, and each last item scrolls into view inside its list", () =>
          expectMenusInView(page));
        for (const mode of MODES) {
          await test.step(`overlays never overlap or catch each other's clicks in ${mode} mode, library shown or folded, right column folded in the compact layout or opened as a drawer in the narrow one, and nothing covers the library's own header controls`, () =>
            expectOverlaysApartIn(page, viewport, mode));
          await backToSelecting(page, viewport);
        }
        await chooseShellMode(page, "build");
        if (viewport.layout === "narrow") {
          await test.step("the Find palette's Layers command opens the side drawer on the Layers panel", () =>
            expectLayersCommandToOpenTheLayersPanel(page));
          await closeDrawers(page);
        }
        await test.step("without CSS anchor positioning, the open Annotate and Zoom menus each sit over their button's span and stay on screen, each label and key hint inside its row", () =>
          expectMenusOverTheirButtonsWithoutAnchors(page));
      });

      test("a refused hover's hint and chip, then the height key over a raised run, stay in their boxes, on screen and clear of every overlay", async ({
        page,
      }) => {
        const editor = await EditorPage.open(page);
        await test.step("a refused hover's long tool hint, the placement chip and the mode switch held by Alt stay inside their boxes and on screen", () =>
          expectRefusedHoverInItsBoxes(page, viewport, editor));
        await editor.escape();
        await editor.undo();
        expect(await editor.poses()).toEqual([]);
        await test.step("the track height key, the Levels menu open and closed, and the canvas key naming a raised run's open ends keep clear of each other and of the scale bar in the 2D plan", () =>
          expectHeightKeyAndLevelsClear(page, viewport, editor));
        if (viewport.layout !== "narrow") return;
        await editor.escape();
        await page.locator(".canvas-key summary").click();
        await chooseShellMode(page, "plan");
        await test.step("in the 2D plan over a raised run, the Levels menu stays reachable open and closed and its list stays on screen", () =>
          expectLevelsInReachByTouch(page, viewport));
      });

      test("on Station Street the canvas key, the notices and Play's controls keep clear of every other overlay", async ({
        page,
      }) => {
        await openEditor(page, "station-street");
        const notices = page.getByRole("region", { name: "Notices" });
        await expect(notices.getByRole("status")).toContainText(OPENED_NOTICE);
        await test.step("the canvas key that names Station Street's edge marks keeps clear of every overlay in 3D, and of the scale bar in the 2D plan", () =>
          expectCanvasKeyClear(page, viewport));
        await page.keyboard.press("p");
        await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "orbit");
        await raiseNotice(page);
        await test.step("overlays never overlap or catch each other's clicks in Play, with the Station Street trains standing and while the cab drives one, with the library folded away and a notice up", () =>
          expectOverlaysApartInPlay(page, viewport));
        await dismissNotice(page);
        if (viewport.layout !== "narrow") return;
        await test.step("every toolstrip control scrolls into reach, so a tap at its centre lands on it, and comes fully into view when Tab reaches it, in Build, Plan and Play", () =>
          expectToolstripInReach(page));
        await chooseShellMode(page, "build");
        await closeDrawers(page);
        await test.step("an open drawer covers the canvas key with the rest of the canvas, so no overlay overlaps it", () =>
          expectOpenDrawersOverTheCanvasKey(page, viewport));
        await test.step("a notice shown while a drawer is open stays painted whole above the drawer's top edge and keeps announcing in the Notices region", () =>
          expectNoticesAboveDrawers(page, viewport));
      });

      test("the showcase view leaves only its own bar and the status bar over the layout, apart and on screen, in Build and while the train loop's train runs", async ({
        page,
      }) => {
        await openEditor(page, "train-loop");
        const editor = page.locator(".editor");
        await page.locator('.view-controls [data-action="toggle-showcase"]').click();
        await expect(editor).toHaveAttribute("data-showcase", "on");
        await expectOverlaysApart(page, viewport);
        await page.keyboard.press("Escape");
        await expect(editor).toHaveAttribute("data-showcase", "off");
        await chooseShellMode(page, "play");
        const cab = page.locator("section.play-panel");
        await expect(cab).toHaveAttribute("data-play-status", "running");
        await page.keyboard.press("]");
        await expect
          .poll(async () => Number(await cab.getAttribute("data-speed")))
          .toBeGreaterThan(0);
        await page.keyboard.press("h");
        await expect(editor).toHaveAttribute("data-showcase", "on");
        await expectOverlaysApart(page, viewport);
        await expect(cab).toHaveAttribute("data-play-status", "running");
      });

      if (viewport.layout === "narrow") {
        test("with a part held, the centre keeps a positive width, the tool HUD isn't squeezed, the hotbar hides no slot and the canvas key doesn't overflow, with the library and the side panel each open and closed", async ({
          page,
        }) => {
          await page.addInitScript(
            (stored) => localStorage.setItem("brr.hotbar", stored),
            JSON.stringify({
              version: 1,
              clock: 1,
              slots: [{ item: GREEN_BASEPLATE, pick: GREEN_BASEPLATE, lastUsed: 1, pinned: false }],
            }),
          );
          await openEditor(page, "station-street");
          await enterMode(page, "place");
          await expect(page.locator(".hotbar-dock .hotbar")).toBeVisible();
          await expect(page.locator(".canvas-key")).toBeVisible();
          const spills: Record<string, ReadonlyArray<string>> = {};
          for (const { name, open } of COLUMN_STATES) {
            await closeDrawers(page);
            for (const toggle of open) await showDrawer(page, toggle);
            await settle(page);
            spills[name] = await page.evaluate(centreSpills);
          }
          expect(spills).toEqual(Object.fromEntries(COLUMN_STATES.map(({ name }) => [name, []])));
        });
      }
    });
  }
}
