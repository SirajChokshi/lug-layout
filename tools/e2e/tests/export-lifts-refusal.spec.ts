import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { readZip } from "@brr/storage/zip";
import { EditorPage, chooseFromFileMenu } from "./editor-page.ts";
import { UsersOwnParts } from "./users-own-parts.ts";

const CUSTOM_PILE = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);
const REFUSED = `new world failed: "World 1" isn't saved in this browser any more, and leaving it would lose it. Export a .brr.zip first`;
const UNSTORED = "custom-pile.ldr was added, but it couldn't be stored on this device";
const HAND_OFF_FAILED = "the download of World-1.brr.zip failed: Array buffer allocation failed";
const IMPORTS = "imports/";

async function pressNew(page: Page): Promise<void> {
  await chooseFromFileMenu(page, "new-world");
  const dialog = page.locator(".worlds-dialog");
  await dialog.getByLabel("New world").fill("Fresh");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
}

async function closeWorlds(page: Page): Promise<void> {
  await page
    .locator(".worlds-dialog")
    .getByRole("button", { name: /^Close/u })
    .click();
}

async function exportedModels(page: Page): Promise<ReadonlyArray<string>> {
  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, "export-world");
  const saved = test.info().outputPath("exported.brr.zip");
  await (await download).saveAs(saved);
  const zip = await readZip(new Uint8Array(await readFile(saved)));
  if (!zip.ok) throw new Error("the export isn't a zip");
  return [...zip.value.keys()].filter((name) => name.startsWith(IMPORTS));
}

test("keeps refusing to leave a world whose model file the browser can't store when handing its export to the download fails, says the download failed, and lets it go once a download holds the file", async ({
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
  await UsersOwnParts.of(page.context()).learn(CUSTOM_PILE);
  await page.locator("input.model-file-import").setInputFiles(CUSTOM_PILE);
  await expect(page.locator('.world-menu p.error[data-storage="unstored"]')).toContainText(
    UNSTORED,
  );
  const item = (await editor.catalog()).find((entry) => entry.label.includes("custom-pile.ldr"));
  if (!item) throw new Error("custom-pile.ldr isn't in the library");
  await editor.zoom(400);
  await editor.placeAt(item.id, { x: 0, z: 0 });
  await editor.escape();
  await expect(page.locator(".editor")).toHaveAttribute("data-save", "failed");
  const said = page.locator(".world-menu .world-outcome");
  const shown = page.locator(".world-title-name");

  await pressNew(page);
  await expect(said.locator("span")).toHaveText(REFUSED);
  await closeWorlds(page);
  await page.evaluate(() => {
    document.documentElement.dataset["handOff"] = "fails";
  });
  await chooseFromFileMenu(page, "export-world");
  await expect(page.locator("html")).toHaveAttribute("data-hand-offs", "1");
  await expect(said.locator("span")).toHaveText(HAND_OFF_FAILED);
  await pressNew(page);
  await expect(said.locator("span")).toHaveText(REFUSED);
  await closeWorlds(page);
  await page.evaluate(() => {
    delete document.documentElement.dataset["handOff"];
  });
  const exported = await exportedModels(page);
  expect({
    shown: await shown.innerText(),
    told: await said.locator("strong").innerText(),
    exported,
  }).toEqual({
    shown: "World 1",
    told: 'Exported "World 1" to World-1.brr.zip',
    exported: [expect.stringMatching(/\/custom-pile\.ldr$/u)],
  });
  await pressNew(page);
  await expect(shown).toHaveText("Fresh");
});
