import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const MY_FLOWER_BED = [
  "0 My flower bed",
  "0 Name: my-flower-bed.ldr",
  "0 Author: lug-layout test",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
  "1 4 -30 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
  "1 4 -10 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
  "1 14 30 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
  "",
].join("\n");
const QUANTITY_COLUMN = 2;

async function downloaded(page: Page, button: Locator): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
  return readFile(await file.path(), "utf8");
}

test("the parts list totals a user's own model holding an assembly as its files list it, with the assembly split into its parts", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-flower-bed.ldr");
  await writeFile(file, MY_FLOWER_BED);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.chooseMode("plan");
  await page.getByRole("button", { name: "Build parts list" }).click();

  const total = page.locator("dl > div", { hasText: "Parts (lines)" }).locator("dd");
  await expect(total).not.toBeEmpty();
  const plain = await downloaded(
    page,
    page.getByRole("group", { name: "Whole list" }).getByRole("button", { name: "Plain CSV" }),
  );
  const rows = plain.trimEnd().split("\r\n").slice(1, -1);
  const parts = rows.reduce(
    (sum, row) => sum + Number(row.split(",")[QUANTITY_COLUMN] ?? Number.NaN),
    0,
  );

  expect({ parts, rows: rows.length }).toEqual({ parts: 13, rows: 9 });
  await expect(total).toHaveText(`${parts} (${rows.length})`);
});
