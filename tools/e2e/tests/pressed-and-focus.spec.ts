import { expect, test, type Locator, type Page } from "@playwright/test";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

interface Look {
  readonly outlineStyle: string;
  readonly outlineColor: string;
  readonly borderColor: string;
  readonly background: string;
  readonly color: string;
}

async function restingLookOf(button: Locator): Promise<Look> {
  return button.evaluate(async (node) => {
    await Promise.all(
      node.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
    );
    const style = getComputedStyle(node);
    return {
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      borderColor: style.borderTopColor,
      background: style.backgroundColor,
      color: style.color,
    };
  });
}

async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

test("after a key press leaves Play, the pressed Build shows the pressed style and the still-focused Play only a focus ring in neither of its colours", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const accent = await tokenColor(page, "--accent");
  const accentSoftStrong = await tokenColor(page, "--accent-soft-strong");
  const accentInk = await tokenColor(page, "--accent-ink");
  const build = page.locator('.mode-switch [data-action="build-mode"]');
  const play = page.locator('.mode-switch [data-action="play-mode"]');
  await play.click();
  await expect(play).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(0, 0);
  await editor.press("t");
  await expect(build).toHaveAttribute("aria-pressed", "true");
  await expect(play).toHaveAttribute("aria-pressed", "false");
  expect(await play.evaluate((node) => node.matches(":focus-visible"))).toBe(true);
  const pressed = await restingLookOf(build);
  const focused = await restingLookOf(play);

  expect(pressed).toMatchObject({ borderColor: accent, background: accentSoftStrong });
  expect(focused.outlineStyle).not.toBe("none");
  expect([accent, accentInk, pressed.borderColor, pressed.background]).not.toContain(
    focused.outlineColor,
  );
  expect(focused.background).not.toBe(pressed.background);
});

test("the library's held track system shows the pressed toggles' style and the other track system doesn't look more pressed", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const accent = await tokenColor(page, "--accent");
  const accentSoft = await tokenColor(page, "--accent-soft");
  const accentSoftStrong = await tokenColor(page, "--accent-soft-strong");
  const accentInk = await tokenColor(page, "--accent-ink");
  await editor.choose(TRACK_ITEM);
  await page.mouse.move(0, 0);
  const tracks = page.locator(".palette-primary");
  const held = tracks.and(page.locator(`[data-item="${TRACK_ITEM}"]`));
  const other = tracks.and(page.locator(`:not([data-item="${TRACK_ITEM}"])`)).first();
  await expect(held).toHaveAttribute("aria-pressed", "true");
  await expect(other).toHaveAttribute("aria-pressed", "false");
  const heldTrack = await restingLookOf(held);
  const otherTrack = await restingLookOf(other);

  expect(heldTrack).toMatchObject({
    borderColor: accent,
    background: accentSoft,
    color: accentInk,
  });
  expect([accent, accentSoft, accentSoftStrong]).not.toContain(otherTrack.background);
});
