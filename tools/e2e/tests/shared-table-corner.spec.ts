import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint, type PlanRect } from "./editor-page.ts";

const CRATE_FILE = "my-supply-crate.ldr";
const USER_CRATE = [
  `0 ${CRATE_FILE}, a user's own model of official parts`,
  `0 Name: ${CRATE_FILE}`,
  "0 Author: lug-layout e2e",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

const LEFT = 4160;
const BACK = 3200;
const WIDE = 1920;
const DEEP = 1280;
const STEP = 320;
const OUTSIDE = 40;
const MM_PER_LDU = 0.4;
const CENTRE: LatticePoint = { x: LEFT + WIDE, z: BACK + DEEP };

async function tablesOf(editor: EditorPage): Promise<ReadonlyArray<PlanRect>> {
  const [plan] = await editor.plans();
  return (plan?.footprint.tables ?? []).map((table) => table.rect);
}

function block(origin: PlanRect, seamX: number, seamZ: number): PlanRect[] {
  const [left, top] = [0, 0];
  const right = 2 * WIDE * MM_PER_LDU;
  const front = 2 * DEEP * MM_PER_LDU;
  const spansX = [
    [left, seamX],
    [seamX, right],
  ] as const;
  const spansZ = [
    [top, seamZ],
    [seamZ, front],
  ] as const;
  return spansZ.flatMap(([z0, z1]) =>
    spansX.map(([x0, x1]) => ({
      x: origin.x + x0,
      z: origin.z + z0,
      width: x1 - x0,
      depth: z1 - z0,
    })),
  );
}

async function rowsOf(editor: EditorPage) {
  return (await editor.planRows()).map(({ rule, message }) => ({ rule, message }));
}

test("dragging the corner four tables share moves every table edge through it together, and a seam moved under a user's own model is reported, then one undo and one redo take both back and bring both back", async ({
  page,
}) => {
  const crateFile = test.info().outputPath(CRATE_FILE);
  await writeFile(crateFile, USER_CRATE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const crate = await editor.importModel(crateFile);
  expect(crate.status, crate.text).toBe("placeable");
  await editor.escape();
  await editor.goTo(CENTRE);
  await editor.chooseMode("plan");
  await page.locator('[data-action="new-plan"]').click();
  const right = LEFT + 2 * WIDE;
  const front = BACK + 2 * DEEP;
  await editor.drawTable({ x: LEFT, z: BACK }, { x: CENTRE.x, z: CENTRE.z });
  await editor.drawTable({ x: right, z: BACK }, { x: CENTRE.x + OUTSIDE, z: CENTRE.z });
  await editor.drawTable({ x: LEFT, z: front }, { x: CENTRE.x, z: CENTRE.z + OUTSIDE });
  await editor.drawTable({ x: right, z: front }, { x: CENTRE.x + OUTSIDE, z: CENTRE.z + OUTSIDE });
  const [first] = await tablesOf(editor);
  if (!first) throw new Error("the first table wasn't drawn");
  const drawn = await tablesOf(editor);
  expect(drawn).toEqual(block(first, WIDE * MM_PER_LDU, DEEP * MM_PER_LDU));

  await editor.placeAt(crate.item, { x: CENTRE.x + STEP, z: BACK + DEEP / 2 });
  await editor.escape();
  await editor.saved();
  expect(await rowsOf(editor)).toEqual([]);
  await editor.press("b");
  await editor.dragFrom(
    { x: CENTRE.x + 20, z: CENTRE.z + 20 },
    { x: CENTRE.x + STEP + 20, z: CENTRE.z - STEP + 20 },
  );
  const resized = await tablesOf(editor);
  await page.screenshot({ path: test.info().outputPath("shared-corner-resized.png") });
  expect(resized).toEqual(block(first, (WIDE + STEP) * MM_PER_LDU, (DEEP - STEP) * MM_PER_LDU));
  const seamRow = {
    rule: "seam",
    message: expect.stringMatching(
      /my-supply-crate\.ldr \(on Table \d, [\d.]+ studs? from the left and [\d.]+ studs? from the back\) stands across the seam between tables "Table 1" and "Table 2"/u,
    ),
  };
  await expect.poll(() => rowsOf(editor)).toEqual([seamRow]);

  await editor.undo();
  await expect.poll(() => tablesOf(editor)).toEqual(drawn);
  await expect.poll(() => rowsOf(editor)).toEqual([]);

  await editor.redo();
  await expect.poll(() => tablesOf(editor)).toEqual(resized);
  await expect.poll(() => rowsOf(editor)).toEqual([seamRow]);
});
