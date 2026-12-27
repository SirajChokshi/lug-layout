import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, type LatticePoint, type ScreenPoint } from "./editor-page.ts";

const SIX_STUD_STRAIGHT = "ldraw:44336p04@72";
const QUARTER_TURNS = [0, 1, 2, 3] as const;
const TOGGLE_KEY = "a";
const SHOW_JOINS_KEY = "j";
const MARKET_STREET = "omr:10190-1";
const SOLID_MARKERS_DRAWN_PX = 100;
const OPEN_EDGE_DASH_SHARE = 24 / 40;
const MARKERS_DRAWN_PX = SOLID_MARKERS_DRAWN_PX * OPEN_EDGE_DASH_SHARE;

function myCar(): string {
  return [
    "0 A user's own car: a 2 x 4 plate under a 2 x 4 tile roof",
    "0 Name: my-car.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
    "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 87079.dat",
    "",
  ].join("\n");
}

function myShed(): string {
  return [
    "0 A user's own shed: two white bricks under a white plate",
    "0 Name: my-shed.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 15 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 0 -32 0 1 0 0 0 1 0 0 0 1 3020.dat",
    "",
  ].join("\n");
}

function myStreet(): string {
  return [
    "0 A user's own street: a road plate with a car parked on its roadway and a lamp post",
    "0 Name: my-street.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336.dat",
    "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3020.dat",
    "1 15 0 -16 0 1 0 0 0 1 0 0 0 1 87079.dat",
    "1 0 -310 -24 -310 1 0 0 0 1 0 0 0 1 3062b.dat",
    "",
  ].join("\n");
}

function myMirroredStreet(): string {
  return [
    "0 A user's own street drawn mirrored in x: a road plate with a car parked on its roadway",
    "0 Name: my-mirrored-street.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 72 0 0 0 -1 0 0 0 1 0 0 0 1 44336.dat",
    "1 4 -40 -8 0 -1 0 0 0 1 0 0 0 1 3020.dat",
    "1 15 -40 -16 0 -1 0 0 0 1 0 0 0 1 87079.dat",
    "",
  ].join("\n");
}

test("a road plate inside a user's own mirrored street file joins a palette road plate the way the bricks would", async ({
  page,
}) => {
  const file = test.info().outputPath("my-mirrored-street.ldr");
  await writeFile(file, myMirroredStreet());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(SIX_STUD_STRAIGHT, { x: 0, z: 0 });
  await editor.escape();
  const road = (await editor.footprints()).find((entry) => entry.ref === SIX_STUD_STRAIGHT)?.box;
  if (!road) throw new Error("the road plate has no footprint");
  const { wide, deep } = await editor.itemStuds(imported.item);
  const centreX = (road.minX + road.maxX) / 2;
  const centreZ = (road.minZ + road.maxZ) / 2;
  const sides: ReadonlyArray<LatticePoint> = [
    { x: road.maxX + (wide * STUD) / 2, z: centreZ },
    { x: road.minX - (wide * STUD) / 2, z: centreZ },
    { x: centreX, z: road.maxZ + (deep * STUD) / 2 },
    { x: centreX, z: road.minZ - (deep * STUD) / 2 },
  ];
  let joining: { readonly at: LatticePoint; readonly rot: number } | null = null;
  for (const at of sides) {
    for (const rot of QUARTER_TURNS) {
      await editor.aim(imported.item, at, rot);
      const joinedCells = Number(await editor.root.getAttribute("data-snap"));
      if ((await editor.snapState()) !== "snapped" || joinedCells === 0) continue;
      joining = { at, rot: Number(await editor.root.getAttribute("data-ghost-rot")) };
      break;
    }
    if (joining) break;
  }
  if (!joining) throw new Error("no side of the palette road takes the mirrored street's lanes");
  await editor.placeAt(imported.item, joining.at, joining.rot);
  await editor.escape();

  expect(await editor.counter("road-joined")).toBeGreaterThan(0);
  expect(await editor.counter("road-mismatch")).toBe(0);
  expect(await editor.counter("refused")).toBe(0);
  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({
    path: test.info().outputPath("my-mirrored-street-joins-a-palette-road.png"),
  });
});

test("a road plate inside a user's own street file joins a palette road plate the way the bricks would, with a car parked on it", async ({
  page,
}) => {
  const file = test.info().outputPath("my-street.ldr");
  await writeFile(file, myStreet());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  const street = (await editor.footprints()).find((entry) => entry.ref === imported.item)?.box;
  if (!street) throw new Error("the street has no footprint");
  const { wide } = await editor.itemStuds(SIX_STUD_STRAIGHT);
  const half = (wide * STUD) / 2;
  const centreX = (street.minX + street.maxX) / 2;
  const centreZ = (street.minZ + street.maxZ) / 2;
  const sides: ReadonlyArray<LatticePoint> = [
    { x: street.maxX + half, z: centreZ },
    { x: street.minX - half, z: centreZ },
    { x: centreX, z: street.maxZ + half },
    { x: centreX, z: street.minZ - half },
  ];

  let joining: { readonly at: LatticePoint; readonly rot: number } | null = null;
  for (const at of sides) {
    for (const rot of QUARTER_TURNS) {
      await editor.aim(SIX_STUD_STRAIGHT, at, rot);
      const joinedCells = Number(await editor.root.getAttribute("data-snap"));
      if ((await editor.snapState()) !== "snapped" || joinedCells === 0) continue;
      joining = { at, rot: Number(await editor.root.getAttribute("data-ghost-rot")) };
      break;
    }
    if (joining) break;
  }
  if (!joining) throw new Error("no side of the street takes a 6-stud straight's lanes");
  await editor.placeAt(SIX_STUD_STRAIGHT, joining.at, joining.rot);
  await editor.escape();

  expect(await editor.counter("road-joined")).toBeGreaterThan(0);
  expect(await editor.counter("road-mismatch")).toBe(0);
  expect(await editor.counter("refused")).toBe(0);
  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("my-street-joins-a-palette-road.png") });
});

test("a user's own car with a tile roof parks on a palette road plate with no refusal and no overlap, and a road plate held to rest in that road's cells at the same height is refused", async ({
  page,
}) => {
  const file = test.info().outputPath("my-car.ldr");
  await writeFile(file, myCar());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const car = await editor.importModel(file);
  expect(car.status, car.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(SIX_STUD_STRAIGHT, { x: 0, z: 0 });
  await editor.placeAt(car.item, { x: -160, z: 0 });
  await editor.escape();

  expect((await editor.poses()).map((pose) => pose.item).toSorted()).toEqual(
    [car.item, SIX_STUD_STRAIGHT].toSorted(),
  );
  expect(await editor.counter("refused")).toBe(0);
  await expect(page.locator('[data-road="overlap"]')).toHaveText("0");

  await editor.choose(SIX_STUD_STRAIGHT);
  if ((await editor.placementModes()).mode !== "precise") await page.keyboard.press(TOGGLE_KEY);
  await expect.poll(async () => (await editor.placementModes()).mode).toBe("precise");
  const halfOver = await editor.aim(SIX_STUD_STRAIGHT, { x: 320, z: 0 });
  expect(await editor.snapState()).toBe("refused");
  await page.mouse.click(halfOver.sx, halfOver.sy);
  expect(await editor.counter("refused")).toBe(1);
  expect(await editor.poses()).toHaveLength(2);
  await page.screenshot({ path: test.info().outputPath("my-car-parked-on-a-road.png") });
});

async function amberPixels(page: Page): Promise<number> {
  const png = await page.locator("canvas.scene").screenshot();
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], { type: "image/png" }),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas to read the scene back");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let amber = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      if (r > 200 && g > 110 && g < 200 && b < 70) amber++;
    }
    return amber;
  }, png.toString("base64"));
}

test("once a road plate joins a user's own street, open road edges are drawn while Show road joins is on in Build, around Market Street's tiles and a user's own street, and never in Play", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const streetFile = test.info().outputPath("my-street.ldr");
  await writeFile(streetFile, myStreet());
  const street = await editor.importModel(streetFile);
  expect(street.status, street.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(MARKET_STREET, { x: 0, z: 0 });
  await editor.placeAt(street.item, { x: 0, z: 960 }, 1);
  await editor.placeAt(SIX_STUD_STRAIGHT, { x: 640, z: 960 }, 1);
  await editor.escape();
  expect(await editor.counter("road-joined")).toBeGreaterThan(0);
  await page.mouse.move(0, 0);
  const drawnWithJoinsOnAndOff = async () => {
    const on = await amberPixels(page);
    await editor.press(SHOW_JOINS_KEY);
    const off = await amberPixels(page);
    await editor.press(SHOW_JOINS_KEY);
    return on - off;
  };

  const inBuild = await drawnWithJoinsOnAndOff();
  await page.locator('.mode-switch [data-action="play-mode"]').click();
  await expect(page.locator('.mode-switch [data-action="play-mode"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.mouse.move(0, 0);
  const inPlay = await drawnWithJoinsOnAndOff();
  await page.locator('.mode-switch [data-action="build-mode"]').click();
  await page.mouse.move(0, 0);
  const backInBuild = await drawnWithJoinsOnAndOff();

  expect(inBuild).toBeGreaterThan(MARKERS_DRAWN_PX);
  expect(Math.abs(inPlay)).toBeLessThan(MARKERS_DRAWN_PX / 10);
  expect(backInBuild).toBeGreaterThan(MARKERS_DRAWN_PX);
});

const PATCH_REACH_PX = 3;
const STAGE_BORDER_STUDS = 8;
const CONTRAST_LEAST = 3;
const RIM_CONTRAST_LEAST = 2;
const SHED_ZOOM_STEPS = 6;
const ZOOM_STEP = 100;
const FLOOR_FLAT_JUMP = 3;

interface Patch {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly jump: number;
  readonly darkest: number;
}

async function patchAt(page: Page, centre: ScreenPoint, reachPx = PATCH_REACH_PX): Promise<Patch> {
  const png = await page.screenshot({
    clip: {
      x: Math.round(centre.sx - reachPx),
      y: Math.round(centre.sy - reachPx),
      width: 2 * reachPx + 1,
      height: 2 * reachPx + 1,
    },
  });
  return page.evaluate(
    async (bytes) => {
      const bitmap = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2D canvas to read the scene back");
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const sum = [0, 0, 0];
      let jump = 0;
      let darkest = 255;
      const count = data.length / 4;
      for (let y = 0; y < bitmap.height; y++) {
        for (let x = 0; x < bitmap.width; x++) {
          const i = (y * bitmap.width + x) * 4;
          for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (data[i + c] ?? 0);
          const green = data[i + 1] ?? 0;
          darkest = Math.min(darkest, green);
          if (x > 0) jump = Math.max(jump, Math.abs(green - (data[i - 3] ?? 0)));
          if (y > 0) jump = Math.max(jump, Math.abs(green - (data[i - bitmap.width * 4 + 1] ?? 0)));
        }
      }
      return {
        r: (sum[0] ?? 0) / count,
        g: (sum[1] ?? 0) / count,
        b: (sum[2] ?? 0) / count,
        jump,
        darkest,
      };
    },
    [...png],
  );
}

function linearChannel(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance({ r, g, b }: Patch): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

function contrast(one: Patch, other: Patch): number {
  const a = luminance(one);
  const b = luminance(other);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("in the 2D plan the table is the only grid, and a user's own road and white shed stand out from the ground they lie on", async ({
  page,
}) => {
  const file = test.info().outputPath("my-street.ldr");
  await writeFile(file, myStreet());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const street = await editor.importModel(file);
  expect(street.status, street.text).toBe("placeable");
  const shedFile = test.info().outputPath("my-shed.ldr");
  await writeFile(shedFile, myShed());
  const shed = await editor.importModel(shedFile);
  expect(shed.status, shed.text).toBe("placeable");
  await editor.zoom(200);
  await editor.placeAt(street.item, { x: 0, z: 0 });
  await editor.placeAt(shed.item, { x: 0, z: 640 });
  await editor.escape();
  const footprints = await editor.footprints();
  const box = footprints.find((entry) => entry.ref === street.item)?.box;
  const shedBox = footprints.find((entry) => entry.ref === shed.item)?.box;
  if (!box || !shedBox) throw new Error("the street or the shed has no footprint");
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await editor.waitForFarTierAndMeshesSettled();
  await page.mouse.move(0, 0);
  const top = await editor.tableTopY();
  const centreZ = (box.minZ + box.maxZ) / 2;
  const at = (x: number) => editor.screenOfPoint(x, top, centreZ);

  const road = await patchAt(page, await at(box.maxX - STUD));
  const ground = await patchAt(page, await at(box.maxX + 4.5 * STUD), 1);
  const tableGrid = await patchAt(page, await at(box.maxX + 4 * STUD), 24);
  const floorStart = box.maxX + (STAGE_BORDER_STUDS + 6) * STUD;
  const floor = await patchAt(page, await at(floorStart), 24);

  const shedCentre = { x: (shedBox.minX + shedBox.maxX) / 2, z: (shedBox.minZ + shedBox.maxZ) / 2 };
  const shedPoint = await editor.screenOf(shedCentre);
  await page.mouse.move(shedPoint.sx, shedPoint.sy);
  for (let i = 0; i < SHED_ZOOM_STEPS; i++) await page.mouse.wheel(0, -ZOOM_STEP);
  await editor.restingView();
  await editor.waitForFarTierAndMeshesSettled();
  await page.locator("canvas.scene").focus();
  await editor.press("#");
  await page.mouse.move(0, 0);
  const shedEdge = await patchAt(
    page,
    await editor.screenOfPoint(shedCentre.x, top, shedCentre.z),
    120,
  );
  const rim = { ...ground, g: shedEdge.darkest, r: shedEdge.darkest, b: shedEdge.darkest };

  expect(contrast(road, ground)).toBeGreaterThan(CONTRAST_LEAST);
  expect(contrast(rim, ground)).toBeGreaterThan(RIM_CONTRAST_LEAST);
  expect(tableGrid.jump).toBeGreaterThan(FLOOR_FLAT_JUMP);
  expect(floor.jump).toBeLessThanOrEqual(FLOOR_FLAT_JUMP);
  await page.screenshot({ path: test.info().outputPath("plan-one-grid-road-on-ground.png") });
});
