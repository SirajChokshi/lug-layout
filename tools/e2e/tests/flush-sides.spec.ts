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
