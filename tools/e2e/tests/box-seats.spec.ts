import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, type DumpedPlacementHover, type ScreenPoint } from "./editor-page.ts";

const ORIGIN = { x: 0, z: 0 };
const OVERVIEW_ZOOM = 300;
const CLOSE_ZOOM = -600;
const ORBIT_PX = 300;
const SEAT_TIMEOUT_MS = 30_000;
const GLASS_SEAT_PLATES = 6;
const IDENTITY = "1 0 0 0 1 0 0 0 1";
const HALF_TURN = "-1 0 0 0 1 0 0 0 -1";

const PINNED_LIBRARY = new URL("../../../.cache/ldraw/", import.meta.url);
const GEOMETRY_LINE = /^[1-5] /u;

interface DoorCase {
  readonly name: string;
  readonly door: string;
  readonly glass: string;
  readonly custom: boolean;
}

const DOORS: ReadonlyArray<DoorCase> = [
  { name: "left", door: "4181", glass: `1 43 0 0 0 ${IDENTITY} 4183.dat`, custom: false },
  { name: "right", door: "4182", glass: `1 43 0 0 60 ${HALF_TURN} 4183.dat`, custom: false },
  { name: "custom", door: "4181", glass: `1 43 0 0 0 ${IDENTITY} 4183.dat`, custom: true },
];

async function geometryOf(part: string): Promise<ReadonlyArray<string>> {
  const text = await readFile(new URL(`parts/${part}.dat`, PINNED_LIBRARY), "utf8");
  return text.split(/\r?\n/u).filter((line) => GEOMETRY_LINE.test(line));
}

function ownPart(
  name: string,
  from: string,
  snap: string,
  geometry: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    `0 FILE ${name}`,
    `0 Custom part ${name} written for the box seat test`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LDRAW_ORG Unofficial_Part",
    `0 !HISTORY 2026-12-22 [lug-layout] Modified from LDraw ${from}: renamed`,
    "0 BFC CERTIFY CCW",
    snap,
    ...geometry,
    "3 16 0 12 0 2 12 0 0 12 2",
    "0 NOFILE",
  ];
}

async function ownModel(
  name: string,
  lines: ReadonlyArray<string>,
  part: string,
  from: string,
  snap: string,
): Promise<string> {
  return [
    `0 FILE ${name}`,
    `0 ${name}`,
    ...lines,
    "0 NOFILE",
    ...ownPart(part, from, snap, await geometryOf(from)),
    "",
  ].join("\n");
}

function coachWall(door: string): string {
  return [
    "0 Coach side wall: a train door beside a stack of 2 x 4 bricks",
    "0 Name: coach-wall.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    `1 4 0 0 0 ${IDENTITY} ${door}.dat`,
    ...[96, 72, 48, 24, 0].map((y) => `1 15 0 ${y} 100 0 0 1 0 1 0 -1 0 0 3001.dat`),
    "",
  ].join("\n");
}

function coachGlass(line: string): string {
  return [
    "0 Coach door glass",
    "0 Name: coach-glass.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    line,
    "",
  ].join("\n");
}

async function faceTheDoor(editor: EditorPage, page: Page): Promise<void> {
  await editor.zoomAt(ORIGIN, CLOSE_ZOOM);
  const box = await page.locator("canvas.scene").boundingBox();
  if (!box) throw new Error("the scene canvas has no box to orbit from");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2 + 200;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x + ORBIT_PX, y, { steps: 6 });
  await page.mouse.up({ button: "right" });
  await editor.waitForFarTierAndMeshesSettled();
}

async function settledHover(editor: EditorPage, page: Page): Promise<DumpedPlacementHover | null> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  let hover: DumpedPlacementHover | null = null;
  await expect
    .poll(async () => {
      hover = await editor.hoverPlacement();
      return hover === null || (hover.settled && hover.turnSettled);
    })
    .toBe(true);
  return hover;
}

async function doorWindow(editor: EditorPage, page: Page): Promise<ScreenPoint> {
  const footprint = (await editor.footprints())[0]?.box;
  if (!footprint) throw new Error("the coach wall has no footprint");
  const centre = await editor.screenOfPoint(
    (footprint.minX + footprint.maxX) / 2,
    footprint.maxY / 2,
    (footprint.minZ + footprint.maxZ) / 2,
  );
  for (let dy = -120; dy <= 120; dy += 12) {
    for (let dx = -120; dx <= 120; dx += 12) {
      const point = { sx: centre.sx + dx, sy: centre.sy + dy };
      await page.mouse.move(point.sx, point.sy);
      const hover = await settledHover(editor, page);
      if (hover?.accepted && hover.joints > 0) return point;
    }
  }
  throw new Error("no point on the coach wall seats the glass");
}

for (const { name, door, glass, custom } of DOORS) {
  test(`a custom coach wall's ${name} train door takes a custom glass into its window by their box seats, and keeps it there after a reload`, async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await editor.serveLdrawLibrary();
    await editor.zoom(OVERVIEW_ZOOM);
    const wallFile = test.info().outputPath(custom ? "coach-wall.mpd" : "coach-wall.ldr");
    const glassFile = test.info().outputPath(custom ? "coach-glass.mpd" : "coach-glass.ldr");
    if (custom) {
      const wallLines = coachWall("my-coach-door")
        .split("\n")
        .filter((line) => line.startsWith("1 "));
      await writeFile(
        wallFile,
        await ownModel(
          "coach-wall.ldr",
          wallLines,
          "my-coach-door.dat",
          door,
          "0 !LDCAD SNAP_GEN [group=myCoachWindow] [gender=F] [bounding=box 5 32 24] [match=group] [pos=4 36 30] [mirror=corZ]",
        ),
      );
      await writeFile(
        glassFile,
        await ownModel(
          "coach-glass.ldr",
          [`1 43 0 0 0 ${IDENTITY} my-coach-pane.dat`],
          "my-coach-pane.dat",
          "4183",
          "0 !LDCAD SNAP_GEN [group=myCoachWindow] [gender=M] [bounding=box 2 32 20] [match=group] [pos=4 36 30]",
        ),
      );
    } else {
      await writeFile(wallFile, coachWall(door));
      await writeFile(glassFile, coachGlass(glass));
    }
    const wall = await editor.importModel(wallFile);
    expect(wall.status, wall.text).toBe("placeable");
    await editor.clickAt(ORIGIN);
    await editor.escape();
    const pane = await editor.importModel(glassFile);
    expect(pane.status, pane.text).toBe("placeable");
    await faceTheDoor(editor, page);

    const window = await doorWindow(editor, page);
    await expect
      .poll(
        async () => {
          await page.mouse.move(window.sx, window.sy);
          const hover = await editor.hoverPlacement();
          return { accepted: hover?.accepted, joints: hover?.joints };
        },
        { timeout: SEAT_TIMEOUT_MS },
      )
      .toEqual({ accepted: true, joints: 1 });
    const seat = (await editor.hoverPlacement())?.pose;
    await page.mouse.click(window.sx, window.sy);
    await editor.escape();

    const seated = async () => (await editor.poses()).find((pose) => pose.item !== wall.item);
    const placed = await seated();
    expect(placed).toMatchObject({ x: seat?.x, z: seat?.z, yPlates: seat?.yPlates });
    const wallPose = (await editor.poses()).find((pose) => pose.item === wall.item);
    expect((placed?.yPlates ?? 0) - (wallPose?.yPlates ?? 0)).toBe(GLASS_SEAT_PLATES);
    await editor.saved();
    await editor.reload();
    expect(await seated()).toEqual(placed);
  });
}
