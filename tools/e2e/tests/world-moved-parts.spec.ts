import { expect, test } from "@playwright/test";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";
import { exportedWorld, openWorldFile, rewrittenWorld } from "./world-file.ts";

const BASEPLATE = "ldraw:3811@2";
const OLDER_NUMBERS: Readonly<Record<string, string>> = {
  "ldraw:3811": "ldraw:262",
  "ldraw:74746": "ldraw:2865",
};

function older(ref: string): string {
  return OLDER_NUMBERS[ref] ?? ref;
}

test("a world file saved when the baseplate and the 9V straight had their older LDraw numbers opens with both, following the library's own ~Moved to, and says so", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -480, z: 0 }, { x: 480, z: 0 });
  await editor.escape();
  await editor.escape();
  const placed = await editor.poses();
  const laid = await editor.laidTrack();
  const { files } = await exportedWorld(page);

  await openWorldFile(
    page,
    "older-numbers.brr.zip",
    rewrittenWorld(files, (shard) => ({
      ...shard,
      placements: shard.placements.map((placement) => ({
        ...placement,
        ref: older(placement.ref),
      })),
      track: shard.track.map((record) => ({ ...record, ref: older(record.ref) })),
    })),
  );

  const imported = await page.locator(".world-title-name").textContent();
  await expect(page.locator(".toast p")).toHaveText([
    `Imported world "${imported}": undo history starts again in each world you open; your changes there are saved; Updated from older part numbers (262 is now 3811, 2865 is now 74746).`,
  ]);
  expect(await editor.poses()).toEqual(placed);
  expect(await editor.laidTrack()).toEqual(laid);
});
