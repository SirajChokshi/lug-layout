import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { readWorldArchive, worldArchiveFiles } from "@brr/schema/world";
import { readZip, writeStoredZip } from "@brr/storage/zip";
import { EditorPage, TRACK_ITEM, chooseFromFileMenu } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const IMPORTS = "imports/";
const OLDER_NUMBERS: Readonly<Record<string, string>> = {
  "ldraw:3811": "ldraw:262",
  "ldraw:74746": "ldraw:2865",
};

function older(ref: string): string {
  return OLDER_NUMBERS[ref] ?? ref;
}

async function exportedWorld(page: Page): Promise<ReadonlyMap<string, Uint8Array>> {
  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, "export-world");
  const exported = test.info().outputPath("exported.brr.zip");
  await (await download).saveAs(exported);
  const zip = await readZip(new Uint8Array(await readFile(exported)));
  if (!zip.ok) throw new Error("the exported world isn't a zip");
  return zip.value;
}

function withOlderNumbers(
  files: ReadonlyMap<string, Uint8Array>,
): ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }> {
  const texts = new Map(
    [...files]
      .filter(([name]) => !name.startsWith(IMPORTS))
      .map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
  );
  const archive = readWorldArchive(texts);
  if (!archive.ok) throw new Error("the exported world doesn't read back");
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) => ({ ...placement, ref: older(placement.ref) })),
    track: shard.track.map((record) => ({ ...record, ref: older(record.ref) })),
  }));
  return [
    ...worldArchiveFiles({ ...archive.value, shards }).map(({ name, text }) => ({
      name,
      bytes: new TextEncoder().encode(text),
    })),
    ...[...files]
      .filter(([name]) => name.startsWith(IMPORTS))
      .map(([name, bytes]) => ({ name, bytes })),
  ];
}

function noticesWhenOpeningShows(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(
    () =>
      new Promise<ReadonlyArray<string>>((resolve) => {
        new MutationObserver((_records, observer) => {
          const notices = [...document.querySelectorAll(".toast p")].map(
            (p) => p.textContent ?? "",
          );
          if (!notices.some((text) => text.startsWith("Opening"))) return;
          observer.disconnect();
          resolve(notices);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      }),
  );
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
  const file = test.info().outputPath("older-numbers.brr.zip");
  await writeFile(file, writeStoredZip(withOlderNumbers(await exportedWorld(page))));
  const root = page.locator(".editor");
  const open = (await root.getAttribute("data-world")) ?? "";

  const noticesWhenOpening = noticesWhenOpeningShows(page);
  await page.locator('input[aria-label="Import a .brr.zip world"]').setInputFiles(file);

  expect((await noticesWhenOpening).filter((text) => text.startsWith("Exported"))).toEqual([]);
  await expect(root).not.toHaveAttribute("data-world", open);
  const imported = await page.locator(".world-title-name").textContent();
  await expect(page.locator(".toast p", { hasText: "Imported world" })).toHaveText(
    `Imported world "${imported}": Updated from older part numbers (262 is now 3811, 2865 is now 74746).`,
  );
  expect(await editor.poses()).toEqual(placed);
  expect(await editor.laidTrack()).toEqual(laid);
});
