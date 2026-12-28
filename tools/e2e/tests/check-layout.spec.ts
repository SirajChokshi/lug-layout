import { CHUNK_LDU, lduFromMm } from "@brr/math";
import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, chooseFromFileMenu, type PlanRegion } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const COTTAGE_FILE = "my-cottage.ldr";
const SHED_FILE = "my-shed.ldr";
const TABLE_GRID_LDU = 8 * STUD;
const PLATE_HALF_LDU = 16 * STUD;
const TRACK_Z_LDU = 2 * PLATE_HALF_LDU;
const STRAIGHT_LDU = 16 * STUD;

const USER_COTTAGE = [
  `0 ${COTTAGE_FILE}, a user's own cottage of official parts on a 6 x 8 plate`,
  `0 Name: ${COTTAGE_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 15 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -20 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "",
].join("\n");

const USER_SHED = [
  `0 ${SHED_FILE}, a user's own shed of official parts on a 6 x 6 plate`,
  `0 Name: ${SHED_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

const FLAT_UNDERSIDE_LINE = "1 2 0 16 0 1 0 0 0 -1 0 0 0 -1 3068b.dat\n";

interface Rect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

function tablesInWorld(plan: PlanRegion): ReadonlyArray<Rect> {
  const x0 = plan.originChunkX * CHUNK_LDU;
  const z0 = plan.originChunkZ * CHUNK_LDU;
  return plan.footprint.tables.map(({ rect }) => ({
    minX: x0 + lduFromMm(rect.x),
    minZ: z0 + lduFromMm(rect.z),
    maxX: x0 + lduFromMm(rect.x + rect.width),
    maxZ: z0 + lduFromMm(rect.z + rect.depth),
  }));
}

function gridDown(ldu: number): number {
  return Math.floor(ldu / TABLE_GRID_LDU) * TABLE_GRID_LDU;
}

function gridUp(ldu: number): number {
  return Math.ceil(ldu / TABLE_GRID_LDU) * TABLE_GRID_LDU;
}

function onGridAround(boxes: ReadonlyArray<Rect>): Rect {
  return {
    minX: gridDown(Math.min(...boxes.map((box) => box.minX))),
    minZ: gridDown(Math.min(...boxes.map((box) => box.minZ))),
    maxX: gridUp(Math.max(...boxes.map((box) => box.maxX))),
    maxZ: gridUp(Math.max(...boxes.map((box) => box.maxZ))),
  };
}

async function planOf(editor: EditorPage) {
  return {
    tables: (await editor.plans()).map(tablesInWorld),
    rows: await editor.planRows(),
  };
}

test("Check this layout plans what's laid, a user's own model over a baseplate edge and a straight beside it, on one table round it all on the 8-stud grid, the run's open ends move from warnings outside any plan into the plan's verdict, and the plan stays with its world", async ({
  page,
}) => {
  const cottageFile = test.info().outputPath(COTTAGE_FILE);
  await writeFile(cottageFile, USER_COTTAGE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(cottageFile);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(400);
  const panel = page.locator(".plan-panel");
  const check = panel.getByRole("button", { name: "Check this layout" });
  await editor.chooseMode("plan");
  await expect(check).toBeDisabled();

  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(cottage.item, { x: PLATE_HALF_LDU, z: 0 });
  await editor.press("t");
  await editor.dragTrack({ x: -STRAIGHT_LDU, z: TRACK_Z_LDU }, { x: STRAIGHT_LDU, z: TRACK_Z_LDU });
  await editor.escape();
  const laid = await editor.footprints();
  const plate = laid.find((entry) => entry.ref === BASEPLATE)?.box;
  const own = laid.find((entry) => entry.ref === cottage.item)?.box;
  expect(own && plate && own.maxX > plate.maxX, "the cottage hangs over the plate's edge").toBe(
    true,
  );
  await page.screenshot({ path: test.info().outputPath("laid-without-a-plan.png") });
  const checks = page.locator("details.layout-checks");
  await expect(checks.locator("[data-sandbox-warnings]")).toHaveAttribute(
    "data-sandbox-warnings",
    "2",
  );

  await check.click();
  await expect(checks.locator("[data-plan-check]")).toHaveAttribute("data-plan-verdict", "toFix");
  await expect(checks.locator("[data-sandbox-warnings]")).toHaveAttribute(
    "data-sandbox-warnings",
    "0",
  );
  await expect(checks.locator("[data-unmeasured]")).toHaveCount(0);
  await editor.saved();
  const checked = await planOf(editor);
  await page.screenshot({ path: test.info().outputPath("checked.png") });

  expect(checked.tables).toEqual([[onGridAround(laid.map((entry) => entry.box))]]);
  expect(checked.rows.map((row) => [row.rule, row.severity])).toEqual([
    ["trackOpenEnd", "error"],
    ["trackOpenEnd", "error"],
  ]);
  await expect(panel.locator(".plan-meta", { hasText: "in the sandbox" })).toContainText(
    `${laid.length} placements in this plan · 0 in the sandbox`,
  );

  const worldOne = await page.locator(".world-title").getAttribute("data-world-id");
  await chooseFromFileMenu(page, "new-world");
  const worlds = page.getByRole("dialog", { name: "Worlds" });
  await worlds.getByLabel("New world").fill("Elsewhere");
  await worlds.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".world-title-name")).toHaveText("Elsewhere");
  await expect(page.locator(".welcome")).toHaveCount(0);
  await expect(page.locator(".plan-glance")).toHaveText("");
  await expect(panel.locator('[data-action="draw-table"]')).toBeVisible();
  expect(await editor.plans()).toEqual([]);

  await chooseFromFileMenu(page, "open-world");
  await page
    .getByRole("dialog", { name: "Worlds" })
    .locator(`[data-world-row="${worldOne}"]`)
    .getByRole("button", { name: "Open" })
    .click();
  await expect(page.locator(".world-title-name")).not.toHaveText("Elsewhere");
  await expect.poll(() => planOf(editor)).toEqual(checked);
});

test("with no plan, the Checks row naming the selection is marked current and keeps the keyboard focus while nudges move what it names: a user's own cottage with a tile's flat face underneath, loose on a baseplate's studs, with their shed loose beside it", async ({
  page,
}) => {
  const cottageFile = test.info().outputPath(COTTAGE_FILE);
  const shedFile = test.info().outputPath(SHED_FILE);
  await writeFile(cottageFile, USER_COTTAGE + FLAT_UNDERSIDE_LINE);
  await writeFile(shedFile, USER_SHED + FLAT_UNDERSIDE_LINE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(cottageFile);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.escape();
  const shed = await editor.importModel(shedFile);
  expect(shed.status, shed.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(cottage.item, { x: 0, z: 0 });
  await editor.placeAt(shed.item, { x: 0, z: 8 * STUD });
  await editor.escape();
  const checks = page.locator("details.layout-checks");
  const rows = checks.locator("button.plan-issue");
  const cottageRow = rows.filter({ hasText: COTTAGE_FILE });
  await expect(checks.locator("[data-sandbox-warnings]")).toHaveAttribute(
    "data-sandbox-warnings",
    "2",
  );
  await expect(cottageRow).toContainText("isn't held");
  await expect(rows.filter({ hasText: SHED_FILE })).toContainText("isn't held");

  await page.keyboard.press("Shift");
  await cottageRow.focus();
  await page.keyboard.press("Enter");
  await expect(rows.and(page.locator('[aria-current="true"]'))).toHaveCount(1);
  const heldBy = async () =>
    page.evaluate((cottageName) => {
      const focused = document.activeElement;
      return {
        focusedCurrent: focused?.getAttribute("aria-current") ?? null,
        inChecks: focused?.closest("details.layout-checks") !== null,
        namesCottage: focused?.textContent?.includes(cottageName) ?? false,
        current: document.querySelectorAll(
          'details.layout-checks button.plan-issue[aria-current="true"]',
        ).length,
      };
    }, COTTAGE_FILE);
  const held = { focusedCurrent: "true", inChecks: true, namesCottage: true, current: 1 };
  await expect.poll(heldBy).toEqual(held);
  const selected = await heldBy();
  const selection = await editor.root.getAttribute("data-selection");
  const nudged = [];
  const cottagePosition = async () =>
    (await editor.poses()).find((pose) => pose.item === cottage.item);
  for (let press = 0; press < 3; press += 1) {
    const before = await cottagePosition();
    await editor.press("ArrowUp");
    await expect.poll(cottagePosition).not.toEqual(before);
    await expect.poll(heldBy).toEqual(held);
    nudged.push(await heldBy());
  }
  await page.screenshot({ path: test.info().outputPath("checks-row-current-after-nudges.png") });

  expect({ selection, selected, nudged }).toEqual({
    selection: cottage.item,
    selected: held,
    nudged: [held, held, held],
  });
});

test("Fit to models sizes a drawn table round the user's own cottage, shed and baseplate standing on it, on the 8-stud grid, leaves the table beside it alone and undoes in one step", async ({
  page,
}) => {
  const cottageFile = test.info().outputPath(COTTAGE_FILE);
  const shedFile = test.info().outputPath(SHED_FILE);
  await writeFile(cottageFile, USER_COTTAGE);
  await writeFile(shedFile, USER_SHED);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(cottageFile);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.escape();
  const shed = await editor.importModel(shedFile);
  expect(shed.status, shed.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(cottage.item, { x: PLATE_HALF_LDU, z: 0 });
  await editor.placeAt(shed.item, { x: 0, z: -PLATE_HALF_LDU });
  await editor.placeAt(shed.item, { x: -2 * TABLE_GRID_LDU - 2 * PLATE_HALF_LDU, z: 0 });
  await editor.escape();
  const laid = await editor.footprints();
  await editor.chooseMode("plan");
  await editor.drawTable(
    { x: -PLATE_HALF_LDU - TABLE_GRID_LDU, z: -PLATE_HALF_LDU - 3 * TABLE_GRID_LDU },
    { x: PLATE_HALF_LDU, z: PLATE_HALF_LDU + 2 * TABLE_GRID_LDU },
  );
  await editor.drawTable(
    { x: -3 * PLATE_HALF_LDU - 3 * TABLE_GRID_LDU, z: -PLATE_HALF_LDU - 3 * TABLE_GRID_LDU },
    { x: -PLATE_HALF_LDU - TABLE_GRID_LDU, z: PLATE_HALF_LDU + 2 * TABLE_GRID_LDU },
  );
  await editor.saved();
  const drawn = await planOf(editor);
  const row = page.locator(".plan-panel [data-table]").first();
  const fit = row.locator('[data-action="fit-table"]');
  await expect(fit).toBeEnabled();
  await fit.click();
  await editor.saved();
  const fitted = await planOf(editor);
  await expect(fit).toBeDisabled();
  await editor.press("Control+z");
  await editor.saved();
  const undone = await planOf(editor);
  const [before, beside] = drawn.tables[0] ?? [];
  const onTable = laid
    .map((entry) => entry.box)
    .filter((box) => before !== undefined && box.maxX > before.minX && box.minX < before.maxX);
  expect(onTable.length).toBe(3);
  expect({
    beside: fitted.tables[0]?.[1],
    first: fitted.tables[0]?.[0],
    undone,
    fitRows: fitted.rows.filter((issue) => issue.rule === "fit"),
  }).toEqual({
    beside,
    first: onGridAround(onTable),
    undone: drawn,
    fitRows: [],
  });
});
