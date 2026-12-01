import { writeFile } from "node:fs/promises";
import { POSE16_IDENTITY, STUD_LDU } from "@brr/math";
import { expect, test } from "@playwright/test";
import {
  laidFrom,
  ldrawLine,
  repeated,
  userFileHeader,
  type TrackStep,
} from "./catalog-track-file.ts";
import { EditorPage, type PlanRow } from "./editor-page.ts";

const NINE_VOLT_STRAIGHT = "ldraw:74746";
const NINE_VOLT_CURVE = "ldraw:74747";
const PLASTIC_STRAIGHT = "ldraw:53401";
const PLASTIC_CURVE = "ldraw:53400";
const HALF_TURN_CURVES = 8;
const SIDE_STRAIGHTS = 2;
const PLACED_AT = { x: 0, z: 0 } as const;
const TABLE_FROM = { x: -1440, z: -1120 } as const;
const TABLE_TO = { x: 1440, z: 1120 } as const;
const ZOOMED_OUT = 900;
const RULE = "trackMixedPower";
const ROW_LABEL = "No mixed-power loops";
const CONTACT_COLOR = 494;
const OWN_COLOR = 16;

function along(piece: string): TrackStep {
  return [piece, 0, 1];
}

function oval(straight: string, curve: string): ReadonlyArray<TrackStep> {
  const side = repeated(along(straight), SIDE_STRAIGHTS);
  const end = repeated(along(curve), HALF_TURN_CURVES);
  return [...side, ...end, ...side, ...end];
}

function userLdr(name: string, steps: ReadonlyArray<TrackStep>): string {
  return [...userFileHeader(name), ...laidFrom(POSE16_IDENTITY, steps).map(ldrawLine), ""].join(
    "\n",
  );
}

function customStraight(name: string, railColor: number): ReadonlyArray<string> {
  return [
    `0 FILE ${name}`,
    `0 ${name}, a user's own straight of official 9V subparts`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
    "0 !LDRAW_ORG Unofficial_Part",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2865a.dat",
    `1 ${railColor} 0 0 -50.5 1 0 0 0 1 0 0 0 1 u9611.dat`,
    `1 ${railColor} 0 0 50.5 1 0 0 0 1 0 0 0 1 u9611.dat`,
    "0 NOFILE",
  ];
}

function customOvalMpd(name: string, straightFile: string, railColor: number): string {
  const steps = oval(NINE_VOLT_STRAIGHT, PLASTIC_CURVE);
  const pieces = laidFrom(POSE16_IDENTITY, steps, (piece) =>
    piece === NINE_VOLT_STRAIGHT ? straightFile : `${piece.replace("ldraw:", "")}.dat`,
  );
  return [
    `0 FILE ${name}`,
    ...userFileHeader(name),
    ...pieces.map(ldrawLine),
    "0 NOFILE",
    ...customStraight(straightFile, railColor),
    "",
  ].join("\n");
}

function ruled(rows: ReadonlyArray<PlanRow>, rule: string): ReadonlyArray<PlanRow> {
  return rows.filter((row) => row.rule === rule);
}

async function planTable(editor: EditorPage): Promise<void> {
  await editor.serveLdrawLibrary();
  await editor.zoom(ZOOMED_OUT);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
}

async function placed(
  editor: EditorPage,
  name: string,
  text: string,
): Promise<ReadonlyArray<PlanRow>> {
  const file = test.info().outputPath(name);
  await writeFile(file, text);
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  await editor.placeAt(outcome.item, PLACED_AT);
  await editor.escape();
  return editor.planRows();
}

async function placedInPlan(
  editor: EditorPage,
  name: string,
  text: string,
): Promise<ReadonlyArray<PlanRow>> {
  await planTable(editor);
  return placed(editor, name, text);
}

function modelLabel(name: string): string {
  return `${name} at stud ${PLACED_AT.x / STUD_LDU}, ${PLACED_AT.z / STUD_LDU}`;
}

test("a user's own loop of 9V curves and 6-wide plastic straights, joined exactly, is one mixed-power warning naming the model, shown in the plan and in its parts list", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const name = "my-mixed-loop.ldr";
  const rows = await placedInPlan(
    editor,
    name,
    userLdr(name, oval(PLASTIC_STRAIGHT, NINE_VOLT_CURVE)),
  );
  await editor.chooseMode("plan");
  const bom = page.getByRole("region", { name: "Parts list" });
  await bom.locator('input[value="plan"]').check();
  await bom.getByRole("button", { name: "Build parts list" }).click();
  const flag = bom.locator(`.plan-checks > li[data-check="${RULE}"]`);
  await expect(flag).toHaveCount(1);
  await flag.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("mixed-loop-parts-list.png") });

  const [warning] = ruled(rows, RULE);
  expect(ruled(rows, RULE)).toHaveLength(1);
  expect(warning?.severity).toBe("warning");
  expect(warning?.message).toMatch(
    new RegExp(
      `^Powered and unpowered rails in one loop through ${modelLabel(name)}, \\(-?\\d+ mm, -?\\d+ mm\\)$`,
      "u",
    ),
  );
  expect(ruled(rows, "trackOpenEnd")).toEqual([]);
  expect(ruled(rows, "trackJoin")).toEqual([]);
  expect(await flag.textContent()).toBe(`1 warning ${ROW_LABEL}${warning?.message ?? ""}`);
});

test("a user's own loop of 9V track alone isn't flagged", async ({ page }) => {
  const editor = await EditorPage.open(page);
  const name = "my-9v-loop.ldr";
  const rows = await placedInPlan(
    editor,
    name,
    userLdr(name, oval(NINE_VOLT_STRAIGHT, NINE_VOLT_CURVE)),
  );

  expect(ruled(rows, "trackOpenEnd")).toEqual([]);
  expect(ruled(rows, RULE)).toEqual([]);
});

test("a user's own open run of 9V and plastic track isn't a loop, so only its open ends are listed", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const name = "my-mixed-run.ldr";
  const run = [
    along(NINE_VOLT_STRAIGHT),
    along(PLASTIC_STRAIGHT),
    ...repeated(along(NINE_VOLT_CURVE), HALF_TURN_CURVES / 2),
    along(PLASTIC_STRAIGHT),
  ];
  const rows = await placedInPlan(editor, name, userLdr(name, run));

  expect(ruled(rows, "trackOpenEnd")).toHaveLength(2);
  expect(ruled(rows, "trackJoin")).toEqual([]);
  expect(ruled(rows, RULE)).toEqual([]);
});

test("a custom straight in a user's file whose rails are drawn in contact colour 494 counts as powered beside plastic curves, and the same straight with rails in its own colour doesn't", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const metal = "my-metal-railed-oval.mpd";
  const plain = "my-plain-railed-oval.mpd";
  const metalRows = await placedInPlan(
    editor,
    metal,
    customOvalMpd(metal, "my-metal-straight.dat", CONTACT_COLOR),
  );
  await editor.undo();
  const plainRows = await placed(
    editor,
    plain,
    customOvalMpd(plain, "my-plain-straight.dat", OWN_COLOR),
  );

  expect(ruled(metalRows, "trackOpenEnd")).toEqual([]);
  expect(ruled(metalRows, RULE).map(({ message }) => message)).toEqual([
    expect.stringMatching(
      new RegExp(`^Powered and unpowered rails in one loop through ${modelLabel(metal)}, `, "u"),
    ),
  ]);
  expect(ruled(plainRows, "trackOpenEnd")).toEqual([]);
  expect(ruled(plainRows, RULE)).toEqual([]);
});
