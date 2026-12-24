import { writeFile } from "node:fs/promises";
import { composePose16, POSE16_IDENTITY } from "@brr/math";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type PlanRow } from "./editor-page.ts";
import { checksShot } from "./plan-checks.ts";
import {
  type TrackStep,
  connector,
  ldrawLine,
  repeated,
  laidFrom,
  userFile,
} from "./catalog-track-file.ts";

const STRAIGHT = "ldraw:74746";
const CURVE = "ldraw:74747";
const SWITCH = "ldraw:75541-f2";
const ENTRY = 0;
const STRAIGHT_EXIT = 1;
const ALONG: TrackStep = [STRAIGHT, 0, 1];
const TURNING_ON: TrackStep = [CURVE, 0, 1];
const TURNING_BACK: TrackStep = [CURVE, 1, 0];
const PLACED_AT = { x: 0, z: 0 } as const;
const TABLE_FROM = { x: -2080, z: -1280 } as const;
const TABLE_TO = { x: 2080, z: 1280 } as const;

const BALLOON_LOOP: ReadonlyArray<TrackStep> = [
  ALONG,
  ...repeated(TURNING_BACK, 3),
  ...repeated(TURNING_ON, 7),
  ALONG,
  ...repeated(TURNING_ON, 5),
  ...repeated(ALONG, 5),
];

function balloonFile(name: string): string {
  const legFrom = (end: number) => composePose16(POSE16_IDENTITY, connector(SWITCH, end));
  return userFile(
    name,
    [
      { piece: SWITCH, file: "75541-f2.dat", placement: POSE16_IDENTITY },
      ...laidFrom(legFrom(ENTRY), [ALONG]),
      ...laidFrom(legFrom(STRAIGHT_EXIT), BALLOON_LOOP),
    ].map(ldrawLine),
  );
}

function ruled(rows: ReadonlyArray<PlanRow>, rule: string): ReadonlyArray<PlanRow> {
  return rows.filter((row) => row.rule === rule);
}

test("a user's own balloon loop of 9V track is one reversing-loop error on the table it turns on, with its piece count, why it's an error and what clears it, while its stem's far end is the only open end; undo and redo take it away and back", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  const file = test.info().outputPath("my-balloon.ldr");
  await writeFile(file, balloonFile("my-balloon.ldr"));
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  await editor.placeAt(outcome.item, PLACED_AT);
  await editor.escape();
  const placed = await editor.planRows();
  await checksShot(page, "balloon-loop-error");
  const [pose] = await editor.poses();
  const [plan] = await editor.plans();
  const openEnds = await editor.trackEnds();
  await editor.undo();
  const undone = await editor.planRows();
  await editor.redo();
  const redone = await editor.planRows();

  if (!pose || !plan) throw new Error("the balloon wasn't placed in a plan");
  const reversing = {
    rule: "trackReversing",
    severity: "error",
    message: `Reversing loop on Table 1 (${BALLOON_LOOP.length + 1} pieces): it turns a train round, which shorts two-rail powered track · mark it isolated if it has an insulated section or auto-reverser`,
  };
  expect({ x: pose.x, z: pose.z }).toEqual(PLACED_AT);
  expect(openEnds).toHaveLength(1);
  expect(ruled(placed, "trackReversing")).toEqual([reversing]);
  expect(ruled(placed, "trackOpenEnd")).toHaveLength(1);
  expect(ruled(placed, "trackJoin")).toEqual([]);
  expect(ruled(undone, "trackReversing")).toEqual([]);
  expect(ruled(redone, "trackReversing")).toEqual([reversing]);
});

const SECOND_TABLE_FROM = { x: 2080, z: -1280 } as const;
const SECOND_TABLE_TO = { x: 6240, z: 1280 } as const;
const SECOND_PLACED_AT = { x: 4160, z: 0 } as const;

function reversingRow(page: Page) {
  return page.locator('.plan-checks > li[data-check="trackReversing"] .plan-issues > li');
}

async function reversingSeverities(editor: EditorPage): Promise<ReadonlyArray<string>> {
  return ruled(await editor.planRows(), "trackReversing").map((row) => row.severity);
}

test("my own balloon loop marked as isolated is a warning, so with its stem's end marked a dead end the plan has no error; the mark survives a reload, a second copy of the loop is still an error, and the first moved a stud is an error again with its mark left unmatched", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(1400);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  await editor.drawTable(SECOND_TABLE_TO, SECOND_TABLE_FROM);
  const file = test.info().outputPath("my-balloon.ldr");
  await writeFile(file, balloonFile("my-balloon.ldr"));
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  await editor.placeAt(outcome.item, PLACED_AT);
  await editor.escape();
  await editor.chooseMode("plan");
  const unmarked = await reversingSeverities(editor);
  await checksShot(page, "balloon-loop-unmarked");

  await reversingRow(page).locator('[data-action="mark-loop-isolated"]').click();
  await page
    .locator(
      '.plan-checks > li[data-check="trackOpenEnd"] .plan-issues [data-action="mark-end-dead-end"]',
    )
    .click();
  await editor.saved();
  const errors = page.locator('.plan-section[aria-label="Plan issues"] [data-plan-errors]');
  const isolated = {
    severities: await reversingSeverities(editor),
    errors: await errors.getAttribute("data-plan-errors"),
    marked: await reversingRow(page).locator(".plan-note").textContent(),
  };
  await checksShot(page, "balloon-loop-isolated");

  await editor.reload();
  await editor.chooseMode("plan");
  const reloaded = {
    severities: await reversingSeverities(editor),
    errors: await errors.getAttribute("data-plan-errors"),
  };

  await editor.placeAt(outcome.item, SECOND_PLACED_AT);
  await editor.escape();
  await editor.chooseMode("plan");
  const twoLoops = await reversingSeverities(editor);

  await reversingRow(page).filter({ hasText: "Marked as isolated" }).locator(".plan-issue").click();
  await editor.press("ArrowRight");
  await editor.escape();
  const moved = {
    severities: await reversingSeverities(editor),
    stale: await page.locator("[data-stale-loop]").count(),
  };
  await checksShot(page, "balloon-loop-moved");

  expect({ unmarked, isolated, reloaded, twoLoops, moved }).toEqual({
    unmarked: ["error"],
    isolated: { severities: ["warning"], errors: "0", marked: "Marked as isolated" },
    reloaded: { severities: ["warning"], errors: "0" },
    twoLoops: ["warning", "error"],
    moved: { severities: ["error", "error"], stale: 1 },
  });
});
