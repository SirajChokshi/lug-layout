import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const NINE_VOLT = "rebrickable-theme:236";
const PLASTIC = "rebrickable-theme:66";
const DARK_GREY = 8;
const DARK_GREY_NINE_VOLT = `${NINE_VOLT}@${DARK_GREY}`;
const NINE_VOLT_PIECES = new Set(["ldraw:74746", "ldraw:74747"]);
const PLASTIC_PIECES = new Set(["ldraw:53401", "ldraw:53400"]);

const USER_RUN = [
  "0 My 9V run",
  "0 Name: my-9v-brush-run.ldr",
  "0 Author: lug-layout e2e, three 9V straights in a row",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 72 -320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 72 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 72 320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "",
].join("\n");

test("the track tool draws with the system picked on it, a run of either system joins a user's own file of 9V straights exactly, and the pick survives a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-9v-brush-run.ldr");
  await writeFile(file, USER_RUN);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(500);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();

  await page.locator('[data-action="draw-track"]').click();
  const panel = page.locator(".track-brush-panel");
  await expect(panel).toHaveAttribute("data-track-brush", NINE_VOLT);
  await panel.locator(`[data-brush="${PLASTIC}"]`).click();
  await expect(panel).toHaveAttribute("data-track-brush", PLASTIC);
  const plastic = await editor.dragTrack({ x: 800, z: 0 }, { x: 480, z: 0 });
  const plasticRefs = (await editor.laidTrack()).map((piece) => piece.ref);

  await panel.locator(`[data-brush="${NINE_VOLT}"]`).click();
  const nineVolt = await editor.dragTrack({ x: -480, z: 0 }, { x: -800, z: 0 });
  const nineVoltRefs = (await editor.laidTrack())
    .slice(plasticRefs.length)
    .map((piece) => piece.ref);

  expect(plastic).toMatchObject({ lastCommit: "joined", openEnds: 2 });
  expect(plasticRefs.length).toBeGreaterThan(0);
  expect(plasticRefs.filter((ref) => !PLASTIC_PIECES.has(ref))).toEqual([]);
  expect(nineVolt).toMatchObject({ joins: plastic.joins + 1, openEnds: 2 });
  expect(nineVoltRefs.length).toBeGreaterThan(0);
  expect(nineVoltRefs.filter((ref) => !NINE_VOLT_PIECES.has(ref))).toEqual([]);

  await panel.locator(`[data-brush="${PLASTIC}"]`).click();
  await editor.reload();
  await page.locator('[data-action="draw-track"]').click();
  await expect(page.locator(".track-brush-panel")).toHaveAttribute("data-track-brush", PLASTIC);
});

test("the systems the track tool can't draw with are named in visible text under its system choice, and that text is the choice's description", async ({
  page,
}) => {
  await EditorPage.open(page);
  await page.locator('[data-action="draw-track"]').click();
  const choice = page.getByRole("radiogroup", { name: "Draw with" });
  const note = page.locator(".track-brush-panel .property-note");

  await expect(note).toBeVisible();
  await expect(note).toHaveText(/^Not drawable: .+\(.+\)$/u);
  await expect(choice).toHaveAccessibleDescription((await note.textContent()) ?? "");
});

test("the library's Track tab lists the current system's pieces at once and follows the inspector, while a search lists every system's pieces named with their system, and third-party pieces a search matches are enabled from the inspector", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const palette = page.locator(".palette");
  const pieces = palette.locator('.palette-pieces [data-item^="track-piece:"]');
  await palette.locator('[role="tab"][data-filter="track"]').click();
  await expect(
    palette.locator('.palette-pieces [data-item="track-piece:ldraw:74746"]'),
  ).toBeVisible();
  await expect(palette.getByRole("radiogroup", { name: "Track system" })).toHaveCount(0);
  await expect(palette.getByRole("checkbox", { name: /Third-party track/u })).toHaveCount(0);

  await editor.chooseTrackSystem(PLASTIC);
  const plasticPieces = await pieces.evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("data-item")),
  );

  await palette.locator(".palette-search").fill("curved");
  const results = palette.locator(".palette-results [data-group]");
  const curved = await results.evaluateAll((rows) =>
    rows.map((row) => [
      row.getAttribute("data-group"),
      row.querySelector("[data-track-brush-tag]")?.textContent ?? null,
    ]),
  );
  await palette
    .locator('.palette-results [data-group="track-piece:ldraw:74747"] .palette-result-main')
    .click();
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await palette.locator(".palette-search").fill("");

  expect(plasticPieces).toEqual(["track-piece:ldraw:53401", "track-piece:ldraw:53400"]);
  expect(curved).toEqual(
    expect.arrayContaining([
      ["track-piece:ldraw:74747", "9V"],
      ["track-piece:ldraw:53400", "RC / Powered Up"],
    ]),
  );
  await expect(page.locator(".tool-hud")).toContainText("9V track, not the RC / Powered Up");
  await expect(pieces).toHaveCount(2);

  await editor.escape();
  await palette.locator('[role="tab"][data-filter="all"]').click();
  await editor.choose("ldraw:3811@2");
  await expect(editor.root).toHaveAttribute("data-mode", "place");
  await expect(page.locator(".track-tool-section")).toHaveCount(0);
  await palette.locator(".palette-search").fill("R56");
  const hidden = palette.locator("[data-hidden-third-party]");
  await expect(hidden).toHaveAttribute("data-hidden-third-party", "1");
  await hidden.getByRole("button", { name: "Open Track settings" }).click();
  await expect(page.locator(".track-tool-section [data-third-party-toggle]")).toBeVisible();
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", "ldraw:3811@2");

  await page.locator(".track-tool-section > summary").click();
  await expect(page.locator(".track-tool-section [data-third-party-toggle]")).toBeHidden();
  await hidden.getByRole("button", { name: "Open Track settings" }).click();
  await expect(page.locator(".track-tool-section [data-third-party-toggle]")).toBeVisible();
  await page.locator(".track-tool-section [data-third-party-toggle]").click();
  await expect(editor.root).toHaveAttribute("data-mode", "place");
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", "ldraw:3811@2");
  const wide = palette.locator('.palette-results [data-group="track-piece:fxbricks:FxTrackR56"]');
  await expect(wide.locator("[data-track-brush-tag]")).toHaveText("Fx Bricks");
  await expect(wide.locator('[data-badge="third-party"]')).toBeVisible();
  await expect(hidden).toHaveCount(0);

  await palette.locator(".palette-search").fill("");
  await expect(
    page.locator('.track-tool-section [data-brush="thirdparty-fxbricks"]'),
  ).toHaveAttribute("aria-checked", "true");
  const thirdParty = palette.locator(
    '.palette-pieces [data-item="track-piece:fxbricks:FxTrackR56"]',
  );
  await thirdParty.click();
  await expect(thirdParty).toHaveAttribute("aria-pressed", "true");

  await palette.locator(".palette-search").fill("curved");
  const official = palette.locator(
    '.palette-results [data-group="track-piece:ldraw:74747"] .palette-result-main',
  );
  await official.click();
  await expect(official).toHaveAttribute("aria-pressed", "true");
  await page.locator(".track-tool-section [data-third-party-toggle]").click();
  await expect(page.locator('.track-tool-section [data-brush="thirdparty-fxbricks"]')).toHaveCount(
    0,
  );
  await expect(official).toHaveAttribute("aria-pressed", "true");
  await expect(editor.root).toHaveAttribute("data-mode", "track");
});

test("the 9V · Dark Grey system lays 9V track in Dark Grey, and the colour is still there after a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await page.locator('[data-action="draw-track"]').click();
  const panel = page.locator(".track-brush-panel");
  await panel.locator(`[data-brush="${DARK_GREY_NINE_VOLT}"]`).click();
  await expect(panel).toHaveAttribute("data-track-brush", DARK_GREY_NINE_VOLT);
  const run = await editor.dragTrack({ x: -480, z: 0 }, { x: 480, z: 0 });
  const laid = (await editor.laidTrack()).map(({ ref, color }) => ({ ref, color }));
  await editor.saved();
  await editor.reload();
  const reopened = (await editor.laidTrack()).map(({ ref, color }) => ({ ref, color }));

  expect(run.lastCommit).toBe("laid");
  expect(laid.length).toBeGreaterThan(0);
  expect(laid).toEqual(laid.map(() => ({ ref: "ldraw:74746", color: DARK_GREY })));
  expect(reopened).toEqual(laid);
});

const LIBRARY_VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];
const STUDS_META = /^\d+(?:\.\d)? × \d+(?:\.\d)? studs · needs \d+(?:\.\d)?-deep table$/u;
const META_SEPARATOR = " · ";
const TABLE_DEPTH = /^needs \d+(?:\.\d)?-deep table$/u;
const SVG_SKETCH = /^data:image\/svg\+xml,/u;
const RENDERED_THUMBNAIL = /^data:image\/png;base64,/u;
const NINE_VOLT_OVAL = "track-blueprint:oval:ldraw:74746";

for (const viewport of LIBRARY_VIEWPORTS) {
  test(`at ${viewport.width}×${viewport.height} the library lists a picked system's blueprints under a Blueprints heading above its single pieces, each with its rendered thumbnail and its size in studs, all in view without scrolling`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const editor = await EditorPage.open(page);
    const palette = page.locator(".palette");
    await palette.locator('[role="tab"][data-filter="track"]').click();
    await editor.chooseTrackSystem(NINE_VOLT);
    const group = palette.locator('section[aria-label="Track blueprints"]');
    const blueprints = group.locator('[data-item^="track-blueprint:"]');
    const pieces = palette.locator('section[aria-label="Single track pieces"]');

    await expect(group.locator(".palette-shelf-title")).toContainText("Blueprints");
    expect(await blueprints.count()).toBeGreaterThan(0);
    const tiles = () =>
      blueprints.evaluateAll((buttons) =>
        buttons.map((button) => ({
          thumbnail: button.querySelector("img.palette-thumb")?.getAttribute("src") ?? "",
          size: button.querySelector(".catalog-meta")?.textContent?.trim() ?? "",
        })),
      );
    await expect
      .poll(async () =>
        (await tiles()).filter(({ thumbnail }) => !RENDERED_THUMBNAIL.test(thumbnail)),
      )
      .toEqual([]);
    expect((await tiles()).filter(({ size }) => !STUDS_META.test(size))).toEqual([]);
    for (const tile of await blueprints.all()) await expect(tile).toBeInViewport({ ratio: 1 });
    const groupBox = await group.boundingBox();
    const piecesBox = await pieces.boundingBox();
    expect(groupBox && piecesBox && groupBox.y + groupBox.height <= piecesBox.y).toBe(true);
  });
}

test("a blueprint found by search shows its parts rendered in the library and its plan sketch in its hotbar slot", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.chooseTrackSystem(NINE_VOLT);
  const tileMeta =
    (
      await page
        .locator(
          `.palette section[aria-label="Track blueprints"] [data-item="${NINE_VOLT_OVAL}"] .catalog-meta`,
        )
        .textContent()
    )?.trim() ?? "";
  const tableDepth = tileMeta.split(META_SEPARATOR).at(-1) ?? "";
  expect(tableDepth).toMatch(TABLE_DEPTH);
  await editor.searchPalette("oval");
  const result = page.locator(`.palette-results [data-group="${NINE_VOLT_OVAL}"]`);
  const thumbnail = result.locator(`img.palette-thumb[data-thumb="${NINE_VOLT_OVAL}"]`);

  await expect(result.locator(".palette-result-meta > span").last()).toHaveText(tileMeta);
  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  await find.locator(".cmdk-input").fill("oval");
  await expect(
    find.locator(`.cmdk-result[data-result="item:${NINE_VOLT_OVAL}"] .cmdk-result-meta`),
  ).toContainText(tableDepth);
  await page.keyboard.press("Escape");
  await expect(find).toBeHidden();
  await expect.poll(() => thumbnail.getAttribute("src")).toMatch(RENDERED_THUMBNAIL);
  await result.locator(".palette-result-main").click();
  await editor.clickAt({ x: 0, z: 0 });
  const slot = page.locator(`.hotbar .hotbar-slot[data-item="${NINE_VOLT_OVAL}"]`);
  await expect(slot.locator("img.hotbar-sketch")).toHaveAttribute("src", SVG_SKETCH);
});
