import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const AA_TEXT = 4.5;
const WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

interface TabCount {
  readonly tab: string;
  readonly color: string;
  readonly opacity: number;
  readonly background: string;
}

function channels(color: string): number[] {
  return (color.match(/\d+(\.\d+)?/gu) ?? []).slice(0, 3).map(Number);
}

function luminance(rgb: ReadonlyArray<number>): number {
  return rgb.reduce((sum, channel, i) => {
    const s = channel / 255;
    const linear = s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * (WEIGHTS[i] ?? 0);
  }, 0);
}

function shownContrast({ color, opacity, background }: TabCount): number {
  const behind = channels(background);
  const shown = channels(color).map(
    (channel, i) => channel * opacity + (behind[i] ?? 0) * (1 - opacity),
  );
  const [light, dark] = [luminance(shown), luminance(behind)].toSorted((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

async function tabCounts(page: Page): Promise<ReadonlyArray<TabCount>> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".palette-tab")].flatMap((tab) => {
      const count = tab.querySelector<HTMLElement>(".palette-tab-count");
      if (!count) return [];
      let opacity = 1;
      for (
        let node: HTMLElement | null = count;
        node && node !== tab.parentElement;
        node = node.parentElement
      ) {
        opacity *= Number(getComputedStyle(node).opacity);
      }
      return [
        {
          tab: tab.dataset["filter"] ?? "",
          color: getComputedStyle(count).color,
          opacity,
          background: getComputedStyle(tab).backgroundColor,
        },
      ];
    }),
  );
}

test("every library tab's search count reads at AA contrast, selected or not", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.escape();
  await page.locator(".palette-search").fill("baseplate");
  await expect(page.locator(".palette-tabs .palette-tab-count").first()).toBeVisible();
  const unselected = await tabCounts(page);
  await page.locator('.palette-tab[data-filter="track"]').click();
  const selected = await tabCounts(page);

  const short = [...unselected, ...selected]
    .map((count) => ({ tab: count.tab, ratio: shownContrast(count) }))
    .filter(({ ratio }) => ratio < AA_TEXT);
  expect(unselected.length).toBeGreaterThan(1);
  expect(short).toEqual([]);
});
