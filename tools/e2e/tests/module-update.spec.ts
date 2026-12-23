import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { EditorPage } from "./editor-page.ts";

function clubStation(name: string, author: string, extra: ReadonlyArray<string>): string {
  return [
    "0 Club station module",
    `0 Name: ${name}`,
    `0 Author: ${author}`,
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 60 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
    ...extra,
    "",
  ].join("\n");
}

async function writeModule(folder: string, name: string, text: string): Promise<string> {
  const path = `${folder}/${name}`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

const PLACES = [
  { x: -400, z: 0 },
  { x: 0, z: 0 },
];

test("a club member's module saved under a new file name by another member offers once, for as long as it stays unanswered, to update the placed copies where they stand, and the library marks which version is on the layout", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  const first = await editor.importModel(
    await writeModule(
      test.info().outputPath("v1"),
      "club-station.ldr",
      clubStation("club-station.ldr", "Priya", []),
    ),
  );
  expect(first.status, first.text).toBe("placeable");
  for (const place of PLACES) await editor.placeAt(first.item, place);
  await editor.escape();
  const before = await editor.poses();

  const renamed = await editor.importModel(
    await writeModule(
      test.info().outputPath("v2"),
      "club-station-v2.ldr",
      clubStation("club-station-v2.ldr", "Dev", ["1 1 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
    ),
  );
  expect(renamed.status, renamed.text).toBe("placeable");
  const offer = page.locator('.toast [data-action="update-placed-copies"]');
  await expect(offer).toHaveCount(1);
  await expect(offer).toHaveText("Update 2 placed copies");
  await expect(
    page.locator(".toast").filter({ has: page.locator('[data-action="update-placed-copies"]') }),
  ).toContainText("club-station-v2.ldr is a renamed new version of club-station.ldr by Priya.");
  await expect(page.locator('[data-action="replace-placed-copies"]')).toHaveCount(0);

  await editor.escape();
  await editor.importModel(
    await writeModule(
      test.info().outputPath("shed"),
      "my-shed.ldr",
      [
        "0 My shed",
        "0 Name: my-shed.ldr",
        "0 Author: Priya",
        "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
        "",
      ].join("\n"),
    ),
  );
  await editor.escape();
  await expect(offer).toHaveCount(1);
  await expect(page.locator(`.palette [data-item="${first.item}"]`)).toContainText("2 placed");
  await expect(page.locator(`.palette [data-item="${renamed.item}"]`)).not.toContainText(
    "on layout",
  );

  await offer.click();
  await expect
    .poll(async () => (await editor.poses()).map((pose) => ({ ...pose, item: first.item })))
    .toEqual(before);
  expect((await editor.poses()).every((pose) => pose.item === renamed.item)).toBe(true);
  await expect(offer).toHaveCount(0);
  await expect(page.locator(`.palette [data-item="${renamed.item}"]`)).toContainText("2 placed");
  await expect(page.locator(`.palette [data-item="${first.item}"]`)).not.toContainText("on layout");
});
