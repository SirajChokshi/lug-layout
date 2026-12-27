import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { readZip } from "@brr/storage/zip";
import { EditorPage, chooseFromFileMenu, chooseShellMode } from "./editor-page.ts";

const CUSTOM = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);
const WARNING =
  "the layout engine stopped before your last edits were applied, so the export doesn't have them";

interface Faults {
  hold: boolean;
  held: number;
  failSheets: boolean;
  refusedSheets: number;
  workers: Worker[];
  failEngine: boolean;
  engineFailures: number;
}

test("exports unsaved print sheets and a custom imported model after the layout engine fails", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await context.addInitScript(() => {
    const faults: Faults = {
      hold: false,
      held: 0,
      failSheets: false,
      refusedSheets: 0,
      workers: [],
      failEngine: false,
      engineFailures: 0,
    };
    Reflect.set(window, "exportFaults", faults);
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        let failure: unknown;
        Object.defineProperty(this, "onFailure", {
          configurable: true,
          get: () => failure,
          set: (listener: unknown) => {
            failure = listener;
            if (!faults.workers.includes(this)) faults.workers.push(this);
          },
        });
      }

      override postMessage(
        message: unknown,
        transferOrOptions?: Transferable[] | StructuredSerializeOptions,
      ): void {
        if (faults.workers.includes(this)) {
          if (faults.failEngine) {
            setTimeout(() => {
              faults.engineFailures++;
              this.dispatchEvent(
                new ErrorEvent("error", { message: "test layout engine error", cancelable: true }),
              );
            }, 0);
            return;
          }
          if (faults.hold) {
            faults.held++;
            return;
          }
        }
        if (Array.isArray(transferOrOptions)) super.postMessage(message, transferOrOptions);
        else super.postMessage(message, transferOrOptions);
      }
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (faults.failSheets && this.name === "sheet-sets") {
        faults.refusedSheets++;
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    };
  });

  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.placeAt("ldraw:3811@2", { x: -320, z: 0 });
  await editor.escape();
  const model = await editor.importModel(CUSTOM);
  expect(model.status, model.text).toBe("placeable");
  await editor.placeAt(model.item, { x: 320, z: 0 });
  await editor.escape();
  await editor.saved();

  await editor.chooseMode("plan");
  await editor.drawTable({ x: -640, z: -640 }, { x: 640, z: 640 });
  await editor.saved();
  await page.evaluate(() => {
    (Reflect.get(window, "exportFaults") as Faults).failSheets = true;
  });
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('[data-action="add-sheet"]').click();
  await sheets.locator('input[name="sheet-name"]').fill("Yard sheet");
  await sheets.locator('input[name="sheet-name"]').press("Tab");
  const root = page.locator(".editor");
  await expect(root).toHaveAttribute("data-save", "failed");
  await chooseShellMode(page, "build");
  await editor.layoutIdle();

  expect(await editor.select({ x: -320, z: 0 })).toBe("ldraw:3811@2");
  await page.evaluate(() => {
    (Reflect.get(window, "exportFaults") as Faults).hold = true;
  });
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => page.evaluate(() => (Reflect.get(window, "exportFaults") as Faults).held))
    .toBeGreaterThan(0);
  await expect(root).toHaveAttribute("data-layout-worker", "waiting");

  await page.evaluate(() => {
    const faults = Reflect.get(window, "exportFaults") as Faults;
    const worker = faults.workers.at(-1);
    if (!worker) throw new Error("no layout worker found");
    faults.failEngine = true;
    faults.engineFailures++;
    worker.dispatchEvent(
      new ErrorEvent("error", { message: "test layout engine error", cancelable: true }),
    );
    worker.terminate();
  });
  await expect(root).toHaveAttribute("data-status", "error", { timeout: 10_000 });
  const failures = await page.evaluate(() => {
    const faults = Reflect.get(window, "exportFaults") as Faults;
    return { refusedSheets: faults.refusedSheets, engineFailures: faults.engineFailures };
  });
  expect(failures.refusedSheets).toBeGreaterThan(0);
  expect(failures.engineFailures).toBeGreaterThanOrEqual(2);

  const storedSheets = await page.evaluate(async () => {
    const contents: string[] = [];
    for (const { name } of await indexedDB.databases()) {
      if (name === undefined) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.addEventListener("success", () => resolve(open.result));
        open.addEventListener("error", () =>
          reject(open.error ?? new Error("couldn't open browser storage")),
        );
      });
      try {
        if (!db.objectStoreNames.contains("sheet-sets")) continue;
        contents.push(
          await new Promise<string>((resolve, reject) => {
            const request = db
              .transaction("sheet-sets", "readonly")
              .objectStore("sheet-sets")
              .getAll();
            request.addEventListener("success", () => resolve(JSON.stringify(request.result)));
            request.addEventListener("error", () =>
              reject(request.error ?? new Error("couldn't read browser storage")),
            );
          }),
        );
      } finally {
        db.close();
      }
    }
    return contents.join("\n");
  });
  expect(storedSheets).not.toContain("Yard sheet");

  const worldDownload = page.waitForEvent("download", { timeout: 15_000 });
  await chooseFromFileMenu(page, "export-world");
  const worldPath = test.info().outputPath("world.brr.zip");
  await (await worldDownload).saveAs(worldPath);
  const zip = await readZip(new Uint8Array(await readFile(worldPath)));
  if (!zip.ok) throw new Error("the export isn't a zip");
  const manifestBytes = zip.value.get("manifest.json");
  if (!manifestBytes) throw new Error("the export has no manifest");
  const manifest: unknown = JSON.parse(new TextDecoder().decode(manifestBytes));
  expect(manifest).toMatchObject({
    placements: 2,
    sheets: [
      {
        plan: 0,
        sets: expect.arrayContaining([expect.objectContaining({ name: "Yard sheet" })]),
      },
    ],
  });
  expect([...zip.value.keys()].some((name) => name.endsWith("custom-pile.ldr"))).toBe(true);
  await expect(page.locator("body")).toContainText(WARNING);

  const ldrawDownload = page.waitForEvent("download", { timeout: 15_000 });
  await chooseFromFileMenu(page, "export-ldraw");
  const ldrawPath = test.info().outputPath("world.mpd");
  await (await ldrawDownload).saveAs(ldrawPath);
  const ldraw = await readFile(ldrawPath, "utf8");
  expect(ldraw).toContain("custom-pile.ldr");
  await expect(root).toHaveAttribute("data-status", "error");
  expect(pageErrors).toEqual([]);
});
