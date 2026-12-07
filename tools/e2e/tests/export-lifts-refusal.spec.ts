import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { readZip } from "@brr/storage/zip";
import { EditorPage } from "./editor-page.ts";

const CUSTOM_PILE = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);
const REFUSED = `new world failed: "World 1" isn't saved in this browser any more, and leaving it would lose it. Export a .brr.zip first`;
const IMPORTS = "imports/";

async function pressNew(page: Page): Promise<void> {
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
  await menu.getByLabel("New world name").fill("Fresh");
  await menu.getByRole("button", { name: "New", exact: true }).click();
}

async function exportedModels(page: Page): Promise<ReadonlyArray<string>> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export .brr.zip" }).dispatchEvent("click");
  const saved = test.info().outputPath("exported.brr.zip");
  await (await download).saveAs(saved);
  const zip = await readZip(new Uint8Array(await readFile(saved)));
  if (!zip.ok) throw new Error("the export isn't a zip");
  return [...zip.value.keys()].filter((name) => name.startsWith(IMPORTS));
}

test("keeps refusing to leave a world whose model file the browser can't store when handing its export to the download fails, and lets it go once a download holds the file", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === "files" && this.transaction.db.name === "brr-imports") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.call(this, value, key);
    };
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource) => {
      const root = document.documentElement;
      if (object instanceof Blob && object.type === "application/zip") {
        root.dataset["handOffs"] = String(Number(root.dataset["handOffs"] ?? "0") + 1);
        if (root.dataset["handOff"] === "fails") {
          throw new RangeError("Array buffer allocation failed");
        }
      }
      return createObjectURL(object);
    };
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(CUSTOM_PILE);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.saved();
  const error = page.locator(".world-menu p.error");
  const shown = page.locator(".world-glance strong");

  await pressNew(page);
  await expect(error).toHaveText(REFUSED);
  await page.evaluate(() => {
    document.documentElement.dataset["handOff"] = "fails";
  });
  await page.getByRole("button", { name: "Export .brr.zip" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-hand-offs", "1");
  await pressNew(page);
  await page.evaluate(() => {
    delete document.documentElement.dataset["handOff"];
  });
  const exported = await exportedModels(page);
  expect({ shown: await shown.innerText(), told: await error.allInnerTexts(), exported }).toEqual({
    shown: "World 1",
    told: [REFUSED],
    exported: [expect.stringMatching(/\/custom-pile\.ldr$/u)],
  });
  await pressNew(page);
  await expect(shown).toHaveText("Fresh");
});
