import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, byPosition, type LatticePoint } from "./editor-page.ts";
import { libraryPart } from "./library-part.ts";

const BASEPLATE = "ldraw:3811@2";
const BRICK = libraryPart("3001");
const RED = 4;
const BLUE = 1;
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const LEFT: LatticePoint = { x: -160, z: 0 };
const MIDDLE: LatticePoint = { x: 0, z: 0 };
const RIGHT: LatticePoint = { x: 160, z: 0 };
const MODEL: LatticePoint = { x: 0, z: 160 };

function written(poses: ReadonlyArray<object>): string[] {
  return poses.map((pose) => JSON.stringify(pose)).toSorted();
}

test("selected single parts and a baseplate change to produced colours in place, with undo, redo, parts list and reloading", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();

  const singleFile = test.info().outputPath("single-brick.ldr");
  await writeFile(singleFile, "1 14 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n");
  const single = await editor.importModel(singleFile);
  expect(single.status, single.text).toBe("placeable");
  await editor.clickAt(LEFT);
  await editor.escape();

  await editor.searchPalette("brick 2 x 4");
  const red = await editor.pickLibraryPart(BRICK, RED);
  expect(red.status, red.text).toBe("placeable");
  await editor.clickAt(MIDDLE);
  await editor.clickAt(RIGHT);
  await editor.escape();

  const modelFile = test.info().outputPath("two-brick-wall.ldr");
  await writeFile(
    modelFile,
    [
      "0 Two brick wall",
      "0 Name: two-brick-wall.ldr",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
  );
  const model = await editor.importModel(modelFile);
  expect(model.status, model.text).toBe("placeable");
  await editor.clickAt(MODEL);
  await editor.escape();

  const colour = page.locator('[data-field="selection-colour"]');
  await editor.select(MODEL);
  await expect(page.locator(".selection-panel")).toBeVisible();
  await expect(colour).toHaveCount(0);

  const original = (await editor.poses()).toSorted(byPosition);
  await editor.select(LEFT);
  await editor.shiftClickAt(MIDDLE);
  await expect.poll(() => editor.selectionCount()).toBe(2);
  await expect(colour).toBeEnabled();
  await expect(colour.locator("option:checked")).toHaveText("Several colours");
  const offered = await colour.locator("option").allTextContents();
  expect(offered).toContain("Blue");
  expect(offered).toContain("Red");

  await colour.selectOption(String(BLUE));
  await expect(colour.locator("option:checked")).toHaveText("Blue");
  await expect
    .poll(async () => (await editor.poses()).filter((pose) => pose.item === red.item).length)
    .toBe(1);
  const recoloured = (await editor.poses()).toSorted(byPosition);
  const changed = recoloured.filter((pose, index) => pose.item !== original[index]?.item);
  expect(changed).toHaveLength(2);
  expect(new Set(changed.map((pose) => pose.item)).size).toBe(1);
  expect(recoloured.map(({ x, z, yPlates, rot }) => ({ x, z, yPlates, rot }))).toEqual(
    original.map(({ x, z, yPlates, rot }) => ({ x, z, yPlates, rot })),
  );
  await expect.poll(() => editor.selectionCount()).toBe(2);

  await editor.undo();
  await expect.poll(async () => (await editor.poses()).toSorted(byPosition)).toEqual(original);
  await expect.poll(() => editor.selectionCount()).toBe(2);
  await editor.redo();
  await expect.poll(async () => (await editor.poses()).toSorted(byPosition)).toEqual(recoloured);

  await editor.select({ x: -240, z: -200 });
  await expect(colour.locator("option:checked")).toHaveText("Green");
  const baseplateColours = await colour.locator("option").allTextContents();
  const other = baseplateColours.find((name) => name !== "Green");
  if (other === undefined) throw new Error("the baseplate offers no other colour");
  await colour.selectOption({ label: other });
  await expect
    .poll(async () => (await editor.poses()).some((pose) => pose.item === BASEPLATE))
    .toBe(false);
  const final = (await editor.poses()).toSorted(byPosition);
  expect(final).toHaveLength(original.length);
  expect(final.some((pose) => pose.item.startsWith("ldraw:3811@"))).toBe(true);

  await editor.chooseMode("plan");
  await page.locator('input[name="bom-scope"][value="world"]').check();
  const parts = page.getByRole("region", { name: "Parts list" });
  await expect(parts).toHaveAttribute("data-parts-list", "current");
  await expect(parts).toContainText("Blue");
  await expect(parts).not.toContainText("Yellow");
  await expect(parts).toContainText(other);

  await editor.saved();
  await editor.reload();
  await expect.poll(async () => written(await editor.poses())).toEqual(written(final));
});
