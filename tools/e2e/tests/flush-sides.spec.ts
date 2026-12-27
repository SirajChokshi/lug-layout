import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const BASEPLATE_SPAN = 32 * STUD;
const SMALL_SPAN = 16 * STUD;
const TOGGLE_KEY = "a";

const HOLED_MODULE = {
  file: "my-holed-module.ldr",
  text: [
    "0 My holed module",
    "0 Name: my-holed-module.ldr",
    "0 Author: Brick Railroad e2e",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 0 150 -24 -80 0 0 1 0 1 0 -1 0 0 3700.dat",
    "1 0 150 -24 80 0 0 1 0 1 0 -1 0 0 3700.dat",
    "1 0 -150 -24 -80 0 0 1 0 1 0 -1 0 0 3700.dat",
    "1 0 -150 -24 80 0 0 1 0 1 0 -1 0 0 3700.dat",
    "",
  ].join("\n"),
};

const NOTCHED_MODULE = {
  file: "my-notched-module.ldr",
  text: [
    "0 My notched module",
    "0 Name: my-notched-module.ldr",
    "0 Author: Brick Railroad e2e",
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 1 0 0 320 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 1 320 0 320 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 0 -80 -24 0 1 0 0 0 1 0 0 0 1 3008.dat",
    "",
  ].join("\n"),
};

const ALONG_X = "0 1 0 -1 0 0 0 0 1";

const CANTILEVER = {
  file: "my-cantilever.ldr",
  text: [
    "0 My cantilever",
    "0 Name: my-cantilever.ldr",
    "0 Author: Brick Railroad e2e",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
    "1 1 120 -8 0 1 0 0 0 1 0 0 0 1 3832.dat",
    "",
  ].join("\n"),
};

const BRICK = {
  file: "my-brick.ldr",
  text: [
    "0 My brick",
    "0 Name: my-brick.ldr",
    "0 Author: Brick Railroad e2e",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n"),
};

const BAR_PAIR = {
  file: "my-bar-pair.ldr",
  text: [
    "0 My bar pair",
    "0 Name: my-bar-pair.ldr",
    "0 Author: Brick Railroad e2e",
    `1 4 -30 -4 1 ${ALONG_X} 87994.dat`,
    `1 4 -30 -4 19 ${ALONG_X} 87994.dat`,
    "",
  ].join("\n"),
};

const BAR = {
  file: "my-bar.ldr",
  text: [
    "0 My bar",
    "0 Name: my-bar.ldr",
    "0 Author: Brick Railroad e2e",
    `1 1 -30 -4 10 ${ALONG_X} 87994.dat`,
    "",
  ].join("\n"),
};

const STEPPED_TILE = {
  file: "my-stepped-tile.ldr",
  text: [
    "0 My stepped tile",
    "0 Name: my-stepped-tile.ldr",
    "0 Author: Brick Railroad e2e",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3070b.dat",
    `1 0 10 4 -5 ${ALONG_X} 87994.dat`,
    "",
  ].join("\n"),
};

const OPEN_EDGE_BAR = {
  file: "my-open-edge-bar.ldr",
  text: [
    "0 My open edge bar",
    "0 Name: my-open-edge-bar.ldr",
    "0 Author: Brick Railroad e2e",
    `1 1 0 -4 15 ${ALONG_X} 87994.dat`,
    "",
  ].join("\n"),
};

async function staysAtCursor(
  editor: EditorPage,
  placedItem: string,
  heldItem: string,
  cursors: ReadonlyArray<readonly [number, number]>,
): Promise<void> {
  await editor.placeAt(placedItem, { x: 0, z: 0 });
  const [placed] = await editor.poses();
  if (!placed) throw new Error(`${placedItem} wasn't placed`);
  for (const [dx, dz] of cursors) {
    await editor.hoverPlacementAt(heldItem, { x: placed.x + dx * STUD, z: placed.z + dz * STUD });
    const hover = await editor.hoverIn("assist");
    const label = `${heldItem} ${dx}, ${dz} studs from ${placedItem}`;
    expect(hover.placement?.accepted, `${label} is accepted`).toBe(true);
    expect(hover.placement?.joints, `${label} counts no join`).toBe(0);
    expect(
      [hover.placement?.pose.x, hover.placement?.pose.z],
      `${label} stays at the cursor`,
    ).toEqual([hover.x, hover.z]);
  }
  await editor.escape();
  await editor.undo();
  expect(await editor.poses()).toEqual([]);
}

async function importModel(
  editor: EditorPage,
  model: { readonly file: string; readonly text: string },
): Promise<string> {
  const file = test.info().outputPath(model.file);
  await writeFile(file, model.text);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  return imported.item;
}

async function besideFlushes(
  page: Page,
  editor: EditorPage,
  placedItem: string,
  heldItem: string,
  span: number,
  endsMeet = true,
): Promise<void> {
  await editor.placeAt(placedItem, { x: 0, z: 0 });
  const [placed] = await editor.poses();
  if (!placed) throw new Error(`${placedItem} wasn't placed`);
  const shift = (await editor.frameShift(heldItem))[0] - (await editor.frameShift(placedItem))[0];
  const flush = { x: placed.x + span - shift, z: placed.z, yPlates: placed.yPlates, rot: 0 };
  const offsets = [
    [1, 0],
    [2, 0],
    [0, 1],
    [1, -1],
    [0, 0],
  ] as const;
  for (const [across, along] of offsets) {
    await editor.hoverPlacementAt(heldItem, {
      x: flush.x + across * STUD,
      z: flush.z + along * STUD,
    });
    const hover = await editor.hoverIn("assist");
    const reach = hover.placement?.assistNeighbourhood.ldu ?? 0;
    expect(STUD * Math.hypot(across, along)).toBeLessThanOrEqual(reach);
    const label = `${heldItem} ${across} across, ${along} along beside ${placedItem}`;
    expect(hover.placement?.accepted, `${label} is accepted`).toBe(true);
    const expected = endsMeet ? flush : { ...flush, z: flush.z + along * STUD };
    expect(hover.placement?.pose, `${label} snaps flush edge to edge`).toEqual(expected);
    expect(hover.placement?.joints, `${label} counts no join`).toBe(0);
  }

  const beyond = Math.floor((hoverReach(await editor.hoverIn("assist")) + STUD) / STUD) * STUD;
  await editor.hoverPlacementAt(heldItem, { x: flush.x + beyond, z: flush.z });
  const far = await editor.hoverIn("assist");
  expect(far.placement?.pose.x, `${heldItem} beyond the reach stays put`).toBe(far.x);

  await editor.page.keyboard.press(TOGGLE_KEY);
  const short = { x: flush.x + STUD, z: flush.z };
  await editor.hoverPlacementAt(heldItem, short);
  const precise = await editor.hoverIn("precise");
  expect(
    [precise.placement?.pose.x, precise.placement?.pose.z],
    `${heldItem} in precise mode stays at the cursor`,
  ).toEqual([short.x, short.z]);
  await page.keyboard.press(TOGGLE_KEY);

  const click = await editor.hoverPlacementAt(heldItem, short);
  await editor.hoverIn("assist");
  await page.mouse.click(click.sx, click.sy);
  await expect.poll(() => editor.poses()).toContainEqual({ item: heldItem, ...flush });
  await editor.undo();
  await editor.undo();
  expect(await editor.poses()).toEqual([]);
}

function hoverReach(hover: Awaited<ReturnType<EditorPage["hoverIn"]>>): number {
  return hover.placement?.assistNeighbourhood.ldu ?? 0;
}

test("baseplates brought beside a placed baseplate snap flush edge to edge in assist mode and stay at the cursor in precise mode", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await besideFlushes(page, editor, BASEPLATE, BASEPLATE, BASEPLATE_SPAN);
  await editor.serveLdrawLibrary();
  const holed = await importModel(editor, HOLED_MODULE);
  await besideFlushes(page, editor, holed, BASEPLATE, BASEPLATE_SPAN / 2 + SMALL_SPAN / 2, false);
});

test("a baseplate brought near another's corner meets it corner to corner, and the plates between them fit the same grid", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  const [placed] = await editor.poses();
  if (!placed) throw new Error("the first baseplate wasn't placed");
  const corner = { x: placed.x - BASEPLATE_SPAN, z: placed.z - BASEPLATE_SPAN };
  for (const [dx, dz] of [
    [1, 0],
    [0, 1],
    [-1, -1],
    [0, 0],
  ] as const) {
    await editor.hoverPlacementAt(BASEPLATE, {
      x: corner.x + dx * STUD,
      z: corner.z + dz * STUD,
    });
    const hover = await editor.hoverIn("assist");
    const label = `a baseplate ${dx}, ${dz} studs off the corner`;
    expect(hover.placement?.accepted, `${label} is accepted`).toBe(true);
    expect(hover.placement?.pose, `${label} meets it corner to corner`).toEqual({
      ...corner,
      yPlates: placed.yPlates,
      rot: 0,
    });
  }
  const grid = [corner, { x: placed.x, z: corner.z }, { x: corner.x, z: placed.z }];
  for (const at of grid) {
    await editor.placeAt(BASEPLATE, at);
    await expect.poll(() => editor.poses()).toContainEqual({ ...placed, ...at });
  }
});

test("a user's own holed module brought beside another, and into an L-shaped module's notch, snaps flush edge to edge in assist mode", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const holed = await importModel(editor, HOLED_MODULE);
  const notched = await importModel(editor, NOTCHED_MODULE);
  await besideFlushes(page, editor, holed, holed, SMALL_SPAN);
  await editor.placeAt(notched, { x: 0, z: 0 });
  const [placed] = await editor.poses();
  if (!placed) throw new Error("my-notched-module.ldr wasn't placed");
  const [px, , pz] = await editor.frameShift(notched);
  const [hx, , hz] = await editor.frameShift(holed);
  const notch = {
    x: placed.x + px + SMALL_SPAN - hx,
    z: placed.z + pz - hz,
    yPlates: placed.yPlates,
    rot: 0,
  };
  for (const [dx, dz] of [
    [1, 0],
    [0, 1],
    [2, 1],
    [0, 0],
  ] as const) {
    await editor.hoverPlacementAt(holed, { x: notch.x + dx * STUD, z: notch.z + dz * STUD });
    const hover = await editor.hoverIn("assist");
    const label = `module ${dx}, ${dz} off the notch`;
    expect(hover.placement?.accepted, `${label} is accepted`).toBe(true);
    expect(hover.placement?.pose, `${label} snaps flush into it`).toEqual(notch);
  }
});

test("a user's own cantilever's overhang and the gap between two bars in one stud cell give no flush edge", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cantilever = await importModel(editor, CANTILEVER);
  const brick = await importModel(editor, BRICK);
  await staysAtCursor(editor, cantilever, brick, [
    [15, 0],
    [16, 0],
  ]);
  const pair = await importModel(editor, BAR_PAIR);
  const bar = await importModel(editor, BAR);
  await staysAtCursor(editor, pair, bar, [
    [4, 0],
    [5, 0],
  ]);
});

test("a bar facing only the open part of a partly covered side snaps flush against it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const tile = await importModel(editor, STEPPED_TILE);
  const bar = await importModel(editor, OPEN_EDGE_BAR);
  await editor.placeAt(tile, { x: 0, z: 0 });
  const [placed] = await editor.poses();
  if (!placed) throw new Error("my-stepped-tile.ldr wasn't placed");
  const flush = { x: placed.x + 2 * STUD, z: placed.z - STUD, yPlates: placed.yPlates, rot: 0 };
  await editor.hoverPlacementAt(bar, { x: flush.x + 2 * STUD, z: flush.z });
  const hover = await editor.hoverIn("assist");
  const label = "bar two studs from the open part of the stepped side";
  expect(hover.placement?.accepted, `${label} is accepted`).toBe(true);
  expect(hover.placement?.pose, `${label} snaps flush against it`).toEqual(flush);
  expect(hover.placement?.joints, `${label} counts no join`).toBe(0);
});
