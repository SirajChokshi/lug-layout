import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { EditorPage, newWorldFromFileMenu } from "./editor-page.ts";

const BOOTH = userFile("my-booth-with-extras.mpd");
const SIGN = userFile("my-sign.ldr");
const FLOWER_BED = userFile("my-flower-bed.ldr");
const FIGURES = userFile("my-figures-in-pieces.ldr");
const OWNED = "my-owned.csv";
const FX_CURVE = '.palette [data-item*="FxTrackR56"]';
const FX_BRICKS = "thirdparty-fxbricks";
const LIST_TIMEOUT_MS = 120_000;
const WANTED_ITEM = /<ITEM>([\s\S]*?)<\/ITEM>/gu;
const QUANTITY_COLUMN = 2;

function userFile(name: string): string {
  return fileURLToPath(
    new URL(`../../../packages/test-fixtures/user-files/${name}`, import.meta.url),
  );
}

function numbers(text: string): ReadonlyArray<number> {
  return [...text.matchAll(/\d[\d,]*/gu)].map(([found]) => Number(found.replaceAll(",", "")));
}

function quantitiesIn(rows: ReadonlyArray<string>): number {
  return rows.reduce((sum, line) => {
    const cells = line.split(",");
    return (cells[0] ?? "") === "" ? sum : sum + Number(cells[QUANTITY_COLUMN] ?? 0);
  }, 0);
}

function row(page: Page, label: string): Locator {
  return page.locator(`.bom dt:text-is("${label}") + dd`);
}

function cellsOf(rows: Locator): Promise<ReadonlyArray<string>> {
  return rows.evaluateAll((found) =>
    found.map((cells) =>
      [...cells.querySelectorAll("td")]
        .map((cell) =>
          (cell instanceof HTMLElement ? cell.innerText : "").replace(/\s+/gu, " ").trim(),
        )
        .join(" · "),
    ),
  );
}

async function downloaded(page: Page, button: Locator): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
  return readFile((await file.path()) ?? "", "utf8");
}

const PDF_STREAM = /\/FlateDecode[^>]*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/gu;
const PDF_FILL = /(?<![\d.])([\d.]+) ([\d.]+) ([\d.]+) rg\b/gu;

async function printedColors(sheet: Page): Promise<ReadonlySet<string>> {
  const pdf = (await sheet.pdf()).toString("latin1");
  const drawing = [...pdf.matchAll(PDF_STREAM)]
    .map(([, stream]) => inflateSync(Buffer.from(stream ?? "", "latin1")).toString("latin1"))
    .join("\n");
  return new Set(
    [...drawing.matchAll(PDF_FILL)].map(
      ([, ...channels]) =>
        `#${channels
          .map((channel) =>
            Math.round(Number(channel) * 255)
              .toString(16)
              .padStart(2, "0"),
          )
          .join("")}`,
    ),
  );
}

function csvRows(csv: string): ReadonlyArray<string> {
  return csv.trim().split(/\r?\n/u).slice(1);
}

function tagIn(item: string, tag: string): string | null {
  return new RegExp(`<${tag}>([^<]*)</${tag}>`, "u").exec(item)?.[1] ?? null;
}

function wantedItems(xml: string): ReadonlyArray<string> {
  return [...xml.matchAll(WANTED_ITEM)].map(([, item = ""]) => {
    const remarks = tagIn(item, "REMARKS");
    const line = `${tagIn(item, "ITEMID")} in colour ${tagIn(item, "COLOR")} × ${tagIn(item, "MINQTY")}`;
    return remarks === null ? line : `${line}, remarks "${remarks}"`;
  });
}

function wantedQuantity(xml: string): number {
  return [...xml.matchAll(WANTED_ITEM)].reduce(
    (sum, [, item = ""]) => sum + Number(tagIn(item, "MINQTY") ?? 0),
    0,
  );
}

test("every count in the parts list and own vs buy adds up, sticker sheets counted once, for a user's own booth with a custom chimney and two stickers, a user's own sign with two stickers from one sheet, and a third-party curve", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const shopBooth = await editor.importModel(BOOTH);
  expect(shopBooth.status, shopBooth.text).toBe("placeable");
  await editor.placeAt(shopBooth.item, { x: 0, z: 0 });
  await editor.escape();
  const shopSign = await editor.importModel(SIGN);
  expect(shopSign.status, shopSign.text).toBe("placeable");
  await editor.placeAt(shopSign.item, { x: 400, z: 0 });
  await editor.escape();
  await editor.chooseTrackSystem(FX_BRICKS);
  await page.getByRole("checkbox", { name: /Third-party track/u }).check();
  const curve = (await page.locator(FX_CURVE).first().getAttribute("data-item")) ?? "";
  await editor.placeAt(curve, { x: 800, z: 0 });
  await editor.escape();
  await editor.escape();
  await editor.chooseMode("plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: LIST_TIMEOUT_MS,
  });
  const totals = {
    toGet: await row(page, "Parts to get").innerText(),
    rebrickable: await row(page, "Rebrickable file").innerText(),
    bricklink: await row(page, "BrickLink file").innerText(),
  };
  const owned = test.info().outputPath(OWNED);
  await writeFile(owned, "Part,Color,Quantity\n3001,4,1\n");
  const ownVsBuy = page.locator(".own-vs-buy");
  await ownVsBuy.locator('input[type="file"]').setInputFiles(owned);
  const note = ownVsBuy.locator(".bom-note").filter({ hasText: "to buy" });
  await expect(note).toHaveCount(1, { timeout: LIST_TIMEOUT_MS });
  const summary = await ownVsBuy.getByText(/^Own \d/u).innerText();
  const customNote = await ownVsBuy.getByText(/custom parts? from your own files/u).innerText();
  const toBuy = page.getByRole("group", { name: "To buy" });
  const rebrickableCsv = await downloaded(
    page,
    toBuy.getByRole("button", { name: "Rebrickable part list (.csv)" }),
  );
  const wantedList = await downloaded(
    page,
    toBuy.getByRole("button", { name: "BrickLink wanted list (.xml)" }),
  );
  const plainCsv = await downloaded(
    page,
    toBuy.getByRole("button", { name: "Spreadsheet (.csv)" }),
  );
  const noteText = await note.innerText();

  const [toGet = 0, placed = 0, fewer = 0, stickers = 0, sheets = 0] = numbers(totals.toGet);
  const [rbHeld = 0, , , , , rbLeft = 0] = numbers(totals.rebrickable);
  const [blHeld = 0, , , , , blLeft = 0, blStickers = 0, blSheets = 0, blFewer = 0] = numbers(
    totals.bricklink,
  );
  const [own = 0, need = 0, buy = 0] = numbers(summary);
  const [custom = 0] = numbers(customNote);
  const [
    toBuyTotal = 0,
    rbFile = 0,
    rbNoId = 0,
    rbThirdParty = 0,
    blFile = 0,
    blNoId = 0,
    blThirdParty = 0,
    blBuyStickers = 0,
    blBuySheets = 0,
    blBuyFewer = 0,
    buyStickers = 0,
    buySheets = 0,
    plain = 0,
  ] = numbers(noteText);
  const offBy = {
    toGetFromPlaced: toGet - (placed - fewer),
    foldedStickers: fewer - (stickers - sheets),
    rebrickableRow: toGet - (rbHeld + rbLeft),
    bricklinkRow: toGet - (blHeld + blLeft + blFewer),
    bricklinkRowFold: blFewer - (blStickers - blSheets - (stickers - sheets)),
    ownPlusBuy: need - (own + buy),
    ownVsBuyAndCustom: toGet - (need + custom),
    noteTotal: buy - toBuyTotal,
    rebrickableToBuy: toBuyTotal - (rbFile + rbNoId + rbThirdParty),
    bricklinkToBuy: toBuyTotal - (blFile + blNoId + blThirdParty + blBuyFewer),
    bricklinkToBuyFold: blBuyFewer - (blBuyStickers - blBuySheets - (buyStickers - buySheets)),
    plainToBuy: plain - (toBuyTotal - buySheets + buyStickers),
    rebrickableFile: rbFile - quantitiesIn(csvRows(rebrickableCsv)),
    bricklinkFile: blFile - wantedQuantity(wantedList),
    plainFile: plain - quantitiesIn(csvRows(plainCsv)),
  };

  expect({
    totals,
    summary,
    note: noteText,
    files: { rebrickable: csvRows(rebrickableCsv), bricklink: wantedItems(wantedList) },
    offBy,
  }).toEqual({
    totals: {
      toGet: "9: the 10 placed and 1 fewer for the 2 stickers on 1 sheet, each sheet counted once",
      rebrickable:
        "4 parts in 3 lots · 3 parts have no Rebrickable id, 1 is custom and 1 is third-party, so the file leaves 5 out",
      bricklink:
        "5 parts in 4 lots · 1 part has no BrickLink id, 1 is custom and 1 is third-party, so the file leaves 3 out · it counts 4 stickers as 2 sheets, 1 fewer than Parts to get · 2 with an id from an LDraw keyword only",
    },
    summary: "Own 1 of 8 · buy 7",
    note: "Of the 7 to buy, the Rebrickable to-buy file has 3 (it leaves out 3 with no Rebrickable id and 1 third-party part) and the BrickLink one has 4 (it leaves out 1 with no BrickLink id and 1 third-party part) and counts 4 stickers as 2 sheets, 1 fewer; the spreadsheet lists them all, with the 2 stickers on 1 sheet one by one, so it counts 8.",
    files: {
      rebrickable: ["004283,9999,1", "2431,15,1", "3001,4,1"],
      bricklink: [
        "2431 in colour 1 × 1",
        "3001 in colour 5 × 1",
        `361stk01 in colour 0 × 1, remarks "BrickLink id from an LDraw keyword only"`,
        `664stk01 in colour 0 × 1, remarks "BrickLink id from an LDraw keyword only"`,
      ],
    },
    offBy: Object.fromEntries(Object.keys(offBy).map((key) => [key, 0])),
  });
});

test("the parts list counts each flower assembly in a user's own flower bed as the stem and flowers it's sold as, in its totals, its named lines to buy and every file", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const bed = await editor.importModel(FLOWER_BED);
  expect(bed.status, bed.text).toBe("placeable");
  await editor.placeAt(bed.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.escape();
  await editor.chooseMode("plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: LIST_TIMEOUT_MS,
  });
  const totals = {
    placed: await row(page, "Parts placed").innerText(),
    toGet: await row(page, "Parts to get").innerText(),
    rebrickable: await row(page, "Rebrickable file").innerText(),
    bricklink: await row(page, "BrickLink file").innerText(),
  };
  const wholeList = page.getByRole("group", { name: "Whole list" });
  const rebrickableCsv = await downloaded(
    page,
    wholeList.getByRole("button", { name: "Rebrickable part list (.csv)" }),
  );
  const wantedList = await downloaded(
    page,
    wholeList.getByRole("button", { name: "BrickLink wanted list (.xml)" }),
  );
  const plainCsv = await downloaded(
    page,
    wholeList.getByRole("button", { name: "Spreadsheet (.csv)" }),
  );
  const owned = test.info().outputPath(OWNED);
  await writeFile(owned, "Part,Color,Quantity\n3741,2,3\n");
  const ownVsBuy = page.locator(".own-vs-buy");
  await ownVsBuy.locator('input[type="file"]').setInputFiles(owned);
  const summaryLine = ownVsBuy.getByText(/^Own \d/u);
  await expect(summaryLine).toHaveCount(1, { timeout: LIST_TIMEOUT_MS });
  const summary = await summaryLine.innerText();
  const perLine = ownVsBuy.locator(".own-buy-details");
  await perLine.locator("summary").click();
  const lines = perLine.locator("tbody tr");
  const everyLine = await cellsOf(lines);
  await perLine.getByRole("checkbox", { name: "Only parts to buy" }).check();
  const linesToBuy = await cellsOf(lines);
  const toBuyCsv = await downloaded(
    page,
    page.getByRole("group", { name: "To buy" }).getByRole("button", { name: "Spreadsheet (.csv)" }),
  );

  const [toGet = 0, placed = 0, more = 0] = numbers(totals.toGet);
  const [rbHeld = 0] = numbers(totals.rebrickable);
  const [blHeld = 0] = numbers(totals.bricklink);
  const [own = 0, need = 0, buy = 0] = numbers(summary);
  const offBy = {
    toGetFromPlaced: toGet - (placed + more),
    rebrickableRow: toGet - rbHeld,
    bricklinkRow: toGet - blHeld,
    rebrickableFile: rbHeld - quantitiesIn(csvRows(rebrickableCsv)),
    bricklinkFile: blHeld - wantedQuantity(wantedList),
    plainFile: toGet - quantitiesIn(csvRows(plainCsv)),
    ownVsBuy: toGet - need,
    ownPlusBuy: need - (own + buy),
    toBuyFile: buy - quantitiesIn(csvRows(toBuyCsv)),
  };

  expect({ totals, summary, everyLine, linesToBuy, offBy }).toEqual({
    totals: {
      placed: "4 in 3 part and colour lines",
      toGet:
        "13: the 4 placed and 9 more for the 3 assemblies counted as the parts they're sold as",
      rebrickable: "13 parts in 4 lots",
      bricklink: "13 parts in 4 lots",
    },
    summary: "Own 3 of 13 · buy 10",
    everyLine: [
      "3742 Rebrickable 3742 / 4 · Red · 6 · 0 · 6",
      "3742 Rebrickable 3742 / 14 · Yellow · 3 · 0 · 3",
      "3020 Plate 2 × 4 Rebrickable 3020 / 2 · Green · 1 · 0 · 1",
      "3741a Rebrickable 3741 / 2 · Green · 3 · 3 · 0",
    ],
    linesToBuy: [
      "3742 Rebrickable 3742 / 4 · Red · 6 · 0 · 6",
      "3742 Rebrickable 3742 / 14 · Yellow · 3 · 0 · 3",
      "3020 Plate 2 × 4 Rebrickable 3020 / 2 · Green · 1 · 0 · 1",
    ],
    offBy: Object.fromEntries(Object.keys(offBy).map((key) => [key, 0])),
  });
});

test("the parts list counts a user's own figure drawn as a printed torso, two arms and two hands as the one assembled torso the shops sell, in its totals, own vs buy and every file, leaves the figure with arms of another colour as drawn, and doesn't count the sections of a hose", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const figures = await editor.importModel(FIGURES);
  expect(figures.status, figures.text).toBe("placeable");
  await editor.placeAt(figures.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.escape();
  await editor.chooseMode("plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: LIST_TIMEOUT_MS,
  });
  const totals = {
    placed: await row(page, "Parts placed").innerText(),
    toGet: await row(page, "Parts to get").innerText(),
    rebrickable: await row(page, "Rebrickable file").innerText(),
    bricklink: await row(page, "BrickLink file").innerText(),
  };
  const sections = await page.locator('.bom details[data-kind="pieces"] li').allInnerTexts();
  const wholeList = page.getByRole("group", { name: "Whole list" });
  const rebrickableCsv = await downloaded(
    page,
    wholeList.getByRole("button", { name: "Rebrickable part list (.csv)" }),
  );
  const wantedList = await downloaded(
    page,
    wholeList.getByRole("button", { name: "BrickLink wanted list (.xml)" }),
  );
  const plainCsv = await downloaded(
    page,
    wholeList.getByRole("button", { name: "Spreadsheet (.csv)" }),
  );
  const owned = test.info().outputPath(OWNED);
  await writeFile(owned, "Part,Color,Quantity\n973c27h01pr1271,15,1\n");
  const ownVsBuy = page.locator(".own-vs-buy");
  await ownVsBuy.locator('input[type="file"]').setInputFiles(owned);
  const summaryLine = ownVsBuy.getByText(/^Own \d/u);
  await expect(summaryLine).toHaveCount(1, { timeout: LIST_TIMEOUT_MS });
  const summary = await summaryLine.innerText();
  const toBuyCsv = await downloaded(
    page,
    page.getByRole("group", { name: "To buy" }).getByRole("button", { name: "Spreadsheet (.csv)" }),
  );

  const [toGet = 0, placed = 0, fewer = 0, pieces = 0, assembled = 0] = numbers(totals.toGet);
  const [rbHeld = 0, , rbLeft = 0] = numbers(totals.rebrickable);
  const [blHeld = 0, , blLeft = 0] = numbers(totals.bricklink);
  const [own = 0, need = 0, buy = 0] = numbers(summary);
  const counted = csvRows(plainCsv).filter((line) => !line.includes("not counted"));
  const offBy = {
    toGetFromPlaced: toGet - (placed - fewer),
    fewerFromPieces: fewer - (pieces - assembled),
    rebrickableRow: toGet - (rbHeld + rbLeft),
    bricklinkRow: toGet - (blHeld + blLeft),
    rebrickableFile: rbHeld - quantitiesIn(csvRows(rebrickableCsv)),
    bricklinkFile: blHeld - wantedQuantity(wantedList),
    plainFile: toGet - quantitiesIn(counted),
    ownVsBuy: toGet - need,
    ownPlusBuy: need - (own + buy),
    toBuyFile: buy - quantitiesIn(csvRows(toBuyCsv)),
  };

  expect({
    totals,
    sections,
    rebrickable: csvRows(rebrickableCsv),
    wanted: wantedItems(wantedList),
    assembled: csvRows(plainCsv).filter((line) => line.includes("sold assembled")),
    summary,
    offBy,
  }).toEqual({
    totals: {
      placed: "13 in 8 part and colour lines",
      toGet: "9: the 13 placed and 4 fewer for the 5 pieces sold assembled as 1 part",
      rebrickable:
        "6 parts in 5 lots · 3 parts have no Rebrickable id, so the file leaves them out",
      bricklink: "6 parts in 5 lots · 3 parts have no BrickLink id, so the file leaves them out",
    },
    sections: ["10× 756 Hose Flexible Segment Center Section, Black · my-figures-in-pieces.ldr"],
    rebrickable: ["3020,2,1", "3818,4,1", "3819,4,1", "3820,14,2", "973c27h01pr1271,15,1"],
    wanted: [
      "3020 in colour 6 × 1",
      "973pb0192c01 in colour 1 × 1",
      "981 in colour 5 × 1",
      "982 in colour 5 × 1",
      "983 in colour 3 × 2",
    ],
    assembled: [
      "ldraw:76382p1j,15,1,973c27h01pr1271,15,973pb0192c01,1,,sold assembled: the plan draws it as 5 separate pieces",
    ],
    summary: "Own 1 of 9 · buy 8",
    offBy: Object.fromEntries(Object.keys(offBy).map((key) => [key, 0])),
  });
});

test("the parts list splits a user's own models by builder, and each builder gets their own wanted list and a printable member sheet", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const booth = await editor.importModel(BOOTH);
  expect(booth.status, booth.text).toBe("placeable");
  await editor.placeAt(booth.item, { x: 0, z: 0 });
  await editor.escape();
  const sign = await editor.importModel(SIGN);
  expect(sign.status, sign.text).toBe("placeable");
  await editor.placeAt(sign.item, { x: 400, z: 0 });
  await editor.escape();
  const bed = await editor.importModel(FLOWER_BED);
  expect(bed.status, bed.text).toBe("placeable");
  await editor.placeAt(bed.item, { x: 0, z: 300 });
  await editor.escape();
  await editor.escape();

  await page.locator(".builders-panel > summary").click();
  for (const name of ["Ada", "Grace"]) {
    await page.locator('.builders-panel input[aria-label="New builder\'s name"]').fill(name);
    await page.getByRole("button", { name: "Add builder" }).click();
  }
  for (const [target, builder] of [
    [{ x: 0, z: 0 }, "Ada"],
    [{ x: 400, z: 0 }, "Grace"],
  ] as const) {
    await editor.select(target);
    await page.locator(".owner-field select").selectOption({ label: builder });
  }
  await editor.escape();
  await editor.chooseMode("plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: LIST_TIMEOUT_MS,
  });
  const world = numbers(await page.locator(".bom-glance").innerText())[0] ?? 0;

  await page.getByRole("radio", { name: "By builder" }).check();
  const members = page.locator(".member-row");
  await expect(members).toHaveCount(3, { timeout: LIST_TIMEOUT_MS });
  const byMember = await members.evaluateAll((rows) =>
    rows.map((found) => [
      found.getAttribute("data-member"),
      Number(found.querySelector("[data-member-parts]")?.getAttribute("data-member-parts")),
    ]),
  );
  expect(byMember.map(([member]) => member)).toEqual(["0", "1", "unowned"]);
  expect(byMember.reduce((sum, [, parts]) => sum + Number(parts), 0)).toBe(world);

  const gracesColor = await page.getByLabel("Colour of Grace").inputValue();
  await page.locator('[data-member="1"] .member-open').click();
  await expect(page.locator('.bom[data-parts-list="current"][data-scope="builder:1"]')).toHaveCount(
    1,
    { timeout: LIST_TIMEOUT_MS },
  );
  const graces = page.getByRole("group", { name: "Grace's list" });
  const wanted = await downloaded(
    page,
    graces.getByRole("button", { name: "BrickLink wanted list (.xml)" }),
  );
  const spreadsheet = await downloaded(
    page,
    graces.getByRole("button", { name: "Spreadsheet (.csv)" }),
  );
  expect(csvRows(spreadsheet).every((line) => !line.includes("my-booth"))).toBe(true);
  expect(wantedQuantity(wanted)).toBeGreaterThan(0);
  expect(numbers(await page.locator(".bom-glance").innerText())[0]).toBe(byMember[1]?.[1]);

  const [sheet] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByRole("button", { name: "Open member sheet" }).click(),
  ]);
  await expect(sheet.locator(".member-sheet h1")).toHaveText("Grace");
  await expect(sheet.locator(".member-sheet")).toContainText("my-sign.ldr");
  await expect(sheet.locator(".member-sheet")).not.toContainText("my-booth-with-extras.mpd");
  expect(await printedColors(sheet)).toContain(gracesColor);
  await sheet.evaluate(() => {
    window.print = () => document.body.setAttribute("data-printed", "");
  });
  await sheet.getByRole("button", { name: "Print" }).click();
  await expect(sheet.locator("body[data-printed]")).toHaveCount(1);
  await sheet.close();

  await editor.chooseMode("build");
  await newWorldFromFileMenu(page, "Second show");
  await expect(page.locator(".welcome")).toHaveCount(0);
  for (const name of ["Linus", "Mae"]) {
    await page.locator(`.builders-panel input[aria-label="New builder's name"]`).fill(name);
    await page.getByRole("button", { name: "Add builder" }).click();
  }
  await editor.chooseMode("plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: LIST_TIMEOUT_MS,
  });
  await expect(page.getByRole("button", { name: "Open member sheet" })).toHaveCount(0);
  await expect(page.locator(".member-head")).toHaveCount(0);
});
