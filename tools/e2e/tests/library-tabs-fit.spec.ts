import { expect, test, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const COMPACT_VIEWPORT = { width: 1280, height: 800 };
const LIBRARY_COLUMN_PX = 248;
const SEARCHES = ["plate", "brick", "32", "red"] as const;
const SIX_TABS = 6;
const STUB = "stub";
const MATCHES = /, (?:no matches|(?<count>[\d,]+) match(?:es)?)$/u;

interface TabView {
  readonly tab: string;
  readonly name: string;
  readonly selected: boolean;
  readonly shownCount: number | null;
  readonly dot: boolean;
  readonly overflows: boolean;
}

function tabViews(page: Page): Promise<ReadonlyArray<TabView>> {
  return page.locator(".palette-tabs > .palette-tab").evaluateAll((buttons) => {
    const row = buttons[0]?.parentElement?.getBoundingClientRect();
    return buttons.map((button) => {
      const box = button.getBoundingClientRect();
      const spills = [...button.children].some((child) => {
        const shown = child.getBoundingClientRect();
        return shown.width > 0 && (shown.left < box.left || shown.right > box.right);
      });
      const count = button.querySelector(".palette-tab-count")?.getAttribute("data-count");
      return {
        tab: button.getAttribute("data-filter") ?? "",
        name: button.getAttribute("title") ?? "",
        selected: button.getAttribute("aria-selected") === "true",
        shownCount: count === null || count === undefined ? null : Number(count),
        dot: button.querySelector(".palette-tab-dot") !== null,
        overflows:
          spills ||
          button.scrollWidth > button.clientWidth ||
          (row !== undefined && (box.left < row.left || box.right > row.right)),
      };
    });
  });
}

function addStubTab(page: Page): Promise<void> {
  return page.evaluate((stub) => {
    const tabs = [...document.querySelectorAll<HTMLElement>(".palette-tabs > .palette-tab")];
    const unselected = tabs.filter((tab) => tab.getAttribute("aria-selected") !== "true");
    const widest = unselected.toSorted((a, b) => b.scrollWidth - a.scrollWidth)[0];
    const copy = widest?.cloneNode(true);
    if (!(copy instanceof HTMLElement)) throw new Error("no unselected tab to copy");
    copy.dataset["filter"] = stub;
    widest?.parentElement?.append(copy);
  }, STUB);
}

function removeStubTab(page: Page): Promise<void> {
  return page.evaluate((stub) => {
    document.querySelector(`.palette-tabs > [data-filter="${stub}"]`)?.remove();
  }, STUB);
}

function matchCount(name: string): number {
  const groups = MATCHES.exec(name)?.groups;
  if (groups === undefined) throw new Error(`"${name}" doesn't say how many matches`);
  return Number((groups["count"] ?? "0").replaceAll(",", ""));
}

test("at the compact 248 px column, the library's tabs fit with six tabs and with a seventh, the selected tab alone shows its count, every other tab with matches shows a dot, and each tab names its exact count", async ({
  page,
}) => {
  await page.setViewportSize(COMPACT_VIEWPORT);
  const editor = await EditorPage.open(page);
  await editor.escape();
  const search = page.locator(".palette-search");
  await search.fill("3811");
  const star = page.locator(".palette-results .palette-star").first();
  await star.hover();
  await star.click();
  expect(Math.round((await page.locator(".library").boundingBox())?.width ?? 0)).toBe(
    LIBRARY_COLUMN_PX,
  );

  for (const query of SEARCHES) {
    await removeStubTab(page);
    await search.fill(query);
    await expect(page.locator(".palette-more-sets")).toHaveAttribute("data-omr-status", "ready");
    const six = await tabViews(page);
    expect(six).toHaveLength(SIX_TABS);
    expect(
      six.filter((view) => view.overflows).map((view) => view.tab),
      query,
    ).toEqual([]);
    for (const view of six) {
      const count = matchCount(view.name);
      await expect(
        page.locator(`.palette-tabs > [data-filter="${view.tab}"]`),
      ).toHaveAccessibleName(view.name);
      expect({ tab: view.tab, shown: view.shownCount, dot: view.dot }, query).toEqual({
        tab: view.tab,
        shown: view.selected && count > 0 ? count : null,
        dot: !view.selected && count > 0,
      });
    }

    await addStubTab(page);
    const seven = await tabViews(page);
    expect(
      seven.filter((view) => view.overflows).map((view) => view.tab),
      query,
    ).toEqual([]);
  }
});
