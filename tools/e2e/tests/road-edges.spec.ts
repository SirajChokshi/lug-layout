import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const SIX_STUD_STRAIGHT = "ldraw:44336p04@72";
const PRECISE_KEY = "a";
const SHOW_JOINS_KEY = "j";

function myCottage(): string {
  return [
    "0 A user's own cottage: two walls of 2 x 4 bricks on a 16 x 16 baseplate",
    "0 Name: my-cottage.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

test("a road plate held end-on to a user's own cottage says its road dead-ends there in amber, and once placed the Roads panel counts that edge flush and turns the table's edges off and on", async ({
  page,
}) => {
  const file = test.info().outputPath("my-cottage.ldr");
  await writeFile(file, myCottage());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(file);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(cottage.item, { x: 0, z: 0 });
  await editor.escape();

  await editor.choose(SIX_STUD_STRAIGHT);
  if ((await editor.placementModes()).mode !== "precise") await page.keyboard.press(PRECISE_KEY);
  await expect.poll(async () => (await editor.placementModes()).mode).toBe("precise");
  const endOn = await editor.aim(SIX_STUD_STRAIGHT, { x: 0, z: 480 });
  await expect(page.locator(".placement-chip")).toContainText(
    "Road or sidewalk dead-ends against my-cottage.ldr on 16 studs",
  );
  await expect(editor.root).toHaveAttribute("data-ghost", "warns");
  await page.mouse.click(endOn.sx, endOn.sy);
  await editor.escape();

  const roads = page.getByRole("region", { name: "Roads" });
  await expect(roads).toHaveAttribute("data-flush", "16");
  await expect(roads).toHaveAttribute("data-open", "24");
  const shown = roads.getByRole("checkbox", { name: /Show edges on the table/u });
  await expect(shown).toBeChecked();
  await shown.click();
  await expect(shown).not.toBeChecked();
  await page.locator("canvas.scene").hover();
  await editor.press(SHOW_JOINS_KEY);
  await expect(shown).toBeChecked();
  await page.screenshot({ path: test.info().outputPath("road-end-flush-against-my-cottage.png") });
});
