import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD } from "./editor-page.ts";

const MODULE_FILE = "pin-hole-module.ldr";
const MODULE = [
  "0 Module with empty Technic holes at two edges",
  `0 Name: ${MODULE_FILE}`,
  "0 Author: Brick Railroad e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "",
].join("\n");
const MODULE_LDU = 640;
const SEAM_LDU = MODULE_LDU / 2;
const PIN_COLUMNS = [-260, -240, -220, 220, 240, 260];
const ADDS_PINS = new RegExp(`Adds 6 × (.+) to join ${MODULE_FILE.replaceAll(".", "\\.")}`, "u");
const HINT_TIMEOUT_MS = 60_000;
const FINDING_PINS = `Finding pins to join ${MODULE_FILE}`;
const PIN_LOADS: ReadonlyArray<string> = [
  "**/library-bake/records/**",
  "https://raw.githubusercontent.com/**",
];
const LAYOUT_MODULE = "**/brick-layout*.wasm";
const LAYOUT_MODULE_FILE = /\/brick-layout[^/]*\.wasm$/u;

async function heldRequests(page: Page, urls: string | ReadonlyArray<string>): Promise<() => void> {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  for (const url of typeof urls === "string" ? [urls] : urls) {
    await page.context().route(url, async (route) => {
      await released;
      await route.fallback();
    });
  }
  return release;
}

async function placedFirstCopy(page: Page): Promise<{ editor: EditorPage; module: string }> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(MODULE_FILE);
  await writeFile(file, MODULE);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(500);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  return { editor, module: imported.item };
}

test("a user's module with empty Technic holes held beside a placed copy snaps where the holes line up, and the click adds the top-ranked part that fits both holes in each pair, listed as loose parts and undone with it in one step", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(MODULE_FILE);
  await writeFile(file, MODULE);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const module = imported.item;
  await editor.zoom(500);
  await editor.placeAt(module, { x: 0, z: 0 });
  await editor.escape();

  await editor.choose(module);
  const aim = await editor.screenOf({ x: MODULE_LDU + STUD, z: 0 });
  await page.mouse.move(aim.sx, aim.sy);
  await expect.poll(() => editor.toolHint(), { timeout: HINT_TIMEOUT_MS }).toMatch(ADDS_PINS);
  const pin = ADDS_PINS.exec(await editor.toolHint())?.[1] ?? "";
  const held = (await editor.hoverIn("assist")).placement;
  await page.mouse.click(aim.sx, aim.sy);
  await editor.escape();
  const placed = await editor.poses();

  await editor.chooseMode("plan");
  await page.locator('input[name="bom-scope"][value="world"]').check();
  await expect(page.getByRole("region", { name: "Parts list" })).toHaveAttribute(
    "data-parts-list",
    "current",
  );
  const looseParts = page.locator('.shopping-group[data-section="parts"] .shopping-line');
  await expect(looseParts).toHaveCount(1);
  const listed = (await looseParts.innerText()).replaceAll("\n", " ");
  await page.screenshot({ path: test.info().outputPath("hole-pins-parts-list.png") });
  await editor.chooseMode("build");
  await editor.undo();

  expect({
    pose: held?.pose,
    modules: placed.filter((pose) => pose.item === module).map(({ x, z }) => [x, z]),
    pins: placed
      .filter((pose) => pose.item !== module)
      .map(({ x, z }) => [x, z])
      .toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0)),
    pin,
    listed,
    hintedPartListed: listed.includes(pin),
    undone: (await editor.poses()).map(({ item, x, z }) => [item, x, z]),
  }).toEqual({
    pose: { x: MODULE_LDU, z: 0, yPlates: 0, rot: 0 },
    modules: [
      [0, 0],
      [MODULE_LDU, 0],
    ],
    pins: PIN_COLUMNS.map((z) => [SEAM_LDU, z]),
    pin: expect.stringMatching(/\S/u),
    listed: expect.stringMatching(/× 6/u),
    hintedPartListed: true,
    undone: [[module, 0, 0]],
  });
});

const GRIP_FILE = "grip-brick.ldr";
const GRIP = [
  "0 A plain brick with no holes to drag a group by",
  `0 Name: ${GRIP_FILE}`,
  "0 Author: Brick Railroad e2e",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const GRIP_Z = 600;
const AWAY_X = 2000;

test("a group moved by a brick without holes beside a placed module gets the pins that fit the empty holes of the module it carries", async ({
  page,
}) => {
  const { editor, module } = await placedFirstCopy(page);
  const file = test.info().outputPath(GRIP_FILE);
  await writeFile(file, GRIP);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const grip = imported.item;
  await editor.placeAt(module, { x: AWAY_X, z: 0 });
  await editor.placeAt(grip, { x: AWAY_X, z: GRIP_Z });
  await editor.select({ x: AWAY_X, z: 0 });
  await editor.shiftClickAt({ x: AWAY_X, z: GRIP_Z });
  expect(await editor.selectionCount()).toBe(2);

  const from = await editor.screenOf({ x: AWAY_X, z: GRIP_Z });
  const to = await editor.screenOf({ x: MODULE_LDU + STUD, z: GRIP_Z });
  await page.mouse.move(from.sx, from.sy);
  await page.mouse.down();
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(
      from.sx + ((to.sx - from.sx) * step) / 12,
      from.sy + ((to.sy - from.sy) * step) / 12,
    );
  }
  await expect.poll(() => editor.toolHint(), { timeout: HINT_TIMEOUT_MS }).toMatch(ADDS_PINS);
  await page.screenshot({ path: test.info().outputPath("hole-pins-group-move.png") });
  await page.mouse.up();
  await expect
    .poll(async () => (await editor.poses()).length, { timeout: HINT_TIMEOUT_MS })
    .toBe(3 + PIN_COLUMNS.length);
  await editor.escape();
  const placed = await editor.poses();
  await editor.undo();

  expect({
    moved: placed
      .filter((pose) => pose.item === module || pose.item === grip)
      .map(({ item, x, z }) => [item, x, z])
      .toSorted(),
    pins: placed
      .filter((pose) => pose.item !== module && pose.item !== grip)
      .map(({ x, z }) => [x, z])
      .toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0)),
    undone: (await editor.poses()).length,
  }).toEqual({
    moved: [
      [module, 0, 0],
      [module, MODULE_LDU, 0],
      [grip, MODULE_LDU, GRIP_Z],
    ].toSorted(),
    pins: PIN_COLUMNS.map((z) => [SEAM_LDU, z]),
    undone: 3,
  });
});

test("while the pins that fit a held module's lined-up empty holes are still loading, the hint says it's finding pins to join the placed copy, then names the pins", async ({
  page,
}) => {
  const { editor, module } = await placedFirstCopy(page);
  const release = await heldRequests(page, PIN_LOADS);
  await editor.choose(module);
  const aim = await editor.screenOf({ x: MODULE_LDU + STUD, z: 0 });
  await page.mouse.move(aim.sx, aim.sy);
  await expect.poll(() => editor.toolHint(), { timeout: HINT_TIMEOUT_MS }).toContain(FINDING_PINS);
  await page.screenshot({ path: test.info().outputPath("hole-pins-finding-pins.png") });
  release();
  await expect.poll(() => editor.toolHint(), { timeout: HINT_TIMEOUT_MS }).toMatch(ADDS_PINS);
  await page.screenshot({ path: test.info().outputPath("hole-pins-pins-named.png") });
});

test("a reload while the layout module is still loading waits for it without stopping on an error, then reopens the world, and a click places the module with the pins that fit both holes", async ({
  page,
}) => {
  const { editor, module } = await placedFirstCopy(page);
  await editor.saved();
  const release = await heldRequests(page, LAYOUT_MODULE);
  const moduleAsked = page.waitForRequest((request) => LAYOUT_MODULE_FILE.test(request.url()));
  await page.reload();
  await moduleAsked;
  await expect(editor.root).toHaveAttribute("data-status", "loading");
  const whileLoading = await editor.root.getAttribute("data-status");
  await page.screenshot({ path: test.info().outputPath("hole-pins-reload-waits-for-layout.png") });
  release();
  await editor.reopened();
  await editor.serveLdrawLibrary();
  await editor.choose(module);
  const aim = await editor.screenOf({ x: MODULE_LDU + STUD, z: 0 });
  await page.mouse.move(aim.sx, aim.sy);
  await page.mouse.click(aim.sx, aim.sy);
  await expect
    .poll(async () => (await editor.poses()).length, { timeout: HINT_TIMEOUT_MS })
    .toBe(8);
  await editor.escape();
  await page.screenshot({ path: test.info().outputPath("hole-pins-click-placed-with-pins.png") });
  const placed = await editor.poses();

  expect({
    whileLoading,
    modules: placed.filter((pose) => pose.item === module).map(({ x, z }) => [x, z]),
    pins: placed
      .filter((pose) => pose.item !== module)
      .map(({ x, z }) => [x, z])
      .toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0)),
  }).toEqual({
    whileLoading: "loading",
    modules: [
      [0, 0],
      [MODULE_LDU, 0],
    ],
    pins: PIN_COLUMNS.map((z) => [SEAM_LDU, z]),
  });
});
