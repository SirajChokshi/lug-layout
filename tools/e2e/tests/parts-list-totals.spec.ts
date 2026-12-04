import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const BOOTH = "my-booth-with-extras.mpd";
const OWNED = "my-owned.csv";
const FX_CURVE = '.palette [data-item*="FxTrackR56"]';
const LIST_TIMEOUT_MS = 120_000;
const WANTED_ITEM =
  /<ITEMID>([^<]+)<\/ITEMID>\s*<COLOR>([^<]+)<\/COLOR>\s*<MINQTY>([^<]+)<\/MINQTY>/gu;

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

async function boothFile(): Promise<string> {
  const file = test.info().outputPath(BOOTH);
  await writeFile(file, booth());
  return file;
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

function wantedItems(xml: string): ReadonlyArray<string> {
  return [...xml.matchAll(WANTED_ITEM)].map(
    ([, id, colour, quantity]) => `${id} in colour ${colour} × ${quantity}`,
  );
}

test("each file's line in a user's own booth with a custom chimney and two stickers, beside a third-party curve, adds what it holds and what it leaves out up to the parts to get, and the to-buy note says what each to-buy file holds and leaves out", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(await boothFile());
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: 0, z: 0 });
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
  await page.locator('.own-vs-buy input[type="file"]').setInputFiles(owned);
  const note = page.locator(".own-vs-buy .bom-note").filter({ hasText: "to buy" });
  await expect(note).toHaveCount(1, { timeout: LIST_TIMEOUT_MS });
  const toBuy = page.getByRole("group", { name: "To buy" });
  const files = {
    rebrickable: csvRows(
      await downloaded(page, toBuy.getByRole("button", { name: "Rebrickable part list (.csv)" })),
    ),
    bricklink: wantedItems(
      await downloaded(page, toBuy.getByRole("button", { name: "BrickLink wanted list (.xml)" })),
    ),
  };

  expect({ totals, note: await note.innerText(), files }).toEqual({
    totals: {
      toGet: "6, as placed",
      rebrickable:
        "2 parts in 1 lot · 2 parts have no Rebrickable id, 1 is custom and 1 is third-party, so the file leaves 4 out",
      bricklink:
        "3 parts in 2 lots · 1 part has no BrickLink id, 1 is custom and 1 is third-party, so the file leaves 3 out · 1 with an id from an LDraw keyword only",
    },
    note: "Of the 4 to buy, the Rebrickable to-buy file has 1 (it leaves out 2 with no Rebrickable id and 1 third-party part) and the BrickLink one has 2 (it leaves out 1 with no BrickLink id and 1 third-party part); the spreadsheet lists all 4.",
    files: {
      rebrickable: ["3001,4,1"],
      bricklink: ["3001 in colour 5 × 1", "664stk01 in colour 1 × 1"],
    },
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
