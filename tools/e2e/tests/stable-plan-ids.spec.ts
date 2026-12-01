import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type PlanFootprint } from "./editor-page.ts";

const SIGNAL_BOX = [
  "0 my-signal-box.ldr",
  "0 Name: my-signal-box.ldr",
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -20 0 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 72 -20 -32 0 1 0 0 0 1 0 0 0 1 3035.dat",
  "",
].join("\n");

function byRef(footprints: ReadonlyArray<PlanFootprint>): ReadonlyArray<PlanFootprint> {
  return footprints.toSorted((a, b) => a.ref.localeCompare(b.ref));
}

async function keyedOnPlanIds(page: Page, editor: EditorPage) {
  return {
    plans: await editor.plans(),
    rows: await editor.planRows(),
    footprints: byRef(await editor.footprints()),
    activePlan: await page.locator("[data-active-plan]").getAttribute("data-active-plan"),
    tableIds: await page
      .locator("[data-table-studs]")
      .evaluateAll((tables) => tables.map((table) => table.getAttribute("data-table-studs"))),
  };
}

test("a plan with two tables and a user's own model on them keeps its plan and table ids, and everything keyed on them, across a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-signal-box.ldr");
  await writeFile(file, SIGNAL_BOX);
  const model = await editor.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await editor.placeAt(model.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.chooseMode("plan");
  await editor.drawTable({ x: -640, z: -640 }, { x: 0, z: 640 });
  await editor.drawTable({ x: 640, z: 640 }, { x: 0, z: -640 });
  await editor.saved();
  const before = await keyedOnPlanIds(page, editor);

  await editor.reload();
  await expect.poll(async () => (await editor.plans()).length).toBe(1);
  const after = await keyedOnPlanIds(page, editor);

  expect(before.plans.flatMap((plan) => plan.footprint.tables)).toHaveLength(2);
  expect(before.footprints.map((footprint) => footprint.ref)).toContain(model.item);
  expect(after).toEqual(before);
});
