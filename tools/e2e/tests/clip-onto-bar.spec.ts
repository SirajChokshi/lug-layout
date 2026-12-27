import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const ORIGIN = { x: 0, z: 0 };

interface Box {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

function model(name: string, lines: ReadonlyArray<string>): string {
  return [`0 ${name}`, `0 Name: ${name}.ldr`, "0 Author: clip-onto-bar spec", ...lines, ""].join(
    "\n",
  );
}

async function importText(name: string, lines: ReadonlyArray<string>): Promise<string> {
  const file = test.info().outputPath(`${name}.ldr`);
  await writeFile(file, model(name, lines));
  return file;
}

async function placedHost(
  page: Page,
  host: string,
  lines: ReadonlyArray<string>,
): Promise<{ editor: EditorPage; box: Box }> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const placed = await editor.importModel(await importText(host, lines));
  expect(placed.status, placed.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const box = (await editor.footprints()).find((footprint) => footprint.ref === placed.item)?.box;
  if (!box) throw new Error(`${host} was not placed`);
  return { editor, box };
}

for (const antenna of ["3957a", "3957b"]) {
  test(`a custom flag clips onto a custom antenna ${antenna} and a click places it there`, async ({
    page,
  }) => {
    const { editor, box } = await placedHost(page, "my-antenna", [
      "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3023.dat",
      `1 0 10 -8 0 1 0 0 0 1 0 0 0 1 ${antenna}.dat`,
    ]);
    const flag = await editor.importModel(
      await importText("my-flag", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 2335.dat"]),
    );
    expect(flag.status, flag.text).toBe("placeable");
    const at = await editor.screenOfPoint(
      (box.minX + box.maxX) / 2 + 4,
      box.minY + 40,
      (box.minZ + box.maxZ) / 2,
    );
    await page.mouse.move(at.sx, at.sy);
    await expect
      .poll(async () => {
        const hover = await editor.hoverPlacement();
        return hover?.settled ? { accepted: hover.accepted, joined: hover.joints > 0 } : null;
      })
      .toEqual({ accepted: true, joined: true });
    const before = (await editor.poses()).length;
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(async () => (await editor.poses()).length).toBe(before + 1);
    await expect(page.getByText("Placed my-flag.ldr").first()).toBeVisible();
  });
}

test("a custom flower held over a custom stem's tilted pegs is refused because it cannot seat exactly", async ({
  page,
}) => {
  const { editor, box } = await placedHost(page, "my-stem", [
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3023.dat",
    "1 2 0 -8 0 1 0 0 0 1 0 0 0 1 3741a.dat",
  ]);
  const flower = await editor.importModel(
    await importText("my-flower", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3742.dat"]),
  );
  expect(flower.status, flower.text).toBe("placeable");
  const cx = (box.minX + box.maxX) / 2;
  const cz = (box.minZ + box.maxZ) / 2;
  for (const [dx, dz] of [
    [14, 8],
    [-14, 8],
    [0, 0],
  ] as const) {
    const at = await editor.screenOfPoint(cx + dx, box.maxY - 4, cz + dz);
    await page.mouse.move(at.sx, at.sy);
    await expect(page.locator(".placement-chip")).toContainText("Cannot seat exactly with my-stem");
    expect((await editor.hoverPlacement())?.accepted).toBe(false);
  }
});
