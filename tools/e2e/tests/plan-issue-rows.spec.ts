import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { readWorldArchive, worldArchiveFiles } from "@brr/schema/world";
import { readZip, writeStoredZip } from "@brr/storage/zip";
import {
  EditorPage,
  TRACK_ITEM,
  chooseFromFileMenu,
  type LatticePoint,
  type PlanRow,
} from "./editor-page.ts";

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
const PLASTIC_RUN = "my-plastic-run.ldr";
const PLASTIC_RUN_AT: LatticePoint = { x: 0, z: 160 };
const GLOWING_WALL = "my-glowing-wall.ldr";
const GLOWING_WALL_AT: LatticePoint = { x: -560, z: 160 };
const GLOW_IN_DARK_OPAQUE = 21;
const SHORT_RUN_STRAIGHTS = 2;
const SHORT_RUN_START: LatticePoint = { x: RUN_START.x, z: -160 };
const SHORT_RUN_END: LatticePoint = {
  x: SHORT_RUN_START.x - SHORT_RUN_STRAIGHTS * STRAIGHT_LDU,
  z: SHORT_RUN_START.z,
};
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

function plasticRun(): string {
  return [
    "0 My plastic run",
    `0 Name: ${PLASTIC_RUN}`,
    "0 Author: lug-layout e2e (a user's track container written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
    "1 16 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
    "",
  ].join("\n");
}

function glowingWall(): string {
  return [
    "0 A wall with one brick in a colour LEGO never made it in",
    `0 Name: ${GLOWING_WALL}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    `1 ${GLOW_IN_DARK_OPAQUE} 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    "",
  ].join("\n");
}

interface CheckLine {
  readonly rule: string;
  readonly tally: string;
  readonly words: string;
  readonly rows: number;
}

async function checkLines(page: Page): Promise<ReadonlyArray<CheckLine>> {
  const quiet = page.locator(".layout-checks details.plan-quiet");
  if ((await quiet.count()) > 0 && (await quiet.getAttribute("open")) === null) {
    await quiet.locator("> summary").click();
  }
  return page.locator(".layout-checks .plan-checks > li[data-check]").evaluateAll((items) =>
    items.map((item) => {
      const tally = item.firstElementChild?.textContent ?? "";
      const line = item instanceof HTMLElement ? (item.innerText.split("\n")[0] ?? "") : "";
      return {
        rule: item.getAttribute("data-check") ?? "",
        tally,
        words: line.slice(tally.length).trim(),
        rows: item.querySelectorAll(":scope > .plan-issues > li").length,
      };
    }),
  );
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
    await page.locator(".layout-checks .plan-checks > li[data-check]").evaluateAll((rows) =>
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
  await editor.showPlanIssue("trackOpenEnd", new RegExp(`Open end of .*#${RUN_STRAIGHTS} `, "u"));
  const openEndRow = await shown(editor, LAST_PIECE_CENTRE);
  await page.screenshot({ path: test.info().outputPath("open-end.png") });

  expect(laid.pieces).toBe(RUN_STRAIGHTS);
  expect(ranks[0]).toBe(FAILING);
  expect(ranks).toEqual(ranks.toSorted((a, b) => a - b));
  expect(before).toEqual({ item: "", count: 0, framed: false });
  expect(shedRow).toEqual({ item: imported.item, count: 1, framed: true });
  expect(openEndRow).toEqual({ item: STRAIGHT_PIECE, count: 1, framed: true });
});

const IMPORTS = "imports/";
const TRACK_Z = 320;
const SHED_BESIDE: LatticePoint = { x: 640, z: 80 };
const TRACK_FROM: LatticePoint = { x: 1120, z: TRACK_Z };
const TRACK_TO: LatticePoint = { x: 160, z: TRACK_Z };
const YARD_FROM: LatticePoint = { x: 0, z: 0 };
const YARD_TO: LatticePoint = { x: 1280, z: 640 };

async function exportedWorld(page: Page): Promise<ReadonlyMap<string, Uint8Array>> {
  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, "export-world");
  const exported = test.info().outputPath("exported.brr.zip");
  await (await download).saveAs(exported);
  const zip = await readZip(new Uint8Array(await readFile(exported)));
  if (!zip.ok) throw new Error("the exported world isn't a zip");
  return zip.value;
}

function shedMovedBy(
  files: ReadonlyMap<string, Uint8Array>,
  shedRef: string,
  dz: number,
): ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }> {
  const texts = new Map(
    [...files]
      .filter(([name]) => !name.startsWith(IMPORTS))
      .map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
  );
  const archive = readWorldArchive(texts);
  if (!archive.ok) throw new Error("the exported world doesn't read back");
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) =>
      placement.ref === shedRef ? { ...placement, z: placement.z + dz } : placement,
    ),
  }));
  return [
    ...worldArchiveFiles({ ...archive.value, shards }).map(({ name, text }) => ({
      name,
      bytes: new TextEncoder().encode(text),
    })),
    ...[...files]
      .filter(([name]) => name.startsWith(IMPORTS))
      .map(([name, bytes]) => ({ name, bytes })),
  ];
}

async function openWorldFile(
  page: Page,
  name: string,
  files: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>,
): Promise<void> {
  const path = test.info().outputPath(name);
  await writeFile(path, writeStoredZip(files));
  const root = page.locator(".editor");
  const open = (await root.getAttribute("data-world")) ?? "";
  await page.locator('input[aria-label="Import a .brr.zip world"]').setInputFiles(path);
  await expect(root).not.toHaveAttribute("data-world", open);
}

function shedRows(rows: ReadonlyArray<PlanRow>): ReadonlyArray<PlanRow> {
  return rows.filter((row) => row.message.startsWith(SHED));
}

test("a world file in which a user's own shed stands on laid track lists it under No overlaps as an error, and the shed as standing on no bare table, while the same file with the shed beside the track lists neither", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  const file = test.info().outputPath(SHED);
  await writeFile(file, shed());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, SHED_BESIDE);
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack(TRACK_FROM, TRACK_TO);
  await editor.escape();
  await editor.escape();
  const files = await exportedWorld(page);

  await openWorldFile(
    page,
    "shed-on-the-track.brr.zip",
    shedMovedBy(files, imported.item, TRACK_Z - SHED_BESIDE.z),
  );
  await editor.drawTable(YARD_FROM, YARD_TO);
  const over = await editor.planRows();
  await page
    .locator(".plan-panel")
    .screenshot({ path: test.info().outputPath("shed-on-the-track.png") });
  await openWorldFile(page, "shed-beside-the-track.brr.zip", shedMovedBy(files, imported.item, 0));
  await editor.drawTable(YARD_FROM, YARD_TO);
  const beside = await editor.planRows();

  expect(shedRows(over)).toEqual([
    {
      rule: "unsupported",
      severity: "error",
      message: expect.stringMatching(
        /^my-shed\.ldr \(on Table 1, [\d.]+ studs? from the left and [\d.]+ studs? from the back\) isn't held: /u,
      ),
    },
    {
      rule: "overlap",
      severity: "error",
      message: expect.stringMatching(
        /^my-shed\.ldr \(on Table 1, [\d.]+ studs? from the left and [\d.]+ studs? from the back\) overlaps Train Track 9V Straight #\d\.$/u,
      ),
    },
  ]);
  expect(shedRows(beside)).toEqual([]);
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
  const rows = page.locator(".layout-checks .plan-checks button.plan-issue");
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
        current: document.querySelectorAll(
          '.layout-checks .plan-checks button.plan-issue[aria-current="true"]',
        ).length,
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

test("a plan check reads its passing words only while it has no issue rows, whichever run or model the rows name: a laid run with two open ends on the table, a user's own plastic run in Main Colour with two more, and a user's wall with a brick in a colour it was never produced in", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  const empty = await checkLines(page);
  const passingWords = new Map(empty.map((line) => [line.rule, line.words]));
  await editor.choose(TRACK_ITEM);
  const laid = await editor.dragTrack(SHORT_RUN_START, SHORT_RUN_END);
  await editor.escape();
  await editor.escape();
  const file = test.info().outputPath(PLASTIC_RUN);
  await writeFile(file, plasticRun());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, PLASTIC_RUN_AT);
  await editor.escape();
  const wallFile = test.info().outputPath(GLOWING_WALL);
  await writeFile(wallFile, glowingWall());
  const wall = await editor.importModel(wallFile);
  expect(wall.status, wall.text).toBe("placeable");
  await editor.placeAt(wall.item, GLOWING_WALL_AT);
  await editor.escape();
  const lines = await checkLines(page);
  const openEnds = page.locator('.layout-checks .plan-checks > li[data-check="trackOpenEnd"]');
  await openEnds.scrollIntoViewIfNeeded();
  await page
    .locator("details.layout-checks")
    .screenshot({ path: test.info().outputPath("open-ends-check.png") });
  const openEndRows = await openEnds.locator(":scope > .plan-issues .plan-issue").allInnerTexts();

  expect(laid.pieces).toBe(SHORT_RUN_STRAIGHTS);
  expect(empty.filter((line) => line.rows > 0)).toEqual([]);
  expect({
    line: lines.find((line) => line.rule === "trackOpenEnd"),
    plasticRunEnds: openEndRows.filter((row) => row.includes(`of ${PLASTIC_RUN}`)).length,
    laidRunEnds: openEndRows.filter((row) => row.includes("of Train Track 9V Straight")).length,
    realElements: lines.filter((line) => line.rule.startsWith("realElements")),
  }).toEqual({
    line: { rule: "trackOpenEnd", tally: "4 errors", words: "Open track ends", rows: 4 },
    plasticRunEnds: 2,
    laidRunEnds: 2,
    realElements: [
      {
        rule: "realElements",
        tally: "1 error",
        words: "Part and colour pairs never produced",
        rows: 1,
      },
      {
        rule: "realElementsUnverifiable",
        tally: "1 warning",
        words: "Part and colour pairs that can't be checked",
        rows: 1,
      },
    ],
  });
  expect(
    lines.filter((line) => (line.rows === 0) !== (line.words === passingWords.get(line.rule))),
  ).toEqual([]);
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
  const openEnds = page.locator('.layout-checks .plan-checks > li[data-check="trackOpenEnd"]');
  await openEnds.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("mixed-severity-rows.png") });
  const warnings = openEnds.locator('li[data-severity="warning"]');
  const errors = openEnds.locator('li[data-severity="error"]');
  const rows = { warnings: await warnings.count(), errors: await errors.count() };
  const said = {
    warnings: await warnings.getByRole("button", { name: /^Warning Dead-end siding of /u }).count(),
    errors: await errors.getByRole("button", { name: /^Error Open end of /u }).count(),
  };

  expect(rows.warnings * rows.errors).toBeGreaterThan(0);
  expect(said).toEqual(rows);
});
