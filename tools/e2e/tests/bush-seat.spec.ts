import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const BED_TOP_PLATES = 5;
const BESIDE_BASE: LatticePoint = { x: 40, z: 0 };
const CLOSE_ZOOM = -200;

function userFile(name: string): string {
  return fileURLToPath(
    new URL(`../../../packages/test-fixtures/user-files/${name}`, import.meta.url),
  );
}

test("a builder's own bush seats on the bush base of a builder's own bed", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(CLOSE_ZOOM);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const bed = await editor.importModel(userFile("my-bush-bed.ldr"));
  expect(bed.status, bed.text).toBe("placeable");
  await editor.placeAt(bed.item, ORIGIN);
  await editor.escape();

  for (const file of ["my-bush.ldr", "my-old-bush.ldr"]) {
    const bush = await editor.importModel(userFile(file));
    expect(bush.status, bush.text).toBe("placeable");
    await editor.aim(bush.item, BESIDE_BASE);
    const beside = await editor.hoverIn("assist");
    expect(beside.placement?.pose.x, file).toBe(BESIDE_BASE.x);
    expect(beside.placement?.accepted, file).toBe(false);
    const point = await editor.aim(bush.item, ORIGIN);
    const hover = await editor.hoverIn("assist");
    expect(hover.placement?.accepted, file).toBe(true);
    expect(hover.placement?.pose.yPlates, file).toBe(BED_TOP_PLATES);
    expect(hover.placement?.joints, file).toBeGreaterThan(0);
    await page.mouse.click(point.sx, point.sy);
    await expect
      .poll(async () => (await editor.poses()).filter((pose) => pose.item === bush.item))
      .toEqual([{ item: bush.item, x: 0, z: 0, yPlates: BED_TOP_PLATES, rot: 0 }]);
    await editor.escape();
    await editor.press("Control+z");
  }
});
