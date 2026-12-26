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
const MOVED = 2 * STEP;
const MM_PER_LDU = 0.4;

async function tablesOf(editor: EditorPage): Promise<ReadonlyArray<PlanRect>> {
  const [plan] = await editor.plans();
  return (plan?.footprint.tables ?? []).map((table) => table.rect);
}

async function standing(editor: EditorPage) {
  return {
    tables: (await tablesOf(editor)).map((rect) => rect.x),
    crates: (await editor.poses()).map((pose) => pose.x),
  };
}

test("dragging a table takes a user's own model standing on it along and leaves the one on the next table, one undo puts both back, and with the Plan panel's box unticked the table moves alone", async ({
  page,
}) => {
  const crateFile = test.info().outputPath(CRATE_FILE);
  await writeFile(crateFile, USER_CRATE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const crate = await editor.importModel(crateFile);
  expect(crate.status, crate.text).toBe("placeable");
  await editor.escape();
  const middle = BACK + DEEP / 2;
  await editor.goTo({ x: LEFT + WIDE, z: middle });
  await editor.chooseMode("plan");
  await page.locator('[data-action="new-plan"]').click();
  await editor.drawTable({ x: LEFT, z: BACK }, { x: LEFT + WIDE, z: BACK + DEEP });
  await editor.drawTable(
    { x: LEFT + 2 * WIDE, z: BACK },
    { x: LEFT + WIDE + OUTSIDE, z: BACK + DEEP },
  );
  await editor.placeAt(crate.item, { x: LEFT + STEP, z: middle });
  await editor.placeAt(crate.item, { x: LEFT + WIDE + STEP, z: middle });
  await editor.escape();
  await editor.saved();
  const drawn = await standing(editor);
  const [firstTable = 0, secondTable = 0] = drawn.tables;
  const [onFirst = 0, onSecond = 0] = drawn.crates;
  const grab: LatticePoint = { x: LEFT + WIDE / 2, z: middle + STEP };

  await editor.press("b");
  await editor.dragFrom(grab, { x: grab.x - MOVED, z: grab.z });
  const taken = {
    tables: [firstTable - MOVED * MM_PER_LDU, secondTable],
    crates: [onFirst - MOVED, onSecond],
  };
  await expect.poll(() => standing(editor)).toEqual(taken);
  await expect(page.locator(".tool-outcome")).toContainText("Moved 1 table and 1 model");
  await page.screenshot({ path: test.info().outputPath("table-took-its-model.png") });

  await editor.undo();
  await expect.poll(() => standing(editor)).toEqual(drawn);
  await editor.redo();
  await expect.poll(() => standing(editor)).toEqual(taken);

  await page.locator('input[name="tables-take-layout"]').uncheck();
  await editor.dragFrom({ x: grab.x - MOVED, z: grab.z }, { x: grab.x - 2 * MOVED, z: grab.z });
  await expect
    .poll(() => standing(editor))
    .toEqual({ ...taken, tables: [firstTable - 2 * MOVED * MM_PER_LDU, secondTable] });
});
