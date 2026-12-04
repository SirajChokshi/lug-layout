import { expect, test, type Page } from "@playwright/test";
import { EditorPage, startEmpty } from "./editor-page.ts";

const COMPACT = { width: 1024, height: 768 } as const;
const FOLDING_SECTIONS = [".world-menu", ".minimap"] as const;

interface CanvasSpan {
  readonly left: number;
  readonly right: number;
}

async function canvasAtMidHeight(page: Page): Promise<CanvasSpan> {
  return page.evaluate((): CanvasSpan => {
    const y = window.innerHeight / 2;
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

    expect((await canvasAtMidHeight(page)).right).toBe(COMPACT.width);

    await setSectionOpen(page, ".minimap", true);
    await expect(page.locator(".minimap canvas")).toBeVisible();
    expect((await canvasAtMidHeight(page)).right).toBeLessThan(COMPACT.width);
  });

  test("the right column folds to its dock button like the library, stays folded after a reload, and opens again from the same button", async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await setSectionOpen(page, ".world-menu", true);
    const open = await canvasAtMidHeight(page);
    expect(open.right).toBeLessThan(COMPACT.width);

    const dock = page.locator('[data-action="toggle-side-panel"]');
    await dock.click();
    await expect(dock).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".minimap")).toBeHidden();
    expect((await canvasAtMidHeight(page)).right).toBe(COMPACT.width);

    await editor.reload();
    await startEmpty(page);
    await expect(dock).toHaveAttribute("aria-expanded", "false");
    expect((await canvasAtMidHeight(page)).right).toBe(COMPACT.width);

    await dock.click();
    await expect(dock).toHaveAttribute("aria-expanded", "true");
    await setSectionOpen(page, ".world-menu", true);
    expect(await canvasAtMidHeight(page)).toEqual(open);
  });

  test("unfolding a section from its own name gives the right column its open width at once, before the page draws again", async ({
    page,
  }) => {
    await EditorPage.open(page);
    for (const section of FOLDING_SECTIONS) await setSectionOpen(page, section, false);
    const lefts = await page.evaluate(async () => {
      const column = document.querySelector(".side-panel");
      const name = document.querySelector(".side-panel .world-menu > summary");
      if (!(column instanceof HTMLElement) || !(name instanceof HTMLElement)) {
        throw new Error("no right column or World heading");
      }
      name.click();
      const atOnce = column.getBoundingClientRect().left;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { atOnce, settled: column.getBoundingClientRect().left };
    });

    expect(lefts.atOnce).toBe(lefts.settled);
    expect(lefts.settled).toBeLessThan(COMPACT.width);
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
});
