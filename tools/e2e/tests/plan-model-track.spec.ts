import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { writeStoredZip } from "@brr/storage/zip";
import { EditorPage, type PlanRow } from "./editor-page.ts";

const SEAM_LDU = 320;
const TABLE_HALF_DEPTH_LDU = 640;
const ROW_LDU = 400;
const STUD_LDU = 20;
const ACROSS_THE_SEAM = `between tables "Table 1" and "Table 2"; a seam must fall between placements.`;

const ONE_TOP = "If these tables are one fixed top, mark them as one top under Tables.";

function toward(first: string, second: string): string {
  return `Move ${first} toward "Table 1" or ${second} toward "Table 2". ${ONE_TOP}`;
}
const OUTLINE_RULES: ReadonlySet<string> = new Set(["trackSeam", "trackOffTable", "fit", "seam"]);

function outlineRows(rows: ReadonlyArray<PlanRow>): ReadonlyArray<string> {
  return rows
    .filter((row) => OUTLINE_RULES.has(row.rule))
    .map((row) => `${row.rule}: ${row.message}`);
}

function userFile(name: string, lines: ReadonlyArray<string>): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

const SIGNAL_BOX_PARTS: ReadonlyArray<string> = [
  "2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "16 160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "71 310 -24 -200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "71 310 -24 200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "71 -310 -24 -200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "71 -310 -24 200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "0 320 -14 -200 1 0 0 0 1 0 0 0 1 2780.dat",
  "0 320 -14 200 1 0 0 0 1 0 0 0 1 2780.dat",
  "4 0 -24 -180 1 0 0 0 1 0 0 0 1 3001.dat",
  "4 0 -48 -180 1 0 0 0 1 0 0 0 1 3001.dat",
  "72 0 -56 -180 1 0 0 0 1 0 0 0 1 3020.dat",
  "14 30 -64 -190 1 0 0 0 1 0 0 0 1 3024.dat",
];

function studioLine(line: string): string {
  const [colour, ...placement] = line.split(" ");
  return `11 ${colour} 3 False 0 ${placement.join(" ")}`;
}

function studioModule(name: string, parts: ReadonlyArray<string>): Uint8Array {
  const utf8 = new TextEncoder();
  const header = [
    `0 FILE ${name}`,
    `0 ${name}`,
    `0 Name:  ${name}`,
    "0 Author:  lug-layout e2e (a user's Studio file written at test time from official parts)",
    "0 CustomBrick",
    `0 NumOfBricks:  ${parts.length}`,
  ];
  const model = (lines: ReadonlyArray<string>) =>
    utf8.encode([...header, ...lines, "0 NOFILE", ""].join("\n"));
  return writeStoredZip([
    {
      name: ".info",
      bytes: utf8.encode(JSON.stringify({ version: "2.2.12_1", total_parts: parts.length })),
    },
    { name: "model.ldr", bytes: model(parts.map((line) => `1 ${line}`)) },
    { name: "modelv2.ldr", bytes: model(parts.map(studioLine)) },
    { name: "errorPartList.err", bytes: new Uint8Array(0) },
  ]);
}

function twoStraights(part: string): ReadonlyArray<string> {
  return [`1 16 -160 0 0 1 0 0 0 1 0 0 0 1 ${part}`, `1 16 160 0 0 1 0 0 0 1 0 0 0 1 ${part}`];
}

async function imported(editor: EditorPage, name: string, text: string): Promise<string> {
  const file = test.info().outputPath(name);
  await writeFile(file, text);
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  return outcome.item;
}

async function twoTables(page: Page): Promise<EditorPage> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(
    { x: -4 * SEAM_LDU, z: -TABLE_HALF_DEPTH_LDU },
    { x: SEAM_LDU, z: TABLE_HALF_DEPTH_LDU },
  );
  await editor.drawTable(
    { x: 5 * SEAM_LDU, z: TABLE_HALF_DEPTH_LDU },
    { x: SEAM_LDU, z: -TABLE_HALF_DEPTH_LDU },
  );
  return editor;
}

async function shot(page: Page, name: string): Promise<void> {
  await page.locator("details.layout-checks").scrollIntoViewIfNeeded();
  await page
    .locator(".plan-panel")
    .screenshot({ path: test.info().outputPath(`${name}-rows.png`) });
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test("a user's own track container is judged by its exact track outlines: a run whose end sits on the seam isn't across it, 9V or plastic, while one stud further east or with its body spanning the seam it is", async ({
  page,
}) => {
  const editor = await twoTables(page);
  const nineVolt = await imported(
    editor,
    "my-9V-run.ldr",
    userFile("my-9V-run.ldr", twoStraights("74746.dat")),
  );
  const plastic = await imported(
    editor,
    "my-plastic-run.ldr",
    userFile("my-plastic-run.ldr", twoStraights("53401.dat")),
  );
  await editor.placeAt(nineVolt, { x: STUD_LDU, z: 0 });
  await editor.placeAt(plastic, { x: STUD_LDU, z: -ROW_LDU });
  await editor.escape();
  const oneStudEast = await editor.planRows();
  await editor.undo();
  await editor.undo();
  await editor.placeAt(nineVolt, { x: 0, z: 0 });
  await editor.placeAt(plastic, { x: 0, z: -ROW_LDU });
  await editor.escape();
  const endsOnTheSeam = await editor.planRows();
  await shot(page, "carried-ends-on-the-seam");
  await editor.placeAt(nineVolt, { x: SEAM_LDU / 2, z: ROW_LDU });
  await editor.escape();
  const spanning = await editor.planRows();
  await shot(page, "carried-body-across-the-seam");
  const poses = await editor.poses();
  await editor.undo();
  const undone = await editor.planRows();
  await editor.redo();
  const redone = await editor.planRows();

  expect(poses.map(({ x, z }) => `${x}, ${z}`).toSorted()).toEqual(
    ["0, 0", `0, ${-ROW_LDU}`, `${SEAM_LDU / 2}, ${ROW_LDU}`].toSorted(),
  );
  const across = `trackSeam: Track carried by my-9V-run.ldr (on Table 1, 55.6 studs from the left and 48 studs from the back) stands across the seam ${ACROSS_THE_SEAM} ${toward("8 studs", "8")}`;
  const oneStudOver = toward("1 stud", "15 studs");
  expect(outlineRows(oneStudEast)).toEqual([
    `trackSeam: Track carried by my-9V-run.ldr (on Table 1, 48.6 studs from the left and 28 studs from the back) stands across the seam ${ACROSS_THE_SEAM} ${oneStudOver}`,
    `trackSeam: Track carried by my-plastic-run.ldr (on Table 1, 48.6 studs from the left and 8 studs from the back) stands across the seam ${ACROSS_THE_SEAM} ${oneStudOver}`,
  ]);
  expect(outlineRows(endsOnTheSeam)).toEqual([]);
  expect(outlineRows(spanning)).toEqual([across]);
  expect(outlineRows(undone)).toEqual([]);
  expect(outlineRows(redone)).toEqual([across]);
});

test("a wall standing in the cell a user's run's end joiner reaches into keeps its own footing: alone past the seam it isn't across it, one stud further east the run's body is, and with a wall past the other end the model is", async ({
  page,
}) => {
  const editor = await twoTables(page);
  const besideTheEnd = "1 4 330 -16 50 1 0 0 0 1 0 0 0 1 3005.dat";
  const oneWall = await imported(
    editor,
    "my-run-and-wall.ldr",
    userFile("my-run-and-wall.ldr", [...twoStraights("74746.dat"), besideTheEnd]),
  );
  const twoWalls = await imported(
    editor,
    "my-run-and-walls.ldr",
    userFile("my-run-and-walls.ldr", [
      ...twoStraights("74746.dat"),
      besideTheEnd,
      "1 4 -330 -16 -50 1 0 0 0 1 0 0 0 1 3005.dat",
    ]),
  );
  await editor.placeAt(oneWall, { x: STUD_LDU, z: 0 });
  await editor.escape();
  const oneWallRows = await editor.planRows();
  await shot(page, "carried-wall-beside-the-seam");
  await editor.undo();
  await editor.placeAt(oneWall, { x: 2 * STUD_LDU, z: 0 });
  await editor.escape();
  const oneStudEast = await editor.planRows();
  await editor.undo();
  await editor.placeAt(twoWalls, { x: 0, z: 0 });
  await editor.escape();
  const twoWallRows = await editor.planRows();
  await shot(page, "carried-walls-on-both-tables");

  expect((await editor.poses()).map(({ x, z }) => [x, z])).toEqual([[0, 0]]);
  expect(outlineRows(oneWallRows)).toEqual([]);
  expect(outlineRows(oneStudEast)).toEqual([
    `trackSeam: Track carried by my-run-and-wall.ldr (on Table 1, 48.6 studs from the left and 28 studs from the back) stands across the seam ${ACROSS_THE_SEAM} ${toward("1 stud", "15 studs")}`,
  ]);
  expect(outlineRows(twoWallRows)).toEqual([
    `seam: my-run-and-walls.ldr (on Table 1, 47 studs from the left and 28 studs from the back) stands across the seam ${ACROSS_THE_SEAM} Move it 1 stud toward "Table 1" or 33 studs toward "Table 2". ${ONE_TOP}`,
  ]);
});

test("a user's Studio module whose baseplate ends exactly on the seam stands on its baseplate alone, so the side pins reaching onto the next table don't put it across the seam; moved half a baseplate east its baseplate does", async ({
  page,
}) => {
  const editor = await twoTables(page);
  const file = test.info().outputPath("my-signal-box-module.io");
  await writeFile(file, studioModule("my-signal-box-module.io", SIGNAL_BOX_PARTS));
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");

  await editor.placeAt(outcome.item, { x: 0, z: 0 });
  await editor.escape();
  const onTheSeam = await editor.planRows();
  await shot(page, "module-baseplate-on-the-seam");
  await editor.undo();
  await editor.placeAt(outcome.item, { x: SEAM_LDU / 2, z: 0 });
  await editor.escape();
  const straddling = await editor.planRows();
  await shot(page, "module-baseplate-across-the-seam");

  expect(outlineRows(onTheSeam)).toEqual([]);
  expect(outlineRows(straddling).filter((row) => row.startsWith("seam: "))).toEqual([
    `seam: my-signal-box-module.io (on Table 1, 55.6 studs from the left and 16 studs from the back) stands across the seam ${ACROSS_THE_SEAM} Move it 8 studs toward "Table 1" or 24 toward "Table 2". ${ONE_TOP}`,
  ]);
});

const CORNER_RUN = userFile("my-corner-run.ldr", [
  "1 72 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 72 480 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 72 796.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 74747.dat",
  "1 72 1084.456 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 74747.dat",
  "1 72 1305.176 0 -355.544 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 74747.dat",
  "1 72 1424.628 0 -643.928 0.19509 0 0.980785 0 1 0 -0.980785 0 0.19509 74747.dat",
  "1 72 1440 0 -960 0 0 1 0 1 0 -1 0 0 74746.dat",
]);

test("a user's own corner run whose curve stands across the seam from the front row of tables onto the leg says no move of its run clears it and that a joint on the seam or one top would", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable({ x: -1000, z: -500 }, { x: 0, z: 0 });
  await editor.drawTable({ x: 0, z: -500 }, { x: 1000, z: 0 });
  await editor.drawTable({ x: 0, z: 0 }, { x: 1000, z: 500 });
  await editor.chooseMode("plan");
  const set = async (name: string, value: number) => {
    const field = page.locator(`.plan-panel input[name="${name}"]`).first();
    await field.fill(String(value));
    await field.press("Enter");
  };
  await set("room-width", 3000);
  await set("room-depth", 2000);
  await expect.poll(async () => (await editor.plans())[0]?.footprint.tables.length ?? 0).toBe(3);
  const tables = [
    [0, 0, 64, 56],
    [64, 0, 80, 56],
    [64, 56, 80, 48],
  ] as const;
  for (const [i, [x, z, w, d]] of tables.entries()) {
    await set(`plan-0-table-${i + 1}-x-studs`, x);
    await set(`plan-0-table-${i + 1}-z-studs`, z);
    await set(`plan-0-table-${i + 1}-width-studs`, w);
    await set(`plan-0-table-${i + 1}-depth-studs`, d);
  }
  await expect
    .poll(async () => (await editor.plans())[0]?.footprint.tables.map((table) => table.rect))
    .toEqual([
      { x: 0, z: 0, width: 512, depth: 448 },
      { x: 512, z: 0, width: 640, depth: 448 },
      { x: 512, z: 448, width: 640, depth: 384 },
    ]);
  await editor.chooseMode("build");
  await editor.zoom(600);
  const corner = await imported(editor, "my-corner-run.ldr", CORNER_RUN);
  await editor.placeAt(corner, { x: 1000, z: 700 });
  await editor.escape();
  const rows = outlineRows(await editor.planRows());
  await editor.chooseMode("plan");
  await shot(page, "corner-curve-across-the-seam");

  expect(rows.filter((row) => row.startsWith("trackSeam: "))).toEqual([
    `trackSeam: Track carried by my-corner-run.ldr (on Table 2, 11.6 studs from the left and 36.1 studs from the back) stands across the seam between tables "Table 2" and "Table 3"; a seam must fall between placements. No move that lands a joint on the seam keeps track on the tables. Replace the model or change its file so a joint sits on the seam. ${ONE_TOP}`,
  ]);
});

test("undoing and redoing a move of a user's own track module across a table seam keeps its two track pieces joined", async ({
  page,
}) => {
  const editor = await twoTables(page);
  await editor.chooseMode("plan");
  await editor.chooseMode("build");
  const module = await imported(
    editor,
    "my-track-module.ldr",
    userFile("my-track-module.ldr", twoStraights("74746.dat")),
  );
  await editor.placeAt(module, { x: SEAM_LDU / 2, z: 0 });
  await editor.escape();

  const expectJoined = async (x: number) => {
    expect((await editor.poses()).map((pose) => pose.x)).toEqual([x]);
    expect((await editor.trackEnds()).map((end) => end.xLdu)).toEqual([x - SEAM_LDU, x + SEAM_LDU]);
  };

  await expectJoined(SEAM_LDU / 2);
  await editor.select({ x: 0, z: 0 });
  await editor.press("ArrowRight");
  await editor.escape();
  await expectJoined(SEAM_LDU / 2 + STUD_LDU);
  for (let cycle = 0; cycle < 3; cycle++) {
    await editor.undo();
    await expectJoined(SEAM_LDU / 2);
    await editor.redo();
    await expectJoined(SEAM_LDU / 2 + STUD_LDU);
  }
  await editor.undo();
  await editor.undo();
  await expect.poll(async () => (await editor.poses()).length).toBe(0);
  expect(await editor.trackEnds()).toEqual([]);
});
