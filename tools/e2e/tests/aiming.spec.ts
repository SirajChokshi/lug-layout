import { expect, test } from "@playwright/test";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const IN_PLAN: LatticePoint = { x: 800, z: 0 };

test("aims at a lattice point first thing after the 2D plan button, while the camera is still turning to the plan", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.choose(BASEPLATE);
  await page.getByRole("button", { name: "2D plan" }).click();
  await editor.placeAt(BASEPLATE, IN_PLAN);

  expect(await editor.poses()).toHaveLength(1);
});
