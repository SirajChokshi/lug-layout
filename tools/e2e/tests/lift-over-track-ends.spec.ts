import { writeStoredZip } from "@brr/storage/zip";
import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const LEVEL_CROSSING = "omr:10128-1";
const ROW_Z = 320;
const PLATE_XS = [320, 960, 1600, 2240, 2880] as const;
const ZOOM_OUT = 600;
const ROAD_ALONG_THE_TRACK = 1;

const STUDIO_PARTS = [
  [2, 0, 0, 0, "1 0 0 0 1 0 0 0 1", "3811.dat", "3811"],
  [16, -160, -8, 0, "1 0 0 0 1 0 0 0 1", "74746.dat", "2865"],
  [16, 160, -8, 0, "1 0 0 0 1 0 0 0 1", "74746.dat", "2865"],
  [71, 310, -24, -200, "0 0 1 0 1 0 -1 0 0", "3700.dat", "3700"],
  [71, 310, -24, 200, "0 0 1 0 1 0 -1 0 0", "3700.dat", "3700"],
  [71, -310, -24, -200, "0 0 1 0 1 0 -1 0 0", "3700.dat", "3700"],
  [71, -310, -24, 200, "0 0 1 0 1 0 -1 0 0", "3700.dat", "3700"],
  [0, 320, -14, -200, "1 0 0 0 1 0 0 0 1", "2780.dat", "2780"],
  [0, 320, -14, 200, "1 0 0 0 1 0 0 0 1", "2780.dat", "2780"],
  [4, 0, -24, -180, "1 0 0 0 1 0 0 0 1", "3001.dat", "3001"],
  [4, 0, -48, -180, "1 0 0 0 1 0 0 0 1", "3001.dat", "3001"],
  [72, 0, -56, -180, "1 0 0 0 1 0 0 0 1", "3020.dat", "3020"],
  [14, 30, -64, -190, "1 0 0 0 1 0 0 0 1", "3024.dat", "3024"],
] as const;

const ROAD_MODULE = [
  "0 My road module",
  "0 Name: my-road-module.ldr",
  "0 Author: Brick Railroad e2e",
  "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
  "1 4 -280 -24 -300 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

const WALL_MODULE = [
  "0 My wall module",
  "0 Name: my-wall-module.ldr",
  "0 Author: Brick Railroad e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 4 0 -24 -20 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 0 -48 -20 0 0 1 0 1 0 -1 0 0 3001.dat",
  "",
].join("\n");

function signalBoxModule(): Uint8Array {
  const name = "my-signal-box-module.io";
  const header = [
    `0 FILE ${name}`,
    "0 My signal box module",
    `0 Name:  ${name}`,
    "0 Author:  Brick Railroad e2e",
    "0 CustomBrick",
    `0 NumOfBricks:  ${STUDIO_PARTS.length}`,
  ];
  const placed = (line: (part: (typeof STUDIO_PARTS)[number]) => string): string =>
    [...header, ...STUDIO_PARTS.map(line), "0 NOFILE", ""].join("\r\n");
  const bricklink = [...new Map(STUDIO_PARTS.map((part) => [part[5], part[6]]))].flatMap(
    ([file, item]) => [`0 FILE ${file}`, `0 Name:  ${file}`, `0 BL_Item_No ${item}`, "0 NOFILE"],
  );
  const utf8 = new TextEncoder();
  return writeStoredZip([
    { name: ".info", bytes: utf8.encode(JSON.stringify({ version: "2.2.12_1" })) },
    {
      name: "modelv2.ldr",
      bytes: utf8.encode(
        placed(
          ([colour, x, y, z, matrix, file]) =>
            `11 ${colour} 3 False 0 ${x} ${y} ${z} ${matrix} ${file}`,
        ),
      ),
    },
    {
      name: "model.ldr",
      bytes: utf8.encode(
        placed(([colour, x, y, z, matrix, file]) => `1 ${colour} ${x} ${y} ${z} ${matrix} ${file}`),
      ),
    },
    { name: "model2.ldr", bytes: utf8.encode([...bricklink, ""].join("\r\n")) },
    { name: "errorPartList.err", bytes: new Uint8Array(0) },
  ]);
}

function at(x: number): LatticePoint {
  return { x, z: ROW_Z };
}

async function heldOffer(editor: EditorPage, item: string, target: LatticePoint, rot = 0) {
  await editor.hoverPlacementAt(item, target);
  await editor.turnGhostTo(rot);
  const hover = await editor.hoverIn("assist");
  const lifts = (hover.placement?.lifts ?? []).map(({ pose }) => [pose.x, pose.z]);
  const shown = (await editor.toolHud()).replace(/\s+/gu, " ");
  return { pose: [hover.placement?.pose.x, hover.placement?.pose.z], lifts, shown };
}

async function expectHud(editor: EditorPage, message: string): Promise<void> {
  await expect.poll(async () => (await editor.toolHud()).replace(/\s+/gu, " ")).toContain(message);
}

test("a model on its own baseplate takes the table plate a laid 9V end tongue reaches into, its track joining the end, while a swap that would leave a laid piece unsupported is withheld and names it", async ({
  page,
}) => {
  const io = test.info().outputPath("my-signal-box-module.io");
  const road = test.info().outputPath("my-road-module.ldr");
  const wall = test.info().outputPath("my-wall-module.ldr");
  await writeFile(io, signalBoxModule());
  await writeFile(road, ROAD_MODULE);
  await writeFile(wall, WALL_MODULE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.getByRole("button", { name: "2D plan" }).click();
  await editor.zoom(ZOOM_OUT);
  for (const x of PLATE_XS) await editor.placeAt(BASEPLATE, at(x));
  await editor.escape();
  await editor.press("t");
  await editor.dragTrack(at(0), at(1280));
  await editor.escape();
  await editor.escape();

  const module = await editor.importModel(io);
  expect(module.status, module.text).toBe("placeable");
  const beside = await heldOffer(editor, module.item, at(1600));
  expect(beside).toMatchObject({ pose: [1600, ROW_Z], lifts: [[1600, ROW_Z]] });
  await expectHud(editor, "Click replaces 1 plate");
  const point = await editor.screenOf(at(1600));
  await page.mouse.click(point.sx, point.sy);
  await expect
    .poll(async () =>
      (await editor.trackEnds())
        .map(({ xLdu, zLdu }) => [xLdu, zLdu])
        .toSorted(([a], [b]) => (a ?? 0) - (b ?? 0)),
    )
    .toEqual([
      [0, ROW_Z],
      [1920, ROW_Z],
    ]);

  await editor.escape();
  await editor.press("t");
  await editor.dragTrack(at(1920), at(2560));
  await editor.escape();
  await editor.escape();
  const crossing = await heldOffer(editor, LEVEL_CROSSING, at(2880));
  expect(crossing).toMatchObject({ lifts: [[2880, ROW_Z]] });

  const roadModule = await editor.importModel(road);
  expect(roadModule.status, roadModule.text).toBe("placeable");
  const overRoadway = await heldOffer(editor, roadModule.item, at(320), ROAD_ALONG_THE_TRACK);
  expect(overRoadway.lifts).toEqual([]);
  await expectHud(
    editor,
    "Can't replace 3811 Baseplate 32 × 32, Green (16 studs right and 16 studs forward from the layout's starting point) under it: it holds up the Train Track 9V Straight laid there. To place this, move that track off it first",
  );

  const wallModule = await editor.importModel(wall);
  expect(wallModule.status, wallModule.text).toBe("placeable");
  const throughWall = await heldOffer(editor, wallModule.item, at(320));
  expect(throughWall.lifts).toEqual([]);
  await expectHud(editor, "Crosses the Train Track 9V Straight laid there");
  expect(throughWall.shown).not.toContain("Overlaps 3811");
  expect(await editor.toolHud()).not.toContain("Overlaps 3811");
});
