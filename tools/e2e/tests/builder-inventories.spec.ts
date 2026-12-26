import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const COLLECTION_CSV = fileURLToPath(
  new URL("../../../packages/test-fixtures/owned-parts.csv", import.meta.url),
);
const BASEPLATE = "ldraw:3811@2";
const HERE: LatticePoint = { x: 0, z: 0 };

function customShelter(): string {
  return [
    "0 Custom shelter built for the builder inventories test",
    "0 Name: my-shelter.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 0 -56 0 1 0 0 0 1 0 0 0 1 3023.dat",
    "",
  ].join("\n");
}

test("builders bring inventories from a collection CSV or their own model's parts, the event budget sums them for own vs buy, and a builder's inventory exports and survives a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-shelter.ldr");
  await writeFile(file, customShelter());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(BASEPLATE, HERE);
  await editor.placeAt(imported.item, HERE);
  await editor.escape();

  const panel = page.locator(".builders-panel");
  await panel.locator("summary").click();
  for (const name of ["Ada", "Grace"]) {
    await panel.getByRole("textbox", { name: "New builder's name" }).fill(name);
    await panel.getByRole("button", { name: "Add builder" }).click();
  }
  const row = (name: string) =>
    panel.locator(".builder-row", {
      has: page.getByRole("textbox", { name: `Name of builder ${name}` }),
    });

  expect(await editor.select(HERE)).toBe(imported.item);
  await page.locator(".selection-panel").getByLabel("Owner").selectOption({ label: "Grace" });
  await editor.escape();

  await row("Ada").getByRole("button", { name: "Add inventory" }).click();
  await row("Ada").getByLabel("Import Ada's inventory").setInputFiles(COLLECTION_CSV);
  await expect(row("Ada").locator(".builder-inventory-count")).toHaveText(/^Brings 17 parts/);
  await row("Grace").getByRole("button", { name: "Add inventory" }).click();
  await row("Grace").getByRole("button", { name: "Count their parts" }).click();
  await expect(row("Grace").locator(".builder-inventory-count")).toHaveText(
    "Brings 3 parts in 2 lots",
  );

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    row("Grace").getByRole("button", { name: "Export inventory" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("Grace.inventory.csv");
  const exported = await readFile(await download.path(), "utf8");

  await editor.chooseMode("plan");
  const ownVsBuy = page.locator(".own-vs-buy");
  await expect(ownVsBuy).toHaveAttribute("data-loaded", "1");
  await expect(ownVsBuy.getByLabel("Compare with")).toHaveValue("budget");
  await expect(ownVsBuy).toHaveAttribute("data-compared", "20");
  await ownVsBuy.getByLabel("Compare with").selectOption({ label: "Grace's inventory" });
  await expect(ownVsBuy).toHaveAttribute("data-compared", "3");

  await editor.saved();
  await editor.reload();
  await panel.locator("summary").click();
  await expect(row("Ada").getByRole("button", { name: "Inventory" })).toBeVisible();
  await editor.chooseMode("plan");
  await expect(ownVsBuy).toHaveAttribute("data-compared", "20");

  expect(exported.trim().split(/\r?\n/u).toSorted()).toEqual(
    ["Part,Color,Quantity", "3001,4,2", "3023,1,1"].toSorted(),
  );
});
