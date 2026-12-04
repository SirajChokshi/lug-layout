import { PLATE_LDU } from "@brr/math";
import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, byPosition } from "./editor-page.ts";

const IMPORT_REF = /^import:[0-9a-f]{64}$/u;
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

const FAR_BASEPLATE_X = 20_480;
const AUTHORING_DUST_LDU = 0.0009;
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
    `1 16 ${FAR_BASEPLATE_X + AUTHORING_DUST_LDU} 0 160 1 0 0 0 1 0 0 0 1 74746.dat`,
    "",
  ].join("\n");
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
  await expect(page.locator(".world-name")).toHaveAttribute("data-save", "saved");

  const reopened = await EditorPage.open(page);
  await expect
    .poll(() => reopened.poses(), { timeout: 180_000, message: "the import comes back" })
    .toEqual(placed);
});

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

test("a model import that fails names its file in the World menu and in its notice", async ({
  page,
}) => {
  const failing = test.info().outputPath(SELF_PLACING);
  await writeFile(failing, selfPlacing());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const failed = `Import ${SELF_PLACING}`;

  await page.locator("input.model-file-import").setInputFiles(failing);

  await expect(page.locator('.world-menu .model-import[data-status="refused"] p')).toContainText(
    `${failed}: `,
  );
  await expect(page.locator(".toast", { hasText: `${failed}: ` })).toHaveCount(1);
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
  await page.context().route("**/bundle/*/manifest.json", async (route) => {
    const response = await route.fetch();
    const manifest: { readonly compiler: object } = await response.json();
    await route.fulfill({
      response,
      json: { ...manifest, compiler: { ...manifest.compiler, file: MISSING_BUNDLE_COMPILER } },
    });
  });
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
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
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

test("a custom model with a brick in a colour it was never produced in is still placed, and its Import report names that part and colour as never produced", async ({
  page,
}) => {
  const file = test.info().outputPath("my-glowing-wall.ldr");
  await writeFile(file, glowingWall());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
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

test("track far from an imported layout's centre is identified from its double-precision transforms, and dust beyond the residual is not", async ({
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
