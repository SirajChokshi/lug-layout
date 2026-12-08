import { expect, test, type Page } from "@playwright/test";
import { startEmpty } from "./editor-page.ts";

const AA_TEXT = 4.5;
const READY_TIMEOUT_MS = 120_000;
const WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

interface MutedPair {
  readonly label: string;
  readonly color: string;
  readonly background: string;
}

function luminance(color: string): number {
  const channels = (color.match(/\d+(\.\d+)?/gu) ?? []).slice(0, 3).map(Number);
  return channels.reduce((sum, channel, i) => {
    const s = channel / 255;
    const linear = s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * (WEIGHTS[i] ?? 0);
  }, 0);
}

function contrast({ color, background }: MutedPair): number {
  const [light, dark] = [luminance(color), luminance(background)].toSorted((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

async function mutedText(page: Page): Promise<ReadonlyArray<MutedPair>> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--text-muted)";
    document.body.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    const pairs: MutedPair[] = [];
    for (const element of document.querySelectorAll("body *")) {
      if (getComputedStyle(element).color !== muted) continue;
      const ownText = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
      );
      const box = element.getBoundingClientRect();
      if (!ownText || box.width === 0 || box.height === 0) continue;
      let background = "rgb(255, 255, 255)";
      for (let node: Element | null = element; node; node = node.parentElement) {
        const fill = getComputedStyle(node).backgroundColor;
        if (fill !== "rgba(0, 0, 0, 0)" && fill !== "transparent") {
          background = fill;
          break;
        }
      }
      pairs.push({ label: String(element.className) || element.tagName, color: muted, background });
    }
    return pairs;
  });
}

function short(pairs: ReadonlyArray<MutedPair>): ReadonlyArray<string> {
  return pairs
    .filter((pair) => contrast(pair) < AA_TEXT)
    .map((pair) => `${pair.label} ${contrast(pair).toFixed(2)} on ${pair.background}`);
}

test("muted text reads at 4.5:1 or more wherever it shows: the welcome card, the library and a highlighted command palette result", async ({
  page,
}) => {
  await page.goto("/?api=webgl2&state=1");
  await expect(page.locator(".welcome [data-starter]").first()).toBeVisible({
    timeout: READY_TIMEOUT_MS,
  });
  const welcome = await mutedText(page);
  await startEmpty(page);
  const library = await mutedText(page);
  await page.keyboard.press("Control+k");
  await expect(page.locator(".cmdk-result-meta").first()).toBeVisible();
  const palette = await mutedText(page);

  expect([welcome, library, palette].map((pairs) => pairs.length > 0)).toEqual([true, true, true]);
  expect({ welcome: short(welcome), library: short(library), palette: short(palette) }).toEqual({
    welcome: [],
    library: [],
    palette: [],
  });
});
