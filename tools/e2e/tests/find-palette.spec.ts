import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage } from "./editor-page.ts";

const MY_TERRAIN_MODULE = fileURLToPath(
  new URL("../../../packages/import/test-data/terrain-module.ldr", import.meta.url),
);
const KIND_SEPARATOR = " · ";

test("Ctrl K names a user's own imported file by the library's shelf for it, Your models, and an official set as a Set", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const mine = await editor.importModel(MY_TERRAIN_MODULE);
  expect(mine.status, mine.text).toBe("placeable");
  await editor.escape();

  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  const kindOf = async (query: string, title: string): Promise<string> => {
    await find.locator(".cmdk-input").fill(query);
    const result = find.locator(".cmdk-result", { hasText: title }).first();
    const meta = (await result.locator(".cmdk-result-meta").textContent()) ?? "";
    return meta.split(KIND_SEPARATOR)[0] ?? "";
  };

  expect({
    mine: await kindOf("terrain-module", "terrain-module.ldr"),
    set: await kindOf("Green Grocer", "10185-1 Green Grocer"),
  }).toEqual({ mine: "Your models", set: "Set" });
});
