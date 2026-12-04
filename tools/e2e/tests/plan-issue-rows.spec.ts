import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, TRACK_ITEM, type LatticePoint } from "./editor-page.ts";

const STRAIGHT_PIECE = "track-piece:ldraw:74746";
const STRAIGHT_LDU = 320;
const RUN_STRAIGHTS = 5;
const TABLE_FROM: LatticePoint = { x: -800, z: -320 };
const TABLE_TO: LatticePoint = { x: 640, z: 320 };
const RUN_START: LatticePoint = { x: 400, z: 0 };
const RUN_END: LatticePoint = { x: RUN_START.x - RUN_STRAIGHTS * STRAIGHT_LDU, z: 0 };
const LAST_PIECE_CENTRE: LatticePoint = { x: RUN_END.x + STRAIGHT_LDU / 2, z: 0 };
const SHED_AT: LatticePoint = { x: -1120, z: -480 };
const BEHIND_THE_VIEW: LatticePoint = { x: 0, z: -8000 };
const ZOOM_IN = 2400;
const SHED = "my-shed.ldr";
const FAILING = 0;
const WARNED = 1;
const PASSING = 2;
const PASSING_SIDING = "track-blueprint:passing-siding:ldraw:74746";
const SIDING_AT: LatticePoint = { x: -1280, z: -640 };
const SIDING_TABLE_FROM: LatticePoint = { x: -2560, z: -1600 };
const SIDING_TABLE_TO: LatticePoint = { x: 2560, z: 1600 };
const SIDING_RUN_START: LatticePoint = { x: -640, z: 960 };
const SIDING_RUN_END: LatticePoint = { x: 640, z: 960 };

function shed(): string {
  return [
    "0 My shed",
    `0 Name: ${SHED}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

function rankOf({ errors, warnings }: { readonly errors: number; readonly warnings: number }) {
  if (errors > 0) return FAILING;
  return warnings > 0 ? WARNED : PASSING;
}

async function shown(editor: EditorPage, centre: LatticePoint) {
  return {
    item: await editor.root.getAttribute("data-selection"),
    count: await editor.selectionCount(),
    framed: await editor.screenOf(centre).then(
      () => true,
      () => false,
    ),
  };
}

async function shedOffTheTableBesideARun(page: Page) {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  const file = test.info().outputPath(SHED);
  await writeFile(file, shed());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, SHED_AT);
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  const laid = await editor.dragTrack(RUN_START, RUN_END);
  await editor.escape();
  await editor.escape();
  return { editor, imported, laid };
}

test("each plan issue is a row under its rule, failing rules first, and clicking it selects the parts it names and frames them: a user's own model off the table and the open end of a run that runs off it", async ({
  page,
}) => {
  const { editor, imported, laid } = await shedOffTheTableBesideARun(page);
  const ranks = (
    await page.locator(".plan-checks > li[data-check]").evaluateAll((rows) =>
      rows.map((row) => ({
        errors: Number(row.getAttribute("data-check-errors")),
        warnings: Number(row.getAttribute("data-check-warnings")),
      })),
    )
  ).map(rankOf);

  await editor.goTo(BEHIND_THE_VIEW);
  await editor.zoom(-ZOOM_IN);
  const before = await shown(editor, SHED_AT);
  await editor.showPlanIssue("fit", SHED);
  const shedRow = await shown(editor, SHED_AT);
  await page.screenshot({ path: test.info().outputPath("own-model-off-the-table.png") });
  await editor.goTo(BEHIND_THE_VIEW);
  await editor.showPlanIssue("trackOpenEnd", new RegExp(`#${RUN_STRAIGHTS}$`, "u"));
  const openEndRow = await shown(editor, LAST_PIECE_CENTRE);
  await page.screenshot({ path: test.info().outputPath("open-end.png") });

  expect(laid.pieces).toBe(RUN_STRAIGHTS);
  expect(ranks[0]).toBe(FAILING);
  expect(ranks).toEqual(ranks.toSorted((a, b) => a - b));
  expect(before).toEqual({ item: "", count: 0, framed: false });
  expect(shedRow).toEqual({ item: imported.item, count: 1, framed: true });
  expect(openEndRow).toEqual({ item: STRAIGHT_PIECE, count: 1, framed: true });
});

async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

test("the issue row naming the selection is marked current, and keeps the keyboard focus while nudges move what it names", async ({
  page,
}) => {
  await shedOffTheTableBesideARun(page);
  const rows = page.locator(".plan-checks button.plan-issue");
  const shedRow = rows.filter({ hasText: SHED }).first();
  await page.keyboard.press("Shift");
  await shedRow.focus();
  await page.keyboard.press("Enter");
  const heldBy = async () =>
    page.evaluate((shedName) => {
      const focused = document.activeElement;
      const severity = focused?.querySelector(".plan-severity")?.textContent ?? "";
      return {
        focusedCurrent: focused?.getAttribute("aria-current") ?? null,
        namesShed: focused?.textContent?.startsWith(`${severity} ${shedName}`) ?? false,
        current: document.querySelectorAll('.plan-checks button.plan-issue[aria-current="true"]')
          .length,
      };
    }, SHED);
  await expect(rows.and(page.locator('[aria-current="true"]'))).toHaveCount(1);
  const selected = await heldBy();
  const nudged = [];
  for (let press = 0; press < 3; press += 1) {
    await page.keyboard.press("ArrowUp");
    await nextFrames(page);
    nudged.push(await heldBy());
  }
  const held = { focusedCurrent: "true", namesShed: true, current: 1 };

  expect({ selected, nudged }).toEqual({ selected: held, nudged: [held, held, held] });
});

test("a rule that holds both warnings and errors says which row is which in words, not by colour alone: a Passing siding's dead ends and the open ends of a separate run", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(900);
  await editor.drawTable(SIDING_TABLE_FROM, SIDING_TABLE_TO);
  await editor.placeAt(PASSING_SIDING, SIDING_AT);
  await editor.escape();
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack(SIDING_RUN_START, SIDING_RUN_END);
  await editor.escape();
  await editor.escape();
  const openEnds = page.locator('.plan-checks > li[data-check="trackOpenEnd"]');
  await openEnds.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("mixed-severity-rows.png") });
  const warnings = openEnds.locator('li[data-severity="warning"]');
  const errors = openEnds.locator('li[data-severity="error"]');
  const rows = { warnings: await warnings.count(), errors: await errors.count() };
  const said = {
    warnings: await warnings.getByRole("button", { name: /^Warning Dead-end siding at /u }).count(),
    errors: await errors.getByRole("button", { name: /^Error Open end at /u }).count(),
  };

  expect(rows.warnings * rows.errors).toBeGreaterThan(0);
  expect(said).toEqual(rows);
});
