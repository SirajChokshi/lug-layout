import { writeStoredZip } from "@brr/storage/zip";
import { expect, test } from "@playwright/test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const STARTER = new URL("../../../apps/web/starters/train-loop/", import.meta.url);
const LOCAL_HEADER_BYTES = 30;
const CUT_FROM_THE_END = 10;
const COPY_AGAIN = "download or copy it again";

async function starterArchive(): Promise<Uint8Array> {
  const shards = (await readdir(new URL("shards/", STARTER))).toSorted();
  return writeStoredZip([
    { name: "manifest.json", bytes: await readFile(new URL("manifest.json", STARTER)) },
    ...(await Promise.all(
      shards.map(async (name) => ({
        name: `shards/${name}`,
        bytes: await readFile(new URL(`shards/${name}`, STARTER)),
      })),
    )),
  ]);
}

function flippedFirstEntryByte(archive: Uint8Array): Uint8Array {
  const flipped = archive.slice();
  const at = LOCAL_HEADER_BYTES + "manifest.json".length;
  flipped[at] = (flipped[at] ?? 0) ^ 0xff;
  return flipped;
}

test("a world file that can't be read says whether it is empty, cut short, not a world file at all or damaged, and what to do, and leaves the open world alone", async ({
  page,
}) => {
  const archive = await starterArchive();
  const damaged: ReadonlyArray<readonly [string, Uint8Array, string]> = [
    ["empty.brr.zip", new Uint8Array(), `the file is empty · ${COPY_AGAIN}`],
    [
      "half.brr.zip",
      archive.subarray(0, archive.length / 2),
      `the file is incomplete: it was cut short · ${COPY_AGAIN}`,
    ],
    [
      "cut-end.brr.zip",
      archive.subarray(0, archive.length - CUT_FROM_THE_END),
      `the file is incomplete: it was cut short · ${COPY_AGAIN}`,
    ],
    [
      "shopping-list.brr.zip",
      new TextEncoder().encode("Milk 2L\nEggs\n"),
      "it isn't a file Brick Railroad saved",
    ],
    ["flipped.brr.zip", flippedFirstEntryByte(archive), `the file is damaged · ${COPY_AGAIN}`],
  ];
  const editor = await EditorPage.open(page);
  const before = await editor.poses();
  const toasts = page.locator(".toast p");

  const said: string[] = [];
  for (const [name, bytes] of damaged) {
    const file = test.info().outputPath(name);
    await writeFile(file, bytes);
    const dismiss = page.locator(".toast .toast-dismiss");
    while ((await dismiss.count()) > 0) await dismiss.first().click();
    await page.locator('input[aria-label="Import a .brr.zip world"]').setInputFiles(file);
    await expect(toasts).toHaveCount(1);
    said.push((await toasts.first().textContent()) ?? "");
  }

  expect(said).toEqual(damaged.map(([, , reason]) => `Import the world file: ${reason}`));
  expect(await editor.poses()).toEqual(before);
});
