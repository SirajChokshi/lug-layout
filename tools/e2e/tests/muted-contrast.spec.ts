import { expect, test, type Locator, type Page } from "@playwright/test";
import { startEmpty } from "./editor-page.ts";

const AA_TEXT = 4.5;
const READY_TIMEOUT_MS = 120_000;
const NEUTRAL_SPREAD = 8;
const WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

interface QuietText {
  readonly label: string;
  readonly text: string;
  readonly backdrop: string;
}

function luminance(color: string): number {
  const channels = (color.match(/\d+(\.\d+)?/gu) ?? []).slice(0, 3).map(Number);
  return channels.reduce((sum, channel, i) => {
    const s = channel / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * (WEIGHTS[i] ?? 0);
  }, 0);
}

function contrast({ text, backdrop }: QuietText): number {
  const [light, dark] = [luminance(text), luminance(backdrop)].toSorted((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

async function quietText(page: Page): Promise<ReadonlyArray<QuietText>> {
  return page.evaluate((spread) => {
    type Rgba = readonly [number, number, number, number];
    const NONE: Rgba = [0, 0, 0, 0];
    const paper: Rgba = [255, 255, 255, 1];
    const parse = (color: string): Rgba => {
      const values = (color.match(/\d+(\.\d+)?/gu) ?? []).map(Number);
      return values.length === 0
        ? NONE
        : [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 1];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => {
      const alpha = top[3] + bottom[3] * (1 - top[3]);
      if (alpha === 0) return NONE;
      const mix = (i: 0 | 1 | 2) =>
        (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha;
      return [mix(0), mix(1), mix(2), alpha];
    };
    const fade = (color: Rgba, opacity: number): Rgba => [
      color[0],
      color[1],
      color[2],
      color[3] * opacity,
    ];
    const css = (color: Rgba) => `rgb(${color.slice(0, 3).map(Math.round).join(", ")})`;
    const rows: QuietText[] = [];
    const add = (element: Element, kind: string, ink: Rgba) => {
      let text = ink;
      let backdrop: Rgba = NONE;
      let quiet =
        ink[3] < 1 || Math.max(ink[0], ink[1], ink[2]) - Math.min(ink[0], ink[1], ink[2]) <= spread;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const fill = parse(style.backgroundColor);
        const opacity = Number(style.opacity);
        text = fade(over(text, fill), opacity);
        backdrop = fade(over(backdrop, fill), opacity);
        quiet ||= opacity < 1;
      }
      if (!quiet) return;
      const label = `${typeof element.className === "string" && element.className ? element.className : element.tagName}${kind}`;
      rows.push({ label, text: css(over(text, paper)), backdrop: css(over(backdrop, paper)) });
    };
    for (const element of document.querySelectorAll("body *")) {
      const box = element.getBoundingClientRect();
      if (
        element instanceof SVGElement ||
        box.width === 0 ||
        box.height === 0 ||
        !element.checkVisibility({ visibilityProperty: true }) ||
        element.closest(
          ':disabled, [aria-disabled="true"], [data-unavailable="true"], .visually-hidden',
        ) !== null
      )
        continue;
      const style = getComputedStyle(element);
      const ownText = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
      );
      if (ownText && Number(style.opacity) > 0) add(element, "", parse(style.color));
      if (
        (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
        element.placeholder !== "" &&
        element.value === ""
      ) {
        const placeholder = getComputedStyle(element, "::placeholder");
        add(element, "::placeholder", fade(parse(placeholder.color), Number(placeholder.opacity)));
      }
    }
    return rows;
  }, NEUTRAL_SPREAD);
}

function short(rows: ReadonlyArray<QuietText>): ReadonlyArray<string> {
  return rows
    .filter((row) => contrast(row) < AA_TEXT)
    .map((row) => `${row.label} ${contrast(row).toFixed(2)} ${row.text} on ${row.backdrop}`);
}

async function settle(target: Locator): Promise<void> {
  await target.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

test("quiet editor text reads at 4.5:1 or more: the welcome card, the library, Find, a highlighted menu shortcut and the idle status detail", async ({
  page,
}) => {
  await page.goto("/?api=webgl2&state=1");
  await expect(page.locator(".welcome [data-starter]").first()).toBeVisible({
    timeout: READY_TIMEOUT_MS,
  });
  const welcome = await quietText(page);
  await startEmpty(page);
  const library = await quietText(page);

  const select = page.locator(".select-filter");
  if ((await select.getAttribute("open")) === null) await select.locator("> summary").click();
  await select.locator('[data-pick="track"]').click();
  const detail = page.locator(".tool-hud .tool-detail");
  await expect(detail).toBeVisible();
  await page.mouse.move(900, 500);
  const statusDetail = await quietText(page);

  await page.locator(".menubar .menu-button", { hasText: "Edit" }).click();
  const keyed = page.locator(".menu-list .menu-item:not(:disabled):has(.menu-item-keys)");
  await expect(keyed.first()).toBeVisible();
  await keyed.first().hover();
  await settle(keyed.first());
  const hovered = await quietText(page);
  await page.mouse.move(900, 500);
  await keyed.last().focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".menu-list .menu-item:focus-visible")).toHaveCount(1);
  await settle(keyed.last());
  const focused = await quietText(page);
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+k");
  await expect(page.locator(".cmdk-result-meta").first()).toBeVisible();
  const palette = await quietText(page);

  const states = { welcome, library, statusDetail, hovered, focused, palette };
  expect(Object.values(states).map((rows) => rows.length > 0)).toEqual([
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
  expect(statusDetail.some((row) => row.label.includes("tool-detail"))).toBe(true);
  expect(hovered.some((row) => row.label === "menu-item-keys")).toBe(true);
  expect(focused.some((row) => row.label === "menu-item-keys")).toBe(true);
  expect(
    Object.fromEntries(Object.entries(states).map(([name, rows]) => [name, short(rows)])),
  ).toEqual({ welcome: [], library: [], statusDetail: [], hovered: [], focused: [], palette: [] });
});
