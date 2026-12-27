import { PLATE_LDU } from "@brr/math";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  EditorPage,
  byPosition,
  chooseFromFileMenu,
  fileChooserOpenedBy,
  openWorldSection,
  type LatticePoint,
} from "./editor-page.ts";
import { fetchOrAbort, unlessClosed } from "./served-bake.ts";

const IMPORT_REF = /^import:[0-9a-f]{64}$/u;
const BASEPLATE = "ldraw:3811@2";
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const APP_COMPILER = /^\/assets\/brick-compile-[\w-]+\.wasm$/u;
const APP_WASM_MODULE = /^\/assets\/[\w-]+-[\w-]+\.wasm$/u;
const BUNDLE_PATH = /^\/bundle\//u;
const MISSING_BUNDLE_COMPILER = "brick-compile.0000000000000000.wasm";
const HTTP_NOT_FOUND = 404;

function customModule(): string {
  return [
    "0 Custom module built for the model import test",
    "0 Name: custom-module.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    "1 4 -280 -24 -280 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 14 260 -24 290 1 0 0 0 1 0 0 0 1 3700.dat",
    "1 15 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "",
  ].join("\n");
}

const GLOW_IN_DARK_OPAQUE = 21;

function glowingWall(): string {
  return [
    "0 A wall with one brick in a colour LEGO never made it in",
    "0 Name: my-glowing-wall.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    `1 ${GLOW_IN_DARK_OPAQUE} 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    "",
  ].join("\n");
}

function layoutExportedByLayer(): string {
  return [
    "0 FILE layers-export.ldr",
    "0 layers-export",
    "0 Name: layers-export.mpd",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 Unofficial Model",
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 Baseplates.ldr",
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 Houses.ldr",
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 Grid.ldr",
    "0 FILE Baseplates.ldr",
    "0 Unofficial Model",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.DAT",
    "1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.DAT",
    "0 FILE Houses.ldr",
    "0 Unofficial Model",
    "1 4 -280 -24 -280 1 0 0 0 1 0 0 0 1 3001.DAT",
    "1 1 600 -24 20 0 0 1 0 1 0 -1 0 0 3001.DAT",
    "1 15 600 -48 20 0 0 1 0 1 0 -1 0 0 3001.DAT",
    "0 FILE Grid.ldr",
    "0 // Grid layer not implemented yet",
    "",
  ].join("\n");
}

function shedInItsOwnColours(): string {
  return [
    "0 FILE my-orange-shed.ldr",
    "0 A shed in colours its file defines",
    "0 Name: my-orange-shed.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "0 !COLOUR Shed_Orange CODE 500 VALUE #E8761B EDGE #333333",
    "0 !COLOUR Window_Tint CODE 501 VALUE #9BC7E8 EDGE #333333 ALPHA 128",
    "0 !COLOUR Shed_Steel CODE 502 VALUE #8A8D91 EDGE 0 METAL",
    "0 !COLOUR Shed_Sparkle CODE 503 VALUE #C0C0C0 EDGE #333333 MATERIAL SPARKLE VALUE #FFFFFF FRACTION 0.2",
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
    "1 500 -40 -8 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 500 40 -8 60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 502 -40 -8 60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 503 40 -8 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 501 0 -32 -60 1 0 0 0 1 0 0 0 1 3065.dat",
    "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 500 0 -32 0 1 0 0 0 1 0 0 0 1 roof.ldr",
    "0 FILE roof.ldr",
    "0 !LDRAW_ORG Model",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
    "",
  ].join("\n");
}

const FAR_BASEPLATE_X = 20_480;
const OFF_THE_LATTICE_LDU = 0.1;
const STRAIGHT_LENGTH_LDU = 320;
const SINGLE_PRECISION_RESIDUAL_LIMIT_LDU = 8192;

function farLayout(): string {
  return [
    "0 Layout with track on a baseplate far from the first",
    "0 Name: far-layout.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    `1 2 ${FAR_BASEPLATE_X} 0 0 1 0 0 0 1 0 0 0 1 3811.dat`,
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    `1 16 ${FAR_BASEPLATE_X} 0 -160 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 ${FAR_BASEPLATE_X + OFF_THE_LATTICE_LDU} 0 160 1 0 0 0 1 0 0 0 1 74746.dat`,
    "",
  ].join("\n");
}

function offLatticeFile(): string {
  return [
    "0 Bricks a hair off the lattice",
    "0 Name: off-lattice.ldr",
    "0 Author: lug-layout import pass (generated)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40.0004 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 80.4 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 -24.4 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\r\n");
}

function bricksFile(name: string, title: string, bricks: ReadonlyArray<string>): string {
  return [
    `0 ${title}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout off-lattice probe (generated)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...bricks.map((placement) => `1 4 ${placement} 3001.dat`),
    "",
  ].join("\r\n");
}

const SQUARE = "1 0 0 0 1 0 0 0 1";
const TURNED_ON_THE_TABLE = "0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107";
const EXACT_BRICKS = [`0 0 0 ${SQUARE}`, `40 0 0 ${SQUARE}`, `80 0 0 ${SQUARE}`];
const LOW_BRICK = `0 0.004 40 ${TURNED_ON_THE_TABLE}`;

async function settledHoverOver(editor: EditorPage, item: string, at: LatticePoint) {
  await editor.hoverPlacementAt(item, at);
  const { yPlates, placement } = await editor.hoverIn("assist");
  return { yPlates, accepted: placement?.accepted, joints: placement?.joints };
}

async function openImportReport(page: Page, file: string): Promise<Locator> {
  await openWorldSection(page);
  const report = page.locator(`.model-import[data-file="${file}"] .model-import-report`);
  await report.locator("> summary").click();
  return report;
}

test("a custom model file imported through the UI says so in a toast that goes by itself without opening the World card, is placed, and comes back with the world after a reload", async ({
  page,
}) => {
  const file = test.info().outputPath("custom-module.ldr");
  await writeFile(file, customModule());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await expect(page.locator(".toast")).toHaveText(/^custom-module\.ldr added/u);
  expect(await page.locator(".world-menu").getAttribute("open")).toBeNull();
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  const placed = await editor.poses();
  expect(placed).toEqual(
    [{ item: imported.item, x: 0, z: 0, yPlates: 0, rot: 0 }].toSorted(byPosition),
  );
  await editor.escape();
  await expect(page.locator(".toast")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("custom-module-placed.png") });
  await editor.saved();

  const reopened = await EditorPage.open(page);
  await expect
    .poll(() => reopened.poses(), { timeout: 180_000, message: "the import comes back" })
    .toEqual(placed);
});

function smallWall(name: string, color: number): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    `1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    `1 ${color} 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    "",
  ].join("\n");
}

const SELF_PLACING = "my-self-placing.ldr";

function selfPlacing(): string {
  return [
    `0 FILE ${SELF_PLACING}`,
    "0 A model that places itself",
    `0 Name: ${SELF_PLACING}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    `1 16 0 -24 0 1 0 0 0 1 0 0 0 1 ${SELF_PLACING}`,
    "",
  ].join("\n");
}

async function dropFiles(
  page: Page,
  files: ReadonlyArray<{ readonly name: string; readonly text: string }>,
  events: ReadonlyArray<"dragover" | "drop">,
): Promise<void> {
  await page.evaluate(
    ({ files: dropped, events: fired }) => {
      const canvas = document.querySelector("canvas.scene");
      if (!canvas) throw new Error("no canvas");
      const box = canvas.getBoundingClientRect();
      const transfer = new DataTransfer();
      for (const { name, text } of dropped) transfer.items.add(new File([text], name));
      for (const type of fired) {
        canvas.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
            clientX: box.left + box.width / 2,
            clientY: box.top + box.height / 2,
          }),
        );
      }
    },
    { files, events },
  );
}

test("several files a builder picks at once are each reported by name in one outcome, in the toast and on the World card: the model added, the empty file refused with its reason, and the shopping list not a model file", async ({
  page,
}) => {
  const wall = test.info().outputPath("my-red-wall.ldr");
  const empty = test.info().outputPath("empty.ldr");
  const notes = test.info().outputPath("shopping-list.txt");
  await writeFile(wall, smallWall("my-red-wall.ldr", 4));
  await writeFile(empty, "");
  await writeFile(notes, "2 baseplates\n4 straights\n");
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  await page.locator("input.model-file-import").setInputFiles([wall, empty, notes]);
  const outcome = page.locator('.toast[data-tone="warn"]');

  await expect(outcome).toHaveText(/^Imported my-red-wall\.ldr, skipped 2 files: /u, {
    timeout: 120_000,
  });
  await expect(outcome).toContainText("empty.ldr: the file is empty");
  await expect(outcome).toContainText(
    "shopping-list.txt isn't a model file: import LDraw (.ldr, .mpd, .dat) or Studio (.io) files",
  );
  await expect(page.locator(".toast")).toHaveCount(1);
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
  const card = menu.locator(".world-outcome");
  await expect(card).toHaveCount(1);
  await expect(card.locator("strong")).toHaveText("Imported my-red-wall.ldr, skipped 2 files");
  await expect(card.locator("span")).toContainText("empty.ldr: the file is empty");
  await expect(card.locator("span")).toContainText(
    "shopping-list.txt isn't a model file: import LDraw (.ldr, .mpd, .dat) or Studio (.io) files",
  );
  await page.screenshot({ path: test.info().outputPath("several-files-outcome.png") });

  await page.locator("input.model-file-import").setInputFiles([notes]);
  await expect(page.locator('.toast[data-tone="warn"]')).toHaveText(
    /^Import shopping-list\.txt: it isn't a model file: import LDraw \(\.ldr, \.mpd, \.dat\) or Studio \(\.io\) files×?$/u,
  );
  await expect(card).toHaveCount(1);
  await expect(card.locator("strong")).toHaveText("Import shopping-list.txt");
  await expect(card.locator("span")).toHaveText(
    "it isn't a model file: import LDraw (.ldr, .mpd, .dat) or Studio (.io) files",
  );
});

test("two model files dropped on the table both come in, neither is dropped where the pointer is, and the outcome says which one is held and that the other is in Your models", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const files = [
    { name: "my-red-wall.ldr", text: smallWall("my-red-wall.ldr", 4) },
    { name: "my-blue-wall.ldr", text: smallWall("my-blue-wall.ldr", 1) },
  ];

  await dropFiles(page, files, ["dragover"]);
  await expect(page.locator(".file-drop-hint")).toHaveText(
    "Drop to import LDraw (.ldr, .mpd, .dat), Studio (.io) or BlueBrick (.bbm) files, or a club folder",
  );
  await dropFiles(page, files, ["drop"]);
  const outcome = page.locator('.toast[data-tone="note"]');

  await expect(outcome).toHaveText(/^Imported 2 models: /u, { timeout: 120_000 });
  await expect(outcome).toContainText(
    "my-blue-wall.ldr is held; my-red-wall.ldr is in Your models",
  );
  await expect(page.locator(".file-drop-hint")).toHaveCount(0);
  expect(await editor.poses()).toEqual([]);
});

async function dropFromDesktop(page: Page, target: Locator, path: string): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("the drop target isn't on screen");
  const session = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const data = { items: [], files: [path], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"] as const) {
    await session.send("Input.dispatchDragEvent", { type, x, y, data });
  }
  await session.detach();
}

test("a model file dropped on the library or the side panel is imported and held, and a dropped folder named like a BlueBrick map opens as a club folder, not as a map", async ({
  page,
}, info) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const wall = info.outputPath("my-garden-wall.ldr");
  await mkdir(info.outputPath("My maps.bbm"), { recursive: true });
  await writeFile(wall, smallWall("my-garden-wall.ldr", 2));
  await writeFile(join(info.outputPath("My maps.bbm"), "my-shed.ldr"), smallWall("shed", 1));

  await dropFromDesktop(page, page.locator(".library"), wall);
  const added = page.locator('.toast[data-tone="note"]');
  await expect(added).toHaveText(/^my-garden-wall\.ldr added/u, { timeout: 120_000 });
  await expect(page.locator(".tool-hud")).toContainText("Placing my-garden-wall.ldr");
  expect(await editor.poses()).toEqual([]);

  await dropFromDesktop(page, page.locator("canvas.scene"), info.outputPath("My maps.bbm"));
  const club = page.locator(".club-library");
  await expect(club.locator(".club-folder")).toHaveText("My maps.bbm", { timeout: 60_000 });
  await expect(club.locator('[data-club-path="my-shed.ldr"]')).toHaveCount(1);

  const shed = info.outputPath("my-shed-wall.ldr");
  await writeFile(shed, smallWall("my-shed-wall.ldr", 6));
  await dropFromDesktop(page, page.locator(".side-panel"), shed);
  await expect(page.locator('.toast[data-tone="note"]').last()).toHaveText(
    /^my-shed-wall\.ldr added/u,
    { timeout: 120_000 },
  );
});

test("a builder who doesn't know where import lives finds it on the welcome card and in Find, and each opens the file picker", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await chooseFromFileMenu(page, "show-starters");
  const welcome = page.locator(".welcome");
  await expect(welcome).toContainText("Bring in an LDraw (.ldr, .mpd, .dat) or Studio (.io) file");

  const fromWelcome = await fileChooserOpenedBy(page, () =>
    welcome.locator('[data-action="import-model"]').click(),
  );
  expect(fromWelcome.isMultiple()).toBe(true);
  await expect(welcome).toHaveCount(0);

  await editor.press("Control+K");
  await page.locator(".cmdk input").fill("import");
  await expect(page.locator(".cmdk [data-index]").first()).toContainText("Import a model file…");
  const fromFind = await fileChooserOpenedBy(page, () =>
    page.locator(".cmdk input").press("Enter"),
  );
  expect(fromFind.isMultiple()).toBe(true);
});

test("a model import that fails names its file in the World section and in its notice", async ({
  page,
}) => {
  const failing = test.info().outputPath(SELF_PLACING);
  await writeFile(failing, selfPlacing());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const failed = `Import ${SELF_PLACING}`;
  const reason = `its submodel ${SELF_PLACING} includes itself`;

  await page.locator("input.model-file-import").setInputFiles(failing);

  const line = page.locator('.world-menu .model-import[data-status="refused"] .world-outcome');
  await expect(line.locator("strong")).toHaveText(failed);
  await expect(line.locator("span")).toHaveText(reason);
  await expect(page.locator(".toast", { hasText: `${failed}: ${reason}` })).toHaveCount(1);
});

test("a custom model imports with the compiler built into the app, and no wasm comes from the part bundle, whatever compiler the bundle names", async ({
  page,
}) => {
  const wasmRequests: string[] = [];
  await page.context().route("**/*.wasm", async (route) => {
    const { pathname } = new URL(route.request().url());
    wasmRequests.push(pathname);
    if (BUNDLE_PATH.test(pathname)) await route.fulfill({ status: HTTP_NOT_FOUND });
    else await route.continue();
  });
  await page.context().route("**/bundle/*/manifest.*.json", (route) =>
    unlessClosed(async () => {
      const response = await fetchOrAbort(route);
      const manifest: { readonly compiler: object } = await response.json();
      await route.fulfill({
        response,
        json: { ...manifest, compiler: { ...manifest.compiler, file: MISSING_BUNDLE_COMPILER } },
      });
    }),
  );
  const file = test.info().outputPath("custom-module.ldr");
  await writeFile(file, customModule());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);

  expect(imported.status, imported.text).toBe("placeable");
  expect(wasmRequests.filter((path) => !APP_WASM_MODULE.test(path))).toEqual([]);
  expect(wasmRequests).toContainEqual(expect.stringMatching(APP_COMPILER));
});

test("a custom model's Import report keeps what a builder reads, its authors, licence, instances and parts, and the import's pipeline figures are in the Stats drawer instead", async ({
  page,
}) => {
  const file = test.info().outputPath("custom-module.ldr");
  await writeFile(file, customModule());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await openWorldSection(page);
  const report = page.locator('.model-import[data-file="custom-module.ldr"] .model-import-report');
  await report.locator("summary").click();
  const stats = page.locator('.editor-hud [aria-label="Last import"]');

  await expect(report).toContainText("lug-layout e2e (generated at test time)");
  await expect(report).toContainText("CC BY 4.0");
  await expect(report.locator("dt", { hasText: "Instances drawn" })).toBeVisible();
  await expect(report.locator("dt", { hasText: "Unique parts" })).toBeVisible();
  for (const pipeline of [
    "compile rounds",
    "KiB fetched",
    "from the bundle",
    "compiled from LDraw",
  ]) {
    await expect(report).not.toContainText(pipeline);
    await expect(stats).toContainText(pipeline);
  }
  await expect(stats).toContainText("custom-module.ldr");
});

test("a user's file with bricks 0.0004, 0.3 and 0.4 LDU off the lattice lists the two the identification leaves as authored in its Import report once under their part, with the count, and their own coordinates behind it", async ({
  page,
}) => {
  const file = test.info().outputPath("off-lattice.ldr");
  await writeFile(file, offLatticeFile());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await openWorldSection(page);
  const report = page.locator('.model-import[data-file="off-lattice.ldr"] .model-import-report');
  await report.locator("> summary").click();
  const offLattice = report.locator('[data-kind="offLattice"]');
  const brick = offLattice.locator("details");

  await expect(offLattice.locator("dt")).toHaveText("Off the lattice");
  await expect(offLattice.locator("dd")).toContainText("2 parts, left where the file puts them");
  await expect(brick.locator("> summary")).toHaveText(["3001 × 2"]);
  await expect(brick.locator("> div")).toHaveCount(2);
  await expect(brick.locator("> div").first()).toBeHidden();
  await brick.locator("> summary").click();
  await expect(brick.locator("> div")).toHaveText(["80.4, 0, 0", "0, -24.4, 0"]);
  await expect(report.locator("dt", { hasText: "Instances drawn" }).locator("+ dd")).toHaveText(
    "4 of 4",
  );
});

test("a custom model with a brick in a colour it was never produced in is still placed, and its Import report names that part and colour as never produced", async ({
  page,
}) => {
  const file = test.info().outputPath("my-glowing-wall.ldr");
  await writeFile(file, glowingWall());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await openWorldSection(page);
  const report = page.locator(
    '.model-import[data-file="my-glowing-wall.ldr"] .model-import-report',
  );
  await report.locator("summary").click();
  const row = report.locator('[data-kind="realElements"]');

  await expect(row).toHaveAttribute("data-level", "never-produced");
  await expect(row.locator('[data-kind="neverProduced"]')).toHaveCount(1);
  await expect(
    row.locator(
      `[data-kind="neverProduced"][data-part="ldraw:3001"][data-color="${GLOW_IN_DARK_OPAQUE}"]`,
    ),
  ).toBeVisible();
});

test("a custom file that defines its own colours draws the bricks in them, a translucent one and a submodel that inherits one included, and its Import report names each colour, the edge a finished one can't draw, the material another can't be drawn with, and the brick the file never colours", async ({
  page,
}) => {
  const file = test.info().outputPath("my-orange-shed.mpd");
  await writeFile(file, shedInItsOwnColours());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
  const report = page.locator('.model-import[data-file="my-orange-shed.mpd"] .model-import-report');
  await report.locator("summary").click();

  await expect(report.locator("dt", { hasText: "Instances drawn" }).locator("+ dd")).toHaveText(
    "8 of 8",
  );
  const colours = report.locator('[data-kind="fileColors"] dd > div');
  await expect(colours).toHaveText([
    "Shed_Orange (500) ×3: drawn in #E8761B, as the file defines it",
    "Window_Tint (501) ×1: drawn in #9BC7E8 at alpha 128, translucent, as the file defines it",
    "Shed_Steel (502) ×1: drawn in #8A8D91, as the file defines it; its EDGE isn't given as an #RRGGBB value, so its edges are drawn uncoloured",
    "Shed_Sparkle (503) ×1: drawn in #C0C0C0, as the file defines it; its MATERIAL \"SPARKLE VALUE #FFFFFF FRACTION 0.2\" isn't one LDraw defines (GLITTER or SPECKLE with a VALUE and FRACTION, GLITTER with a VFRACTION too, or FABRIC), so it's drawn without that material",
  ]);
  await expect(report.locator('[data-kind="mainColor"] dd')).toContainText("3003.dat ×1");
  await expect(report.locator('[data-kind="unknownColor"]')).toHaveCount(0);
});

test("a user's file whose lowest brick, turned on the table, sits 0.004 LDU low rests by the grid offset most of what it stands on shares, so its three exact bricks join a baseplate as they do alone, and the low brick is reported off the lattice", async ({
  page,
}) => {
  const alone = test.info().outputPath("exact-three.ldr");
  const probe = test.info().outputPath("lowest-off.ldr");
  await writeFile(alone, bricksFile("exact-three.ldr", "Three exact bricks", EXACT_BRICKS));
  await writeFile(
    probe,
    bricksFile("lowest-off.ldr", "Lowest brick a hair low", [...EXACT_BRICKS, LOW_BRICK]),
  );
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const exact = await editor.importModel(alone);
  const lowest = await editor.importModel(probe);
  expect([exact.status, lowest.status]).toEqual(["placeable", "placeable"]);
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();

  const exactAlone = await settledHoverOver(editor, exact.item, ORIGIN);
  const withTheLowBrick = await settledHoverOver(editor, lowest.item, ORIGIN);
  await editor.escape();
  expect(exactAlone).toEqual({ yPlates: 0, accepted: true, joints: expect.any(Number) });
  expect(exactAlone.joints).toBeGreaterThan(0);
  expect(withTheLowBrick).toEqual(exactAlone);

  const report = await openImportReport(page, "lowest-off.ldr");
  const offLattice = report.locator('[data-kind="offLattice"] details');
  await expect(report.locator('[data-kind="restTie"]')).toHaveCount(0);
  await expect(offLattice.locator("> summary")).toHaveText(["3001 × 1"]);
  await offLattice.locator("> summary").click();
  await expect(offLattice.locator("> div")).toHaveText(["0, 0.004, 40"]);
});

test("a user's file whose footing splits evenly between two offsets from the 1/16 LDU grid rests as the file puts it, on its lowest brick, and says so in its Import report", async ({
  page,
}) => {
  const file = test.info().outputPath("tied-bricks.ldr");
  await writeFile(
    file,
    bricksFile("tied-bricks.ldr", "One exact brick, one turned a hair low", [
      `0 0 0 ${SQUARE}`,
      LOW_BRICK,
    ]),
  );
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const report = await openImportReport(page, "tied-bricks.ldr");
  const offLattice = report.locator('[data-kind="offLattice"] details');

  await expect(report.locator('[data-kind="restTie"] dd')).toHaveText(
    "Tie: what it stands on splits between 2 offsets from the 1/16 LDU grid, 8 studs each; it rests where the file puts it",
  );
  await expect(offLattice.locator("> summary")).toHaveText(["3001 × 2"]);
  await offLattice.locator("> summary").click();
  await expect(offLattice.locator("> div")).toHaveText(["0, 0, 0", "0, 0.004, 40"]);
});

test("a layout exported layer by layer, imported as a layout, is held as one placement per layer, lands where the file puts each layer, and leaves out a layer that draws nothing", async ({
  page,
}) => {
  const file = test.info().outputPath("layers-export.mpd");
  await writeFile(file, layoutExportedByLayer());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const held = await editor.importLayout(file);
  expect(held.status, held.text).toBe("held");
  expect(held.text).toBe(
    "Holding layers-export.mpd as a layout: 2 models, skipped 1 item: Grid.ldr: it has only comments, no parts",
  );
  await editor.zoom(400);
  await editor.clickAt({ x: 0, z: 0 });
  await editor.escape();

  const poses = await editor.poses();
  const layoutOrigins = await Promise.all(
    poses.map(async ({ item, x, z, yPlates }) => {
      const [shiftX, shiftY, shiftZ] = await editor.frameShift(item);
      return [x + shiftX, yPlates * PLATE_LDU + shiftY, z + shiftZ];
    }),
  );
  expect(poses).toHaveLength(2);
  expect(poses.map(({ item }) => item)).toEqual([
    expect.stringMatching(IMPORT_REF),
    expect.stringMatching(IMPORT_REF),
  ]);
  expect(layoutOrigins[1]).toEqual(layoutOrigins[0]);
  await page.screenshot({ path: test.info().outputPath("layers-export-placed.png") });
});

const FRACTION_YARD = new URL(
  "../../../packages/import/test-data/my-fraction-yard.mpd",
  import.meta.url,
);
const FRACTION_YARD_PIECES = 5;
const FRACTION_YARD_OFFSETS = [
  "shed.ldr by 0.025 studs across",
  "sign.ldr by 0.0219 studs front to back",
];

test("a user's layout pieces authored between whole LDU are all placed and stay placed after the world reopens", async ({
  page,
}) => {
  const file = test.info().outputPath("my-fraction-yard.mpd");
  await writeFile(file, await readFile(FRACTION_YARD));
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const held = await editor.importLayout(file);
  expect(held.status, held.text).toBe("held");
  expect(held.text).not.toContain("Left out");
  await openWorldSection(page);
  for (const offset of FRACTION_YARD_OFFSETS) {
    await expect(page.locator(".model-import")).toContainText(offset);
  }
  await editor.zoom(400);
  await editor.clickAt(ORIGIN);
  await editor.escape();
  await editor.saved();
  const placed = await editor.poses();
  expect(placed).toHaveLength(FRACTION_YARD_PIECES);

  await editor.reload();
  await expect.poll(async () => (await editor.poses()).length).toBe(FRACTION_YARD_PIECES);
  expect(await editor.poses()).toEqual(placed);
  await openWorldSection(page);
  const reopened = page.locator(".model-import");
  await expect(reopened).toContainText("Kept as authored, off the stud grid");
  for (const offset of FRACTION_YARD_OFFSETS) await expect(reopened).toContainText(offset);
});

test("track far from an imported layout's centre is identified from its double-precision transforms, and a piece a tenth of an LDU off, which the identification leaves as authored, is not", async ({
  page,
}) => {
  const file = test.info().outputPath("far-layout.ldr");
  await writeFile(file, farLayout());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();

  const ends = (await editor.trackEnds()).toSorted((a, b) => a.xLdu - b.xLdu);
  expect(ends).toHaveLength(4);
  const [, , west, east] = ends;
  expect(west?.xLdu ?? 0).toBeGreaterThan(SINGLE_PRECISION_RESIDUAL_LIMIT_LDU);
  expect((east?.xLdu ?? 0) - (west?.xLdu ?? 0)).toBe(STRAIGHT_LENGTH_LDU);
  expect(east?.zLdu).toBe(west?.zLdu);
});

const ZIP_LOCAL_HEADER = [0x50, 0x4b, 0x03, 0x04];
const BROKEN_FILES: ReadonlyArray<readonly [string, string | Uint8Array, string]> = [
  ["empty.ldr", "", "Import empty.ldr: the file is empty"],
  [
    "loop.mpd",
    [
      "0 FILE loop.mpd",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr",
      "0 FILE a.ldr",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "0 FILE b.ldr",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr",
      "",
    ].join("\n"),
    "Import loop.mpd: its submodels refer to each other in a loop: a.ldr → b.ldr → a.ldr",
  ],
  ["shopping.ldr", "Milk 2L\nEggs\n", "Import shopping.ldr: 2 of its lines aren't LDraw"],
  [
    "notes.ldr",
    "0 A model I haven't built yet\n0 Author: me\n",
    "Import notes.ldr: it has only comments, no parts",
  ],
  [
    "cut-short.io",
    Uint8Array.from([...ZIP_LOCAL_HEADER, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]),
    "Import cut-short.io: the file is incomplete or damaged · download or copy it again",
  ],
  [
    "renamed.io",
    "0 FILE renamed.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
    "Import renamed.io: it's an LDraw text file, not a Studio file · rename it to .ldr and import it again",
  ],
];

test("a file the importer can't take is named with what's wrong and what to do: an empty file, a submodel loop, a shopping list, comments only, a cut-short and a renamed Studio file", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const said: string[] = [];
  for (const [name, contents] of BROKEN_FILES) {
    const file = test.info().outputPath(name);
    await writeFile(file, contents);
    const refused = await editor.importModel(file);
    said.push(`${refused.status}: ${refused.text}`);
  }

  expect(said).toEqual(BROKEN_FILES.map(([, , text]) => `refused: ${text}`));
  expect(await editor.poses()).toEqual([]);
});

const LOOP_FILE = "my-loop.mpd";

function loopingModel(): string {
  const placed = "1 0 0 0 1 0 0 0 1";
  return [
    `0 FILE ${LOOP_FILE}`,
    "0 Submodels in a loop",
    `0 Name: ${LOOP_FILE}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    `1 4 0 0 0 ${placed} 3001.dat`,
    `1 16 0 -24 0 ${placed} left.ldr`,
    "0 NOFILE",
    "0 FILE left.ldr",
    "0 Left",
    `1 1 0 0 0 ${placed} 3001.dat`,
    `1 16 0 -24 0 ${placed} right.ldr`,
    "0 NOFILE",
    "0 FILE right.ldr",
    "0 Right",
    `1 2 0 0 0 ${placed} 3001.dat`,
    `1 16 0 -24 0 ${placed} left.ldr`,
    "0 NOFILE",
    "",
  ].join("\n");
}

test("a file whose submodels place each other in a loop is refused, naming the loop by its files", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(LOOP_FILE);
  await writeFile(file, loopingModel());
  await page.locator("input.model-file-import").setInputFiles(file);

  await expect(page.locator('.world-menu .model-import[data-status="refused"] p')).toContainText(
    "submodels refer to each other in a loop: left.ldr → right.ldr → left.ldr",
  );
  expect(await editor.poses()).toEqual([]);
});
