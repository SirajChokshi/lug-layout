import { expect, test } from "@playwright/test";
import { chooseFromFileMenu, EditorPage, showDrawer, TRACK_ITEM } from "./editor-page.ts";

test.use({
  viewport: { width: 320, height: 568 },
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({ ...launchOptions, ignoreDefaultArgs: ["--hide-scrollbars"] });
    },
    { scope: "worker" },
  ],
});

test("every track system's name stays inside its button, and every button inside the Draw track panel, on a small screen with extra large text while scrollbars take up room beside it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await chooseFromFileMenu(page, "show-accessibility");
  await page.getByLabel("Interface text size").selectOption("extra-large");
  await page
    .getByRole("dialog", { name: "Accessibility" })
    .getByRole("button", { name: "Done" })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-text-size", "large");
  await editor.choose(TRACK_ITEM);
  await showDrawer(page, "toggle-side-drawer");
  const choice = page.locator(".track-brush-panel");
  await expect(choice.getByRole("radio").first()).toBeVisible();

  const names = await choice.evaluate((row) => {
    const edge = row.getBoundingClientRect().right;
    return [...row.querySelectorAll('[role="radio"]')].map((button) => {
      const contents = document.createRange();
      contents.selectNodeContents(button);
      const text = contents.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return {
        name: button.textContent,
        inside:
          text.top >= box.top &&
          text.bottom <= box.bottom &&
          text.left >= box.left &&
          text.right <= box.right &&
          box.right <= edge,
      };
    });
  });

  expect(names.length).toBeGreaterThan(1);
  expect(names.filter(({ inside }) => !inside)).toEqual([]);
});
