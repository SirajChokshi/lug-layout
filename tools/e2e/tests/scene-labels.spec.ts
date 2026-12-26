import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, STUD, TRACK_ITEM, type LatticePoint } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const PLATE_XS = [-1600, -960, -320, 320, 960, 1600];
const RAISED_PLATES = 6;
const RUN_END_LDU = 80 * STUD;
const MIN_RUN_PIECES = 6;
const DRAG_STEPS = 12;
const ZOOM_TO_TABLE = 700;
const ZOOM_STEP = 250;
const ZOOM_OUT_STEPS = 6;
const ZOOM_IN_STEPS = 10;

interface LabelBox {
  readonly text: string;
  readonly shown: boolean;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

async function labelBoxes(page: Page): Promise<ReadonlyArray<LabelBox>> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  return page.locator("svg.scene-labels g.scene-label").evaluateAll((groups) =>
    groups.map((group) => {
      const pill = group.querySelector("rect")?.getBoundingClientRect();
      return {
        text: group.textContent ?? "",
        shown: group.getAttribute("visibility") === "visible",
        left: pill?.left ?? 0,
        top: pill?.top ?? 0,
        right: pill?.right ?? 0,
        bottom: pill?.bottom ?? 0,
      };
    }),
  );
}

function overlapping(labels: ReadonlyArray<LabelBox>): ReadonlyArray<string> {
  const shown = labels.filter((label) => label.shown);
  return shown.flatMap((a, i) =>
    shown
      .slice(i + 1)
      .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
      .map((b) => `${a.text} over ${b.text}`),
  );
}

function shownCount(labels: ReadonlyArray<LabelBox>): number {
  return labels.filter((label) => label.shown).length;
}

test("height labels along a raised run never overlap: zoomed out only a few show, and closer in more do", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(ZOOM_TO_TABLE);
  for (const x of PLATE_XS) await editor.placeAt(GREEN_BASEPLATE, { x, z: 0 });
  await editor.choose(TRACK_ITEM);
  const from = await editor.screenOf({ x: -RUN_END_LDU, z: 0 });
  const to = await editor.screenOf({ x: RUN_END_LDU, z: 0 });
  for (let plate = 0; plate < RAISED_PLATES; plate++) await editor.press("PageUp");
  await page.mouse.move(from.sx, from.sy);
  await page.mouse.down();
  for (let step = 1; step <= DRAG_STEPS; step++) {
    const t = step / DRAG_STEPS;
    await page.mouse.move(from.sx + (to.sx - from.sx) * t, from.sy + (to.sy - from.sy) * t);
  }
  await page.mouse.up();
  await expect
    .poll(async () => (await editor.laidTrack()).length, { message: "the raised run is laid" })
    .toBeGreaterThanOrEqual(MIN_RUN_PIECES);
  for (let step = 0; step < ZOOM_OUT_STEPS; step++) await editor.zoom(ZOOM_STEP);
  const far = await labelBoxes(page);
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoom(-ZOOM_STEP);
  const near = await labelBoxes(page);

  expect({ far: overlapping(far), near: overlapping(near) }).toEqual({ far: [], near: [] });
  expect(shownCount(far)).toBeGreaterThan(0);
  expect(shownCount(near)).toBeGreaterThan(shownCount(far));
});

const BRIDGE = "my-raised-bridge.ldr";
const LAID_PLATES = 3;
const BRIDGE_PLATES = 6;
const PLATE_MM = 3.2;

function platesText(plates: number): string {
  return `${plates} plates (${Math.round(plates * PLATE_MM * 10) / 10} mm)`;
}
const BRIDGE_Z = -240;
const BESIDE: LatticePoint = { x: 0, z: 160 };
const STATION = "my-station.ldr";

function usersModel(name: string, lines: ReadonlyArray<string>): string {
  return [
    `0 ${name}, a user's own model`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

async function heightLabels(page: Page, skipPreview = false): Promise<ReadonlyArray<string>> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  return page
    .locator('svg.scene-labels g.scene-label[data-kind="height"][visibility="visible"]')
    .evaluateAll(
      (groups, skip) =>
        groups
          .filter((group) => group.checkVisibility())
          .filter((group) => !skip || group.getAttribute("data-label") !== "height:preview")
          .map((group) => group.textContent ?? ""),
      skipPreview,
    );
}

test("a user's own raised bridge keeps one height label outside the track tool, in 3D and in the 2D plan, while a station is held beside it, and hides it in Showcase", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(ZOOM_TO_TABLE);
  await editor.placeAt(GREEN_BASEPLATE, { x: 0, z: 0 });
  await editor.escape();
  await editor.placeAt(GREEN_BASEPLATE, { x: 640, z: 0 });
  await editor.choose(TRACK_ITEM);
  for (let plate = 0; plate < LAID_PLATES; plate++) await editor.press("PageUp");
  await editor.dragTrack({ x: 480, z: 0 }, { x: 800, z: 0 });
  await editor.escape();
  await editor.escape();
  const bridgeFile = test.info().outputPath(BRIDGE);
  await writeFile(
    bridgeFile,
    usersModel(BRIDGE, [
      ...[-300, -100, 100, 300].flatMap((x) => [
        `1 4 ${x} 0 0 0 0 1 0 1 0 -1 0 0 3001.dat`,
        `1 4 ${x} -24 0 0 0 1 0 1 0 -1 0 0 3001.dat`,
      ]),
      "1 72 -160 -32 0 1 0 0 0 1 0 0 0 1 53401.dat",
      "1 72 160 -32 0 1 0 0 0 1 0 0 0 1 53401.dat",
    ]),
  );
  const bridge = await editor.importModel(bridgeFile);
  expect(bridge.status, bridge.text).toBe("placeable");
  await editor.placeAt(bridge.item, { x: 0, z: BRIDGE_Z });
  await editor.escape();
  const laidPlates = [...new Set((await editor.laidTrack()).map((piece) => piece.yPlates))];
  const stationFile = test.info().outputPath(STATION);
  await writeFile(stationFile, usersModel(STATION, ["1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]));
  const station = await editor.importModel(stationFile);
  expect(station.status, station.text).toBe("placeable");
  await editor.aim(station.item, BESIDE);
  await expect.poll(async () => (await heightLabels(page)).length).toBe(2);
  const in3d = await heightLabels(page);
  await page.locator('[data-action="view-plan"]').click();
  await editor.escape();
  await editor.aim(station.item, BESIDE);
  const inPlan = await heightLabels(page);
  await page.keyboard.press("h");
  await expect(page.locator(".editor")).toHaveAttribute("data-showcase", "on");
  const inShowcase = await heightLabels(page);
  await page.keyboard.press("Escape");
  await expect(page.locator(".editor")).toHaveAttribute("data-showcase", "off");
  const afterShowcase = await heightLabels(page);

  expect(laidPlates).toEqual([LAID_PLATES]);
  expect(in3d).toHaveLength(2);
  expect(in3d.toSorted()).toEqual([LAID_PLATES, BRIDGE_PLATES].map(platesText).toSorted());
  expect(inPlan).toEqual(in3d);
  expect(inShowcase).toEqual([]);
  expect(afterShowcase).toEqual(in3d);
});
