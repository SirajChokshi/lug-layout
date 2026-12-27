import { Palette } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { PIECE_REF_PREFIX } from "@brr/schema/world";
import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const PALETTE_FILE = new URL("../../asset-pipeline/palette.json", import.meta.url);
const PINNED_OMR = new URL("../../../.cache/omr/", import.meta.url);
const STATION = "2150-1";
const MINIFIG = `omr:${STATION}/2150 - minifig 2.ldr`;
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const PLATFORM_BRICKS = 1;
const PLATFORM_PLATES = 1;
const PLATES_PER_BRICK = 3;

function customPlatform(): string {
  return [
    "0 Station platform built for the assembly test: a course of 2 x 4 bricks under a 4 x 8 plate",
    "0 Name: custom-platform.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "1 72 -40 0 -20 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 72 40 0 -20 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 72 -40 0 20 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 72 40 0 20 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 71 0 -8 0 1 0 0 0 1 0 0 0 1 3035.dat",
    "",
  ].join("\n");
}

async function stationSource(): Promise<{ readonly url: string; readonly bytes: Buffer }> {
  const palette = decodedOrThrow(
    decode(Palette, JSON.parse(await readFile(PALETTE_FILE, "utf8"))),
    "palette",
  );
  const station = palette.models.find((model) => model.name === STATION);
  if (!station) throw new Error(`the palette pins no ${STATION}`);
  return { url: station.source, bytes: await readFile(new URL(station.file, PINNED_OMR)) };
}

test("a set's own minifig, offered as an assembly from the set and found by its title, stands on a custom platform by the studs its feet really have as a piece of the set's file, and is still there and listed by its title after a reload", async ({
  page,
}) => {
  const station = await stationSource();
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.context().route(station.url, (route) => route.fulfill({ body: station.bytes }));
  await editor.zoom(500);
  const platformFile = test.info().outputPath("custom-platform.ldr");
  await writeFile(platformFile, customPlatform());
  const platform = await editor.importModel(platformFile);
  expect(platform.status, platform.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const platformBox = (await editor.footprints()).find(
    (footprint) => footprint.ref === platform.item,
  )?.box;
  if (!platformBox) throw new Error("the placed platform has no footprint");

  await editor.searchPalette("minifig");
  const row = page.locator(`.palette-ranked [data-assembly-item="${MINIFIG}"]`);
  await expect(row).toContainText("Assembly");
  await expect(row).toContainText(`from ${STATION} Train Station (1996)`);
  const minifig = await editor.pickAssembly(MINIFIG);
  expect(minifig.status, minifig.text).toBe("placeable");
  const onThePlatform = await editor.topFaceCentre(platformBox);
  await page.mouse.click(onThePlatform.sx, onThePlatform.sy);
  await expect
    .poll(async () => (await editor.poses()).some((pose) => pose.item === minifig.item))
    .toBe(true);
  await editor.escape();

  const standing = (await editor.poses()).find((pose) => pose.item === minifig.item);
  expect(minifig.item.startsWith(PIECE_REF_PREFIX)).toBe(true);
  expect(standing?.yPlates).toBe(PLATFORM_BRICKS * PLATES_PER_BRICK + PLATFORM_PLATES);
  const recent = page.locator(`.palette-recents [data-recent="${minifig.item}"]`);
  await expect(recent).toContainText("2150 - minifig 2");
  await page.locator(".palette-search").fill("");
  await page.locator('.palette [role="tab"][data-filter="sets"]').click();
  const yours = page.locator('.palette [data-shelf="yours"]');
  await expect(yours).toContainText("custom-platform");
  await expect(yours).not.toContainText("minifig");
  await expect(yours).not.toContainText(STATION);

  await editor.saved();
  await editor.reload();
  expect((await editor.poses()).find((pose) => pose.item === minifig.item)).toEqual(standing);
  await expect(recent).toContainText("2150 - minifig 2");
});
