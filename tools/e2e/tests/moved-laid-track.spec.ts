import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, nearestLattice, type LatticePoint } from "./editor-page.ts";

const HALT_FILE = "my-halt-and-platform.ldr";
const HALT = [
  "0 My halt and platform, a user's own 9V run beside a platform",
  `0 Name: ${HALT_FILE}`,
  "0 Author: lug-layout e2e (generated at test time)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 2 0 0 160 1 0 0 0 1 0 0 0 1 3811.dat",
  "",
].join("\n");
const EAST = 0;
const HALT_AT: LatticePoint = { x: -400, z: 0 };
const WEST_TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: -800, z: -400 },
  { x: 0, z: 400 },
];
const EAST_TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: 0, z: -400 },
  { x: 800, z: 400 },
];
const DRAG_STEPS = 8;
const TABLE_FRONT_LDU = 480;

test("laid track drawn off a user's own halt says while it is moved that it would stand across a table seam or overhang the tables, as the plan's rows then list, and drops there", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(HALT_FILE);
  await writeFile(file, HALT);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.drawTable(...WEST_TABLE);
  await editor.drawTable(...EAST_TABLE);
  await editor.placeAt(imported.item, HALT_AT);
  await editor.escape();
  const east = (await editor.trackEnds()).find((end) => end.heading === EAST);
  if (!east) throw new Error("my halt has no east end");
  const from = nearestLattice(east);
  await editor.press("t");
  await editor.dragTrack(from, { x: from.x + 320, z: from.z });
  await editor.escape();
  const laid = await editor.laidTrack();
  expect(laid).toHaveLength(1);
  const grab: LatticePoint = { x: from.x + 160, z: from.z };
  expect(await editor.select(grab)).toMatch(/^track-piece:/u);
  const start = await editor.screenOf(grab);
  await page.mouse.move(start.sx, start.sy);
  await page.mouse.down();
  const holdAt = async (target: LatticePoint) => {
    const at = await editor.screenOf(target);
    await page.mouse.move(at.sx, at.sy, { steps: DRAG_STEPS });
    await expect.poll(() => editor.toolHint()).toContain("Moving 1 track piece");
    const checks = page.locator("details.layout-checks [data-checks-held]");
    return (await checks.count()) === 0 ? null : await checks.innerText();
  };
  const onTable = await holdAt({ x: grab.x - 240, z: grab.z + 240 });
  const acrossSeam = await holdAt({ x: 0, z: grab.z + 240 });
  const overEdge = await holdAt({ x: grab.x - 240, z: TABLE_FRONT_LDU });
  await page.mouse.up();
  await expect
    .poll(async () => (await editor.laidTrack())[0]?.position.join(","))
    .not.toBe(laid[0]?.position.join(","));

  expect({
    onTable,
    acrossSeam,
    overEdge: overEdge?.startsWith("Moved laid track would overhang the tables"),
  }).toEqual({
    onTable: null,
    acrossSeam: "Moved laid track would stand across a table seam",
    overEdge: true,
  });
  await expect
    .poll(async () => (await editor.planRows()).map((row) => row.rule))
    .toContain("trackOffTable");
});
