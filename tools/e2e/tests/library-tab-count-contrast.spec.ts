import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";
import { channels, contrast } from "./contrast.ts";

const AA_TEXT = 4.5;

interface TabMark {
  readonly tab: string;
  readonly kind: "count" | "dot";
  readonly color: string;
  readonly opacity: number;
  readonly background: string;
}

const AA_NON_TEXT = 3;

function shownContrast({ color, opacity, background }: TabMark): number {
  const behind = channels(background);
  const shown = channels(color).map(
    (channel, i) => channel * opacity + (behind[i] ?? 0) * (1 - opacity),
  );
  return contrast(shown, behind);
}

async function tabMarks(page: Page): Promise<ReadonlyArray<TabMark>> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".palette-tabs > .palette-tab")].flatMap((tab) => {
      const count = tab.querySelector<HTMLElement>(".palette-tab-count");
      const dot = tab.querySelector<HTMLElement>(".palette-tab-dot");
      const mark = count ?? dot;
      if (!mark) return [];
      let opacity = 1;
      for (
        let node: HTMLElement | null = mark;
        node && node !== tab.parentElement;
        node = node.parentElement
      ) {
        opacity *= Number(getComputedStyle(node).opacity);
      }
      return [
        {
          tab: tab.dataset["filter"] ?? "",
          kind: count ? ("count" as const) : ("dot" as const),
          color: count ? getComputedStyle(count).color : getComputedStyle(mark).backgroundColor,
          opacity,
          background: getComputedStyle(tab).backgroundColor,
        },
      ];
    }),
  );
}

test("while searching, the selected library tab's count reads at AA contrast and every other tab's match dot at 3:1", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.escape();
  await page.locator(".palette-search").fill("brick");
  await expect(page.locator(".palette-tabs .palette-tab-dot").first()).toBeVisible();
  const onAll = await tabMarks(page);
  await page.locator(".palette-tabs .palette-tab:has(.palette-tab-dot)").first().click();
  const onAnother = await tabMarks(page);

  const marks = [...onAll, ...onAnother];
  const short = marks
    .map((mark) => ({ ...mark, ratio: shownContrast(mark) }))
    .filter(({ kind, ratio }) => ratio < (kind === "count" ? AA_TEXT : AA_NON_TEXT))
    .map(({ tab, kind, ratio }) => ({ tab, kind, ratio }));
  expect(marks.filter((mark) => mark.kind === "count")).toHaveLength(2);
  expect(marks.filter((mark) => mark.kind === "dot").length).toBeGreaterThan(1);
  expect(short).toEqual([]);
});
