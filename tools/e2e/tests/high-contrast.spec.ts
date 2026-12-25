import { expect, test, type Locator, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const SEEN = 3;
const WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

function luminance(color: string): number {
  const channels = (color.match(/\d+(\.\d+)?/gu) ?? []).slice(0, 3).map(Number);
  return channels.reduce((sum, channel, i) => {
    const s = channel / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * (WEIGHTS[i] ?? 0);
  }, 0);
}

function contrast(ink: string, backdrop: string): number {
  const [light, dark] = [luminance(ink), luminance(backdrop)].toSorted((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

async function canvasColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "Canvas";
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  });
}

async function ringOf(control: Locator): Promise<string> {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return `${style.outlineStyle} ${style.outlineWidth}`;
  });
}

const fillOf = (control: Locator) =>
  control.evaluate((element) => getComputedStyle(element).backgroundColor);

test.describe("dark high contrast", () => {
  test.use({ contextOptions: { forcedColors: "active", colorScheme: "dark" } });

  test("every toolstrip icon can be told from the bar it sits on", async ({ page }) => {
    await EditorPage.open(page);
    const backdrop = await canvasColour(page);
    const inks = await page
      .locator(".toolstrip button .icon-ink")
      .evaluateAll((paths) => paths.map((path) => getComputedStyle(path).fill));

    expect(inks.length).toBeGreaterThan(10);
    expect(inks.filter((ink) => contrast(ink, backdrop) < SEEN)).toEqual([]);
  });

  test("a menu and a dialog keep an edge, and the menu item under the arrow keys stands out", async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await page.getByRole("button", { name: "File", exact: true }).click();
    const menu = page.getByRole("menu");
    await page.keyboard.press("ArrowDown");
    const items = menu.getByRole("menuitem");
    const focused = menu.locator(".menu-item:focus");
    await expect(focused).toHaveCount(1);
    const menuLook = {
      edge: await ringOf(menu),
      focusedFill: await fillOf(focused),
      restingFill: await fillOf(items.last()),
    };
    await editor.escape();
    await editor.press("?");

    expect(menuLook.edge).toBe("solid 1px");
    expect(contrast(menuLook.focusedFill, menuLook.restingFill)).toBeGreaterThanOrEqual(SEEN);
    expect(await ringOf(page.getByRole("dialog", { name: "Keyboard shortcuts" }))).toBe(
      "solid 1px",
    );
  });

  test("the focused library search and the result Enter would take both show a ring", async ({
    page,
  }) => {
    await EditorPage.open(page);
    const search = page.getByRole("searchbox", { name: "Search parts and sets" });
    await search.click();
    await page.keyboard.type("baseplate");
    const taken = page.locator('.palette-result[data-highlighted="true"]');
    await expect(taken).toHaveCount(1);

    expect({ search: await ringOf(search), taken: await ringOf(taken) }).toEqual({
      search: "solid 2px",
      taken: "solid 2px",
    });
  });
});
