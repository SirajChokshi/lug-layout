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
  await expect.poll(() => editor.selectionCount()).toBe(2);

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

test("imported single baseplates and old part numbers change colour, while an incomplete model keeps its colour", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  const colour = page.locator('[data-field="selection-colour"]');

  const incompleteFile = test.info().outputPath("incomplete-model.ldr");
  await writeFile(
    incompleteFile,
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat\n1 4 100 0 0 1 0 0 0 1 0 0 0 1 missing-submodel.ldr\n",
  );
  const incomplete = await editor.importModel(incompleteFile);
  expect(incomplete.status, incomplete.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  await editor.select(ORIGIN);
  await expect(page.locator(".selection-panel")).toContainText("incomplete-model.ldr");
  await expect(colour).toHaveCount(0);
  await editor.escape();
  await editor.undo();
  await expect.poll(async () => (await editor.poses()).length).toBe(0);

  const cases = [
    { name: "green-baseplate", line: "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat", to: 4 },
    { name: "brown-baseplate", line: "1 6 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat", to: 2 },
    { name: "old-plate", line: "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3023.dat", to: BLUE },
    { name: "old-brick", line: "1 0 0 0 0 1 0 0 0 1 0 0 0 1 2453.dat", to: 4 },
    { name: "old-slope", line: "1 0 0 0 0 1 0 0 0 1 0 0 0 1 4287.dat", to: 4 },
  ];
  for (const c of cases) {
    const file = test.info().outputPath(`${c.name}.ldr`);
    await writeFile(file, `${c.line}\n`);
    const imported = await editor.importModel(file);
    expect(imported.status, imported.text).toBe("placeable");
    await editor.clickAt(ORIGIN);
    await editor.escape();
    const placed = await editor.poses();
    expect(placed).toHaveLength(1);
    const before = placed[0];
    if (before === undefined) throw new Error(`${c.name} wasn't placed`);
    await editor.select({ x: before.x, z: before.z });
    await expect(colour).toBeEnabled();
    await colour.selectOption(String(c.to));
    await expect
      .poll(async () => (await editor.poses()).some((pose) => pose.item === before.item))
      .toBe(false);
    await expect(colour).toHaveValue(String(c.to));
    expect(
      (await editor.poses()).map(({ x, z, yPlates, rot }) => ({ x, z, yPlates, rot })),
    ).toEqual(placed.map(({ x, z, yPlates, rot }) => ({ x, z, yPlates, rot })));
    await editor.escape();
    await editor.undo();
    await editor.undo();
    await expect.poll(async () => (await editor.poses()).length).toBe(0);
  }
});
