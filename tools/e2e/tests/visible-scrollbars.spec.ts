import { expect, test } from "@playwright/test";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

test.use({
  viewport: { width: 1280, height: 720 },
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({ ...launchOptions, ignoreDefaultArgs: ["--hide-scrollbars"] });
    },
    { scope: "worker" },
  ],
});

test("every track system's name stays inside its button in the Draw track panel while scrollbars take up room beside it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.choose(TRACK_ITEM);
  const systems = page.getByRole("radiogroup", { name: "Draw with" }).getByRole("radio");
  await expect(systems.first()).toBeVisible();

  const names = await systems.evaluateAll((buttons) =>
    buttons.map((button) => {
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
          text.right <= box.right,
      };
    }),
  );

  expect(names.length).toBeGreaterThan(1);
  expect(names.filter(({ inside }) => !inside)).toEqual([]);
});
