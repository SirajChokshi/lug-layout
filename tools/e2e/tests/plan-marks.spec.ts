import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type LatticePoint, type PlanRow } from "./editor-page.ts";

const ONE_TOP = "If these tables are one fixed top, mark them as one top under Tables.";
const PASSING_SIDING = new URL(
  "../../../docs/verified-facts/scenes/oval-passing-siding-9v.ldr",
  import.meta.url,
);
const SIDING_STRAIGHT = "1 16 1440 0 -320 ";
const YARD_STRAIGHT: LatticePoint = { x: -160, z: 800 };

function milsFixture(name: string): string {
  return fileURLToPath(new URL(`../../../packages/test-fixtures/mils/${name}`, import.meta.url));
}

async function tablesAndRoom(
  editor: EditorPage,
  page: Page,
  zoom: number,
  tables: ReadonlyArray<readonly [LatticePoint, LatticePoint]>,
): Promise<void> {
  await editor.zoom(zoom);
  for (const [from, to] of tables) await editor.drawTable(from, to);
  await editor.chooseMode("plan");
  for (const [name, mm] of [
    ["room-width", "3000"],
    ["room-depth", "2000"],
  ] as const) {
    const field = page.locator(`.plan-panel input[name="${name}"]`).first();
    await field.fill(mm);
    await field.press("Enter");
  }
}

function tally(rows: ReadonlyArray<PlanRow>, rule: string): string {
  const matching = rows.filter((row) => row.rule === rule);
  const errors = matching.filter((row) => row.severity === "error").length;
  return `${errors} errors, ${matching.length - errors} warnings`;
}

function endRow(page: Page, mark: "continues" | "dead-end") {
  return page
    .locator(
      `.layout-checks .plan-checks > li[data-check="trackOpenEnd"] .plan-issues [data-action="mark-end-${mark}"]`,
    )
    .first();
}

async function shot(page: Page, name: string): Promise<void> {
  await page.locator("details.layout-checks").scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test("my MILS straight modules chained flush on two tables stand on them by their footing, end pins aside; their outer track ends, marked as continuing to the next module, are counted and not reported, and once a module is nudged a stud east its end is reported again and its baseplate overhangs", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await tablesAndRoom(editor, page, 900, [
    [
      { x: 160, z: 160 },
      { x: 800, z: 800 },
    ],
    [
      { x: 1440, z: 800 },
      { x: 800, z: 160 },
    ],
  ]);
  const module = await editor.importModel(milsFixture("my-mils-straight.ldr"));
  expect(module.status, module.text).toBe("placeable");
  await editor.placeAt(module.item, { x: 480, z: 480 });
  await editor.placeAt(module.item, { x: 1120, z: 480 });
  await expect
    .poll(async () => (await editor.footprints()).filter(({ ref }) => ref === module.item).length)
    .toBe(2);
  await editor.escape();
  const chained = await editor.planRows();
  await shot(page, "mils-chain-open-ends");

  await endRow(page, "continues").click();
  await endRow(page, "continues").click();
  await editor.saved();
  const marked = await editor.planRows();
  const counts = page.locator(".layout-checks .plan-marked-ends [data-ends-continue]");
  const markedCounts = [
    await counts.getAttribute("data-ends-continue"),
    await counts.getAttribute("data-dead-ends"),
  ];
  await shot(page, "mils-chain-ends-continue");

  expect(await editor.selectReady({ x: 1120, z: 480 }, module.item)).toBe(module.item);
  await editor.press("ArrowRight");
  await editor.escape();
  const nudged = await editor.planRows();
  const nudgedCount = await counts.getAttribute("data-ends-continue");
  const stale = await page
    .locator('.layout-checks .plan-marked-list li[data-stale="true"]')
    .count();
  await shot(page, "mils-chain-nudged");

  expect({
    chained: [tally(chained, "fit"), tally(chained, "trackOpenEnd")],
    marked: [tally(marked, "trackOpenEnd"), markedCounts],
    nudged: [
      tally(nudged, "trackOpenEnd"),
      nudgedCount,
      stale,
      nudged.filter((row) => row.rule === "fit").map((row) => row.message),
    ],
  }).toEqual({
    chained: ["0 errors, 0 warnings", "2 errors, 0 warnings"],
    marked: ["0 errors, 0 warnings", ["2", "0"]],
    nudged: [
      "3 errors, 0 warnings",
      "1",
      1,
      [
        `my-mils-straight.ldr (on Table 2, 0.6 studs from the left and 0 studs from the back), apart from the track it carries, overhangs the tables: where it stands on studs, it reaches 8 mm past the nearest table edge along x or z (Overhang limit 0 mm), with 2048 mm² of its footing off the table tops.`,
      ],
    ],
  });
});

test("my MILS corner module across the corner of an L of two butted tables stands across their seam, model and track, until that joint is marked as one top, while my MILS straight across a third table's real seam still does", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await tablesAndRoom(editor, page, 1400, [
    [
      { x: 160, z: 160 },
      { x: 1440, z: 2720 },
    ],
    [
      { x: 3360, z: 1440 },
      { x: 1440, z: 160 },
    ],
    [
      { x: 4640, z: 1440 },
      { x: 3360, z: 160 },
    ],
  ]);
  const corner = await editor.importModel(milsFixture("my-mils-corner.ldr"));
  expect(corner.status, corner.text).toBe("placeable");
  const straight = await editor.importModel(milsFixture("my-mils-straight.ldr"));
  expect(straight.status, straight.text).toBe("placeable");
  await editor.placeAt(corner.item, { x: 1440, z: 800 });
  await editor.placeAt(straight.item, { x: 3360, z: 800 });
  await editor.escape();
  const seamRows = async () =>
    (await editor.planRows())
      .filter((row) => row.rule === "seam" || row.rule === "trackSeam")
      .map((row) => `${row.rule}: ${row.message}`);
  const butted = await seamRows();
  await shot(page, "corner-butted");
  await page.locator('.plan-joints [data-joint="1-2"] input').check();
  await editor.saved();
  const oneTop = await seamRows();
  const seamCheck = page.locator('.layout-checks .plan-checks > li[data-check="seam"]');
  const seamErrors = await seamCheck.getAttribute("data-check-errors");
  await shot(page, "corner-one-top");
  await editor.undo();
  const undone = await seamRows();

  const straightAcross = `seam: my-mils-straight.ldr (on Table 2, 79.6 studs from the left and 16 studs from the back) stands across the seam between tables "Table 2" and "Table 3"; a seam must fall between placements. Move it 16 studs toward "Table 2" or 16 toward "Table 3". ${ONE_TOP}`;
  expect({ butted, oneTop, seamErrors, undone }).toEqual({
    butted: [
      `seam: my-mils-corner.ldr (on Table 1, 30.3 studs from the left and 0 studs from the back) stands across the seam between tables "Table 1" and "Table 2"; a seam must fall between placements. Move it 32 studs toward "Table 1" or 32 toward "Table 2". ${ONE_TOP}`,
      `trackSeam: Track carried by my-mils-corner.ldr (on Table 1, 30.3 studs from the left and 0 studs from the back) stands across the seam between tables "Table 1" and "Table 2"; a seam must fall between placements. Move 32 studs toward "Table 2". ${ONE_TOP}`,
      straightAcross,
    ],
    oneTop: [straightAcross],
    seamErrors: "1",
    undone: butted,
  });
});

test("the two dead-end sidings of my own yard, marked as dead ends by design, are counted and not reported; an unmarked one, one marked back to unmarked, and both once the yard moves a stud are reported again", async ({
  page,
}) => {
  const scene = await readFile(PASSING_SIDING, "utf8");
  const lines = scene
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("1 ") && !line.startsWith(SIDING_STRAIGHT));
  const file = test.info().outputPath("my-yard.ldr");
  await writeFile(
    file,
    [
      "0 My yard: an oval with a passing siding cut in two",
      "0 Name: my-yard.ldr",
      "0 Author: lug-layout e2e (a user's file written at test time from docs/verified-facts/scenes)",
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      ...lines,
      "",
    ].join("\n"),
  );
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(1400);
  await editor.drawTable({ x: -3200, z: -1600 }, { x: 3200, z: 1600 });
  await editor.chooseMode("plan");
  const yard = await editor.importModel(file);
  expect(yard.status, yard.text).toBe("placeable");
  await editor.placeAt(yard.item, { x: 0, z: 0 });
  await editor.escape();
  const laid = await editor.planRows();
  const counts = page.locator(".layout-checks .plan-marked-ends [data-dead-ends]");

  await endRow(page, "dead-end").click();
  await editor.saved();
  const oneMarked = [
    tally(await editor.planRows(), "trackOpenEnd"),
    await counts.getAttribute("data-dead-ends"),
  ];
  await endRow(page, "dead-end").click();
  await editor.saved();
  const bothMarked = [
    tally(await editor.planRows(), "trackOpenEnd"),
    await counts.getAttribute("data-dead-ends"),
  ];
  await shot(page, "yard-dead-ends-by-design");
  const marks = page.locator(".plan-marked-list li");
  await marks.first().locator('[data-action="mark-end-continues"]').click();
  const switched = [
    await counts.getAttribute("data-ends-continue"),
    await counts.getAttribute("data-dead-ends"),
  ];
  await marks.first().locator('[data-action="unmark-end"]').click();
  await editor.saved();
  const unmarked = [
    tally(await editor.planRows(), "trackOpenEnd"),
    await counts.getAttribute("data-dead-ends"),
  ];

  expect(await editor.select(YARD_STRAIGHT)).not.toBe("");
  await editor.press("ArrowDown");
  await editor.escape();
  const moved = await editor.planRows();
  await shot(page, "yard-moved");

  expect({
    laid: laid
      .filter((row) => row.rule === "trackOpenEnd")
      .map((row) => [row.severity, row.message]),
    oneMarked,
    bothMarked,
    switched,
    unmarked,
    moved: [tally(moved, "trackOpenEnd"), await counts.getAttribute("data-dead-ends")],
  }).toEqual({
    laid: [
      [
        "warning",
        "Dead-end siding of my-yard.ldr on Table 1, 160 studs from the left and 56 studs from the back",
      ],
      [
        "warning",
        "Dead-end siding of my-yard.ldr on Table 1, 176 studs from the left and 56 studs from the back",
      ],
    ],
    oneMarked: ["0 errors, 1 warnings", "1"],
    bothMarked: ["0 errors, 0 warnings", "2"],
    switched: ["1", "1"],
    unmarked: ["0 errors, 1 warnings", "1"],
    moved: ["0 errors, 2 warnings", "0"],
  });
});
