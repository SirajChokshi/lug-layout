import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const BOOTH = "my-booth-with-extras.mpd";
const SIGN = "my-sign.ldr";
const FLOWER_BED = "my-flower-bed.ldr";
const OWNED = "my-owned.csv";
const FX_CURVE = '.palette [data-item*="FxTrackR56"]';
const LIST_TIMEOUT_MS = 120_000;
const WANTED_ITEM = /<ITEM>([\s\S]*?)<\/ITEM>/gu;
const QUANTITY_COLUMN = 2;

function booth(): string {
  return [
    `0 FILE ${BOOTH}`,
    `0 ${BOOTH}, a screener's own booth: official bricks, a custom chimney part and two stickers`,
    `0 Name: ${BOOTH}`,
    "0 Author: lug-layout screening",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 80 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 my-chimney.dat",
    "1 15 40 -24 40 1 0 0 0 1 0 0 0 1 003672a.dat",
    "1 15 80 -24 40 1 0 0 0 1 0 0 0 1 4188571a.dat",
    "0 NOFILE",
    "0 FILE my-chimney.dat",
    "0 my-chimney.dat, a screener's own chimney part",
    "0 Name: my-chimney.dat",
    "0 Author: lug-layout screening",
    "0 !LDRAW_ORG Unofficial_Part",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat",
    "0 NOFILE",
    "",
  ].join("\n");
}

function sign(): string {
  return [
    `0 ${SIGN}, a user's own shop sign of official parts: a 1 x 4 tile with two stickers from one sheet, and one more from the sheet the booth's sticker is on`,
    `0 Name: ${SIGN}`,
    "0 Author: lug-layout tests",
    "1 15 0 0 0 1 0 0 0 1 0 0 0 1 2431.dat",
    "1 15 -20 -8 0 1 0 0 0 1 0 0 0 1 004283a.dat",
    "1 15 20 -8 0 1 0 0 0 1 0 0 0 1 004283b.dat",
    "1 15 0 -8 -20 1 0 0 0 1 0 0 0 1 003672b.dat",
    "",
  ].join("\n");
}

function flowerBed(): string {
  return [
    `0 ${FLOWER_BED}, a user's own flower bed of official parts: a 2 x 4 plate with three 3741ac01 flower stems, each an assembly of a stem and three flowers`,
    `0 Name: ${FLOWER_BED}`,
    "0 Author: lug-layout tests",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
    "1 4 -30 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
    "1 4 -10 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
    "1 14 30 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
    "",
  ].join("\n");
}

async function userFile(name: string, text: string): Promise<string> {
  const file = test.info().outputPath(name);
  await writeFile(file, text);
  return file;
}

async function boothFile(): Promise<string> {
  return userFile(BOOTH, booth());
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

async function downloaded(page: Page, button: Locator): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
  return readFile((await file.path()) ?? "", "utf8");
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
  const shopBooth = await editor.importModel(await boothFile());
  expect(shopBooth.status, shopBooth.text).toBe("placeable");
  await editor.placeAt(shopBooth.item, { x: 0, z: 0 });
  await editor.escape();
  const shopSign = await editor.importModel(await userFile(SIGN, sign()));
  expect(shopSign.status, shopSign.text).toBe("placeable");
  await editor.placeAt(shopSign.item, { x: 400, z: 0 });
  await editor.escape();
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
    toBuy.getByRole("button", { name: "Rebrickable CSV" }),
  );
  const wantedList = await downloaded(page, toBuy.getByRole("button", { name: "BrickLink XML" }));
  const plainCsv = await downloaded(page, toBuy.getByRole("button", { name: "Plain CSV" }));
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
    note: "Of the 7 to buy, the Rebrickable to-buy file has 3 (it leaves out 3 with no Rebrickable id and 1 third-party part) and the BrickLink one has 4 (it leaves out 1 with no BrickLink id and 1 third-party part) and counts 4 stickers as 2 sheets, 1 fewer; the plain CSV lists them all, with the 2 stickers on 1 sheet one by one, so it counts 8.",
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

test("the parts list counts each flower assembly in a user's own flower bed as the stem and flowers it's sold as, and every file of the whole list holds that total", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const bed = await editor.importModel(await userFile(FLOWER_BED, flowerBed()));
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
    wholeList.getByRole("button", { name: "Rebrickable CSV" }),
  );
  const wantedList = await downloaded(
    page,
    wholeList.getByRole("button", { name: "BrickLink XML" }),
  );
  const plainCsv = await downloaded(page, wholeList.getByRole("button", { name: "Plain CSV" }));

  const [toGet = 0, placed = 0, more = 0] = numbers(totals.toGet);
  const [rbHeld = 0] = numbers(totals.rebrickable);
  const [blHeld = 0] = numbers(totals.bricklink);
  const offBy = {
    toGetFromPlaced: toGet - (placed + more),
    rebrickableRow: toGet - rbHeld,
    bricklinkRow: toGet - blHeld,
    rebrickableFile: rbHeld - quantitiesIn(csvRows(rebrickableCsv)),
    bricklinkFile: blHeld - wantedQuantity(wantedList),
    plainFile: toGet - quantitiesIn(csvRows(plainCsv)),
  };

  expect({ totals, offBy }).toEqual({
    totals: {
      placed: "4 in 3 part and colour lines",
      toGet:
        "13: the 4 placed and 9 more for the 3 assemblies counted as the parts they're sold as",
      rebrickable: "13 parts in 4 lots",
      bricklink: "13 parts in 4 lots",
    },
    offBy: Object.fromEntries(Object.keys(offBy).map((key) => [key, 0])),
  });
});

test("the import scene's parts list takes in a user's own booth as soon as it's placed, with no button to press", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = await boothFile();
  await page.goto("/?scene=import&api=webgl2");
  const placed = row(page, "Parts placed");
  await expect(placed).toHaveText("0 in 0 part and colour lines", { timeout: LIST_TIMEOUT_MS });
  await page.setInputFiles(".import-panel input[type=file]", file);
  await expect(page.locator('#import-result[data-modules="1"]')).toHaveCount(1, {
    timeout: LIST_TIMEOUT_MS,
  });

  await expect(placed).toHaveText("5 in 4 part and colour lines", { timeout: LIST_TIMEOUT_MS });
});
