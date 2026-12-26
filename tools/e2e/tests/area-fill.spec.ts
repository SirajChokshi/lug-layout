import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, type LatticePoint, type Pose } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const DRAG_STEPS = 8;
const GRID_16_LDU = 16 * 20;
const PATIO_PITCH_X_LDU = 8 * 20;
const PATIO_PITCH_Z_LDU = 4 * 20;
const FILLING = /Filling (\d+) ×/u;

function customShed(): string {
  return [
    "0 Custom shed built for the area fill test",
    "0 Name: fill-shed.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 -20 -24 20 1 0 0 0 1 0 0 0 1 3003.dat",
    "",
  ].join("\n");
}

async function frames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function screenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

async function dragFill(
  editor: EditorPage,
  testInfo: TestInfo,
  name: string,
  from: LatticePoint,
  to: LatticePoint,
): Promise<string> {
  const { page } = editor;
  const a = await editor.screenOf(from);
  const b = await editor.screenOf(to);
  await page.mouse.move(a.sx, a.sy);
  await frames(page);
  await page.mouse.down();
  for (let step = 1; step <= DRAG_STEPS; step++) {
    const t = step / DRAG_STEPS;
    await page.mouse.move(a.sx + (b.sx - a.sx) * t, a.sy + (b.sy - a.sy) * t);
  }
  await frames(page);
  const preview = await editor.toolHint();
  await screenshot(page, testInfo, `${name}-preview`);
  await page.mouse.up();
  await frames(page);
  await screenshot(page, testInfo, `${name}-placed`);
  return preview;
}

function heldPoses(poses: ReadonlyArray<Pose>, item: string): ReadonlyArray<Pose> {
  return poses.filter((pose) => pose.item === item);
}

test("drags a fill of baseplates across a seated one, counts its tile as already there rather than refused, and one undo takes the fill back", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.goTo({ x: 960, z: 320 });
  await editor.zoom(400);
  await editor.placeAt(GREEN_BASEPLATE, { x: 960, z: 320 });
  await editor.press("Shift+G");
  await editor.press("Shift+G");
  await editor.press("Shift+G");
  expect(await editor.toolHint()).toContain("32-stud grid");

  const preview = await dragFill(
    editor,
    testInfo,
    "baseplates",
    { x: 320, z: 320 },
    { x: 1900, z: 340 },
  );
  const filled = await editor.toolHint();
  const placed = heldPoses(await editor.poses(), GREEN_BASEPLATE).map((pose) => pose.x);
  await editor.undo();
  const undone = (await editor.poses()).length;
  await editor.redo();

  expect(preview).toContain("2 to place, 1 already there");
  expect(filled).toContain("Filled 2 ×");
  expect(filled).toContain("1 already there");
  expect(filled).not.toContain("refused");
  expect(placed).toEqual([320, 960, 1600]);
  expect(undone).toBe(1);
  expect((await editor.poses()).length).toBe(3);
});

test("fills a dragged area and the plan's table with a user's own model, at its footprint rounded up to the 16-stud grid", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.goTo({ x: 640, z: 320 });
  await editor.zoom(400);
  const shedFile = testInfo.outputPath("fill-shed.ldr");
  await writeFile(shedFile, customShed());
  const shed = await editor.importModel(shedFile);
  expect(shed.status, shed.text).toBe("placeable");
  await editor.choose(shed.item);
  await editor.press("Shift+G");
  await editor.press("Shift+G");
  expect(await editor.toolHint()).toContain("16-stud grid");

  const preview = await dragFill(editor, testInfo, "custom", { x: 0, z: 0 }, { x: 1260, z: 600 });
  const dragged = heldPoses(await editor.poses(), shed.item);
  await editor.chooseMode("plan");
  await page.locator('[data-action="new-plan"]').click();
  await page.locator('[data-action="add-table"]').click();
  await page.locator('[data-action="fill-tables"]').click();
  await frames(page);
  await screenshot(page, testInfo, "tables-filled");
  const total = heldPoses(await editor.poses(), shed.item).length;

  expect(Number(FILLING.exec(preview)?.[1])).toBe(dragged.length);
  expect(dragged.length).toBeGreaterThan(1);
  for (const pose of dragged) {
    expect([Math.abs((pose.x - (dragged[0]?.x ?? 0)) % GRID_16_LDU), pose.yPlates]).toEqual([0, 0]);
  }
  expect(await editor.toolHint()).toContain(`Filled ${total - dragged.length} ×`);
  expect(total).toBeGreaterThan(dragged.length);
});

function customBaseplate(): string {
  return [
    "0 Custom baseplate built for the area fill test",
    "0 Name: fill-baseplate.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    "",
  ].join("\n");
}

test("fills a table shorter than two of a user's own baseplates edge to edge with smaller plates of its colour", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = testInfo.outputPath("fill-baseplate.ldr");
  await writeFile(file, customBaseplate());
  const own = await editor.importModel(file);
  expect(own.status, own.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(600);
  await editor.chooseMode("plan");
  await editor.drawTable({ x: -640, z: -480 }, { x: 640, z: 480 });
  await editor.escape();
  const [table] = (await editor.plans())[0]?.footprint.tables ?? [];
  expect(table?.rect).toMatchObject({ width: 512, depth: 384 });
  await editor.choose(own.item);
  await page.locator('[data-action="fill-tables"]').click();
  await expect.poll(async () => (await editor.poses()).length).toBe(4);
  await frames(page);
  await screenshot(page, testInfo, "table-leftovers-filled");
  const poses = await editor.poses();

  expect(await editor.toolHint()).toMatch(/Filled 2 × .+ and 2 smaller plates/u);
  expect(heldPoses(poses, own.item)).toHaveLength(2);
  expect(heldPoses(poses, "ldraw:3857@2").map((pose) => pose.yPlates)).toEqual([0, 0]);
  await editor.undo();
  await expect.poll(async () => (await editor.poses()).length).toBe(0);
});

function myTanBaseplate(): string {
  return [
    "0 my-tan-baseplate.ldr",
    "0 Name: my-tan-baseplate.ldr",
    "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 19 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    "",
  ].join("\n");
}

function myPatio(): string {
  return [
    "0 A user's own patio: two 4 x 4 plates",
    "0 Name: my-patio.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 72 -40 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
    "1 72 40 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
    "",
  ].join("\n");
}

test("Fill tables with nothing held names a library baseplate that covers an empty table and lays it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(400);
  await editor.drawTable({ x: 0, z: 0 }, { x: 1280, z: 640 });
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  await editor.chooseMode("plan");
  const fill = page.locator('[data-action="fill-tables"]');
  await expect(fill).toBeEnabled();
  await expect(fill).toHaveText(/^Fill tables with \S+ Baseplate 32 × 32, \S+/u);
  const named = await fill.textContent();
  await fill.click();
  await expect.poll(async () => (await editor.poses()).length).toBe(2);
  const laid = new Set((await editor.poses()).map((pose) => pose.item));
  expect(laid.size).toBe(1);
  expect([...laid][0]).toMatch(/^ldraw:3811@/u);
  await expect(fill).toHaveText(named ?? "");
});

test("Fill tables with nothing held reuses the user's own baseplate already on the table", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  const file = testInfo.outputPath("my-tan-baseplate.ldr");
  await writeFile(file, myTanBaseplate());
  const plate = await editor.importModel(file);
  expect(plate.status, plate.text).toBe("placeable");
  await editor.escape();
  await editor.drawTable({ x: 0, z: 0 }, { x: 1280, z: 640 });
  await editor.placeAt(plate.item, { x: 320, z: 320 });
  await editor.escape();
  await editor.chooseMode("plan");
  const fill = page.locator('[data-action="fill-tables"]');
  await expect(fill).toHaveText(/^Fill tables with .*my-tan-baseplate/u);
  await fill.click();
  await expect.poll(async () => (await editor.poses()).length).toBe(2);
  expect(new Set((await editor.poses()).map((pose) => pose.item))).toEqual(new Set([plate.item]));
});

test("Fill tables with nothing held reuses a user's baseplate hanging half off the table and covers the strips it leaves with smaller plates of its colour", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  const file = testInfo.outputPath("my-tan-baseplate.ldr");
  await writeFile(file, myTanBaseplate());
  const plate = await editor.importModel(file);
  expect(plate.status, plate.text).toBe("placeable");
  await editor.escape();
  await editor.drawTable({ x: 0, z: 0 }, { x: 1280, z: 640 });
  await editor.placeAt(plate.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.chooseMode("plan");
  const held = page.locator("#edit-state");
  const heldBefore = await held.getAttribute("data-held-item");
  const fill = page.locator('[data-action="fill-tables"]');
  await expect(fill).toHaveText(/^Fill tables with .*my-tan-baseplate/u);
  await fill.click();
  await expect.poll(async () => (await editor.poses()).length).toBe(4);
  const poses = await editor.poses();
  const smaller = poses.filter((pose) => pose.item !== plate.item);

  expect(heldPoses(poses, plate.item)).toHaveLength(2);
  expect(smaller.map((pose) => pose.item)).toEqual([
    expect.stringMatching(/^ldraw:\w+@19$/u),
    expect.stringMatching(/^ldraw:\w+@19$/u),
  ]);
  expect(poses.map((pose) => pose.yPlates)).toEqual([0, 0, 0, 0]);
  expect(await held.getAttribute("data-held-item")).toBe(heldBefore);
  await editor.undo();
  await expect.poll(async () => (await editor.poses()).length).toBe(1);
});

test("a fill dragged beside a user's own patio, started off its lattice, butts against the patio and keeps its rows", async ({
  page,
}, testInfo) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.goTo({ x: 0, z: 0 });
  await editor.zoom(200);
  const patioFile = testInfo.outputPath("my-patio.ldr");
  await writeFile(patioFile, myPatio());
  const patio = await editor.importModel(patioFile);
  expect(patio.status, patio.text).toBe("placeable");
  await editor.placeAt(patio.item, { x: 40, z: 60 });
  const [seed] = heldPoses(await editor.poses(), patio.item);
  if (!seed) throw new Error("the patio wasn't placed");

  await dragFill(
    editor,
    testInfo,
    "beside",
    { x: seed.x + PATIO_PITCH_X_LDU + 40, z: seed.z + 20 },
    { x: seed.x + PATIO_PITCH_X_LDU + 400, z: seed.z + 2 * PATIO_PITCH_Z_LDU },
  );
  const filled = heldPoses(await editor.poses(), patio.item).filter(
    (pose) => pose.x !== seed.x || pose.z !== seed.z,
  );
  const offsets = filled.map((pose) => [pose.x - seed.x, pose.z - seed.z] as const);

  expect(filled.length).toBeGreaterThan(1);
  expect(
    offsets.filter(([dx, dz]) => dx % PATIO_PITCH_X_LDU !== 0 || dz % PATIO_PITCH_Z_LDU !== 0),
  ).toEqual([]);
  expect(offsets).toContainEqual([PATIO_PITCH_X_LDU, 0]);
});
