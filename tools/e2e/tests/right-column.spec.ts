import { expect, test, type Page } from "@playwright/test";
import { EditorPage, startEmpty } from "./editor-page.ts";

const COMPACT = { width: 1024, height: 768 } as const;
const FOLDING_SECTIONS = [".world-menu", ".select-filter", ".minimap"] as const;
const FOLDED_HEADING = "details:not([open]), section:has(> details:only-child:not([open]))";

interface CanvasSpan {
  readonly left: number;
  readonly right: number;
}

interface ColumnAfterClick {
  readonly left: number;
  readonly unfolded: ReadonlyArray<string>;
}

async function canvasBelowFoldedStrip(page: Page): Promise<CanvasSpan> {
  return page.evaluate((): CanvasSpan => {
    const y =
      (document.querySelector(".library")?.getBoundingClientRect().bottom ?? window.innerHeight) -
      1;
    const reaching = (selector: string): DOMRect | null => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return rect.height > 0 && rect.top <= y && rect.bottom >= y ? rect : null;
    };
    return {
      left: reaching(".library")?.right ?? 0,
      right: reaching(".side-panel")?.left ?? window.innerWidth,
    };
  });
}

async function unfoldedInColumn(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate((folded) => {
    const shown = document.querySelectorAll(
      ".side-panel .shell-section:not([hidden]) > :not([hidden])",
    );
    return [...shown]
      .filter((element) => !element.matches(folded))
      .map((element) => element.classList[0] ?? element.tagName);
  }, FOLDED_HEADING);
}

async function setSectionOpen(page: Page, selector: string, open: boolean): Promise<void> {
  const section = page.locator(`.side-panel ${selector}`);
  if ((await section.evaluate((element) => (element as HTMLDetailsElement).open)) !== open) {
    await section.locator(":scope > summary").click();
  }
  await expect(section).toHaveJSProperty("open", open);
}

test.describe("in the compact layout", () => {
  test.use({ viewport: COMPACT });

  test("with every section in the right column folded, the column leaves the canvas the whole width beside the library, and unfolding a section from its own name brings the column back", async ({
    page,
  }) => {
    await EditorPage.open(page);
    for (const section of FOLDING_SECTIONS) await setSectionOpen(page, section, false);

    expect(await unfoldedInColumn(page)).toEqual([]);
    expect((await canvasBelowFoldedStrip(page)).right).toBe(COMPACT.width);

    await setSectionOpen(page, ".minimap", true);
    await expect(page.locator(".minimap canvas")).toBeVisible();
    expect((await canvasBelowFoldedStrip(page)).right).toBeLessThan(COMPACT.width);
  });

  test("the right column folds to its dock button like the library, stays folded after a reload, and opens again from the same button", async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await setSectionOpen(page, ".world-menu", true);
    const open = await canvasBelowFoldedStrip(page);
    expect(open.right).toBeLessThan(COMPACT.width);

    const dock = page.locator('[data-action="toggle-side-panel"]');
    await dock.click();
    await expect(dock).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".minimap")).toBeHidden();
    expect((await canvasBelowFoldedStrip(page)).right).toBe(COMPACT.width);

    await editor.reload();
    await startEmpty(page);
    await expect(dock).toHaveAttribute("aria-expanded", "false");
    expect((await canvasBelowFoldedStrip(page)).right).toBe(COMPACT.width);

    await dock.click();
    await expect(dock).toHaveAttribute("aria-expanded", "true");
    await setSectionOpen(page, ".world-menu", true);
    expect(await canvasBelowFoldedStrip(page)).toEqual(open);
  });

  test("with the right column folded, by its sections or by its dock button, the world's name stays in view, and opening World from it unfolds the column", async ({
    page,
  }) => {
    await EditorPage.open(page);
    const worldName = page.locator(".world-glance strong");
    const dock = page.locator('[data-action="toggle-side-panel"]');
    for (const section of FOLDING_SECTIONS) await setSectionOpen(page, section, false);
    await expect(worldName).toBeVisible();
    await expect(worldName).not.toBeEmpty();

    await dock.click();
    await expect(dock).toHaveAttribute("aria-expanded", "false");
    await expect(worldName).toBeVisible();
    await expect(worldName).not.toBeEmpty();

    await page.locator(".side-panel .world-menu > summary").click();
    await expect(dock).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".side-panel .world-menu")).toHaveJSProperty("open", true);
  });

  test("the column takes its open or folded width in the same task a section opens or folds, before any other script or frame runs", async ({
    page,
  }) => {
    await EditorPage.open(page);
    for (const section of FOLDING_SECTIONS) await setSectionOpen(page, section, false);

    const opened = await page.evaluate(clickWorldAndMeasureCanvas, FOLDED_HEADING);
    const folded = await page.evaluate(clickWorldAndMeasureCanvas, FOLDED_HEADING);

    expect(opened.left).toBeLessThan(COMPACT.width);
    expect(opened.unfolded).toEqual(["world-menu"]);
    expect(folded).toEqual({ left: COMPACT.width, unfolded: [] });
  });
});

function clickWorldAndMeasureCanvas(folded: string): ColumnAfterClick {
  document.querySelector<HTMLElement>(".side-panel .world-menu > summary")?.click();
  const y =
    (document.querySelector(".library")?.getBoundingClientRect().bottom ?? window.innerHeight) - 1;
  const rect = document.querySelector(".side-panel")?.getBoundingClientRect();
  const shown = document.querySelectorAll(
    ".side-panel .shell-section:not([hidden]) > :not([hidden])",
  );
  return {
    left:
      rect && rect.height > 0 && rect.top <= y && rect.bottom >= y ? rect.left : window.innerWidth,
    unfolded: [...shown]
      .filter((element) => !element.matches(folded))
      .map((element) => element.classList[0] ?? element.tagName),
  };
}
