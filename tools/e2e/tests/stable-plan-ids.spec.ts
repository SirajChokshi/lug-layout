import { expect, test, type Locator, type Page } from "@playwright/test";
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

const SIGNAL_BOX_AT = { x: 60_000, z: 0 };
const HALL_LDU = 30_000;
const SEAM_TABLE_LDU = 640;
const HALL_SHEET = "Hall sheet";
const YARD_SHEET = "Yard sheet";

interface ShownPlan {
  readonly active: string;
  readonly sheets: ReadonlyArray<string>;
  readonly sheet: string;
  readonly issues: ReadonlyArray<string>;
  readonly partsList: string | null;
}

function planPanel(page: Page): Locator {
  return page.locator(".plan-panel").first();
}

async function currentPartsList(page: Page): Promise<string | null> {
  const bom = page.getByRole("region", { name: "Parts list" });
  await expect(bom).toHaveAttribute("data-parts-list", "current");
  return bom.getAttribute("data-scope");
}

async function shownPlan(page: Page): Promise<ShownPlan> {
  const panel = planPanel(page);
  const choice = page
    .getByRole("region", { name: "Print sheets" })
    .locator("select[name=sheet-set]");
  const name = await panel
    .getByRole("combobox", { name: "Active plan" })
    .locator("option:checked")
    .textContent();
  const active = await panel.getAttribute("data-active-plan");
  return {
    active: `${name} · ${active}`,
    sheets: await choice.locator("option").allTextContents(),
    sheet: (await choice.locator("option:checked").textContent()) ?? "",
    issues: await page
      .locator(`.layout-checks [data-plan-check="${active}"]`)
      .getByRole("region", { name: / checks$/u })
      .locator(".plan-issue")
      .allTextContents(),
    partsList: await currentPartsList(page),
  };
}

async function viewPlan(page: Page, name: string): Promise<ShownPlan> {
  const choice = planPanel(page).getByRole("combobox", { name: "Active plan" });
  await choice.selectOption({ label: name });
  await expect(choice.locator("option:checked")).toHaveText(name);
  return shownPlan(page);
}

async function addSheet(page: Page, name: string): Promise<void> {
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill(name);
  await sheets.locator('select[name="sheet-paper"]').selectOption("a4");
}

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
  await editor.zoom(200);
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

test("with three plans and a user's own model selected across the third plan's seam, deleting the first plan, undoing, redoing and reloading keep the active plan, the selection and each plan's sheet sets, issue rows and live parts list on the right plan", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-signal-box.ldr");
  await writeFile(file, SIGNAL_BOX);
  const model = await editor.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await editor.goTo(SIGNAL_BOX_AT);
  await editor.placeAt(model.item, SIGNAL_BOX_AT);
  await editor.escape();
  await editor.chooseMode("plan");
  const panel = planPanel(page);
  if ((await panel.getAttribute("open")) === null) await panel.locator("> summary").click();
  for (const x of [0, HALL_LDU]) {
    await editor.goTo({ x, z: 0 });
    await panel.locator('[data-action="new-plan"]').click();
    await panel.locator('[data-action="add-table"]').click();
    if (x === 0) await addSheet(page, HALL_SHEET);
  }
  await editor.goTo(SIGNAL_BOX_AT);
  await panel.locator('[data-action="new-plan"]').click();
  const { x, z } = SIGNAL_BOX_AT;
  await editor.drawTable(
    { x: x - SEAM_TABLE_LDU, z: z - SEAM_TABLE_LDU },
    { x, z: z + SEAM_TABLE_LDU },
  );
  await editor.drawTable(
    { x: x + SEAM_TABLE_LDU, z: z + SEAM_TABLE_LDU },
    { x, z: z - SEAM_TABLE_LDU },
  );
  await editor.showPlanIssue("seam", "my-signal-box.ldr");
  await addSheet(page, YARD_SHEET);
  const bom = page.getByRole("region", { name: "Parts list" });
  await bom.locator('input[value="plan"]').check();
  await expect(bom.locator("dl")).toHaveCount(1);
  const selection = () => editor.root.getAttribute("data-selection");
  const made = { selection: await selection(), hall: await viewPlan(page, "Plan 1") };
  const yard = await viewPlan(page, "Plan 3");

  await viewPlan(page, "Plan 1");
  await panel.getByRole("button", { name: "Delete plan" }).click();
  const deleted = {
    active: (await shownPlan(page)).active,
    selection: await selection(),
    yard: await viewPlan(page, "Plan 3"),
    second: await viewPlan(page, "Plan 2"),
  };
  await editor.undo();
  const undone = {
    active: (await shownPlan(page)).active,
    selection: await selection(),
    hall: await viewPlan(page, "Plan 1"),
    yard: await viewPlan(page, "Plan 3"),
  };
  await editor.redo();
  const redone = {
    active: (await shownPlan(page)).active,
    selection: await selection(),
    yard: await viewPlan(page, "Plan 3"),
  };
  await editor.saved();
  await editor.reload();
  await editor.chooseMode("plan");
  const sheetSets = page.getByRole("region", { name: "Print sheets" }).locator("select");
  await expect(sheetSets.getByRole("option", { name: YARD_SHEET })).toHaveCount(1);
  const reloadedYard = await shownPlan(page);
  const reloaded = {
    active: reloadedYard.active,
    yard: reloadedYard.issues,
    yardSheets: reloadedYard.sheets,
    second: (await viewPlan(page, "Plan 2")).issues,
  };

  const second = {
    active: "Plan 2 · plan-0",
    sheets: ["Main plan", "Table setup sheets", "Table plan"],
    sheet: "Main plan",
    issues: [],
    partsList: "plan:plan-0",
  };
  expect(made.selection).toBe(model.item);
  expect(made.hall).toEqual({
    active: "Plan 1 · plan-0",
    sheets: ["Main plan", "Table setup sheets", "Table plan", HALL_SHEET],
    sheet: "Main plan",
    issues: [],
    partsList: "plan:plan-0",
  });
  expect(yard).toEqual({
    active: "Plan 3 · plan-2",
    sheets: ["Main plan", "Table setup sheets", "Table plan", YARD_SHEET],
    sheet: YARD_SHEET,
    issues: [expect.stringContaining("my-signal-box.ldr")],
    partsList: "plan:plan-2",
  });
  const yardShifted = { ...yard, active: "Plan 3 · plan-1", partsList: "plan:plan-1" };
  expect({ deleted, undone, redone, reloaded }).toEqual({
    deleted: { active: "Plan 2 · plan-0", selection: model.item, yard: yardShifted, second },
    undone: { active: "Plan 1 · plan-0", selection: model.item, hall: made.hall, yard },
    redone: { active: "Plan 2 · plan-0", selection: model.item, yard: yardShifted },
    reloaded: {
      active: "Plan 3 · plan-1",
      yard: yard.issues,
      yardSheets: yard.sheets,
      second: [],
    },
  });
});
