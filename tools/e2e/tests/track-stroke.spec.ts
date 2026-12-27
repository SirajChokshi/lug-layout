import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, type LatticePoint, type TrackEnd } from "./editor-page.ts";

const POINT_SPACING_LDU = 40;
const HAND_WOBBLE_LDU = 24;
const HAND_WAVELENGTHS_LDU = [460, 1220] as const;
const STRAIGHT_RUN_LDU = 1280;
const APPROACH_LDU = 960;
const BEND_RADIUS_LDU = 800;
const COTTAGE_NAME = "custom-cottage.ldr";
const COTTAGE_AT: LatticePoint = { x: 0, z: 0 };
const WALL_HALF_LDU = 80;
const STUD_LDU = 20;
const HALF_TURN = 8;
const SIDING_ASIDE_LDU = 2 * STUD_LDU;
const USERS_YARD = new URL(
  "../../../packages/import/test-data/my-twin-line-yard.ldr",
  import.meta.url,
);
const YARD_NAME = "my-twin-line-yard.ldr";

function line(from: LatticePoint, to: LatticePoint): LatticePoint[] {
  const steps = Math.max(
    1,
    Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / POINT_SPACING_LDU),
  );
  return Array.from({ length: steps + 1 }, (_v, i) => ({
    x: from.x + ((to.x - from.x) * i) / steps,
    z: from.z + ((to.z - from.z) * i) / steps,
  }));
}

function arc(centre: LatticePoint, radius: number, fromDeg: number, toDeg: number): LatticePoint[] {
  const sweep = ((toDeg - fromDeg) * Math.PI) / 180;
  const steps = Math.max(1, Math.ceil((Math.abs(sweep) * radius) / POINT_SPACING_LDU));
  return Array.from({ length: steps + 1 }, (_v, i) => {
    const angle = (fromDeg * Math.PI) / 180 + (sweep * i) / steps;
    return { x: centre.x + radius * Math.cos(angle), z: centre.z + radius * Math.sin(angle) };
  });
}

function chained(...parts: ReadonlyArray<ReadonlyArray<LatticePoint>>): LatticePoint[] {
  return parts.flatMap((part, i) => (i === 0 ? part : part.slice(1)));
}

function byHand(points: ReadonlyArray<LatticePoint>, phase: number): LatticePoint[] {
  let travelled = 0;
  const arcs = points.map((point, i) => {
    const previous = points[i - 1];
    if (previous) travelled += Math.hypot(point.x - previous.x, point.z - previous.z);
    return travelled;
  });
  return points.map((point, i) => {
    const previous = points[Math.max(0, i - 1)] ?? point;
    const next = points[Math.min(points.length - 1, i + 1)] ?? point;
    const length = Math.hypot(next.x - previous.x, next.z - previous.z) || 1;
    const s = arcs[i] ?? 0;
    const taper = Math.min(1, s / BEND_RADIUS_LDU, (travelled - s) / BEND_RADIUS_LDU);
    const offset =
      (HAND_WOBBLE_LDU *
        taper *
        HAND_WAVELENGTHS_LDU.reduce(
          (sum, wavelength) => sum + Math.sin((2 * Math.PI * s) / wavelength + phase),
          0,
        )) /
      HAND_WAVELENGTHS_LDU.length;
    return {
      x: point.x - (offset * (next.z - previous.z)) / length,
      z: point.z + (offset * (next.x - previous.x)) / length,
    };
  });
}

function wall(x: number, y: number, z: number, turned: boolean): string {
  return `1 15 ${x} ${y} ${z} ${turned ? "0 0 1 0 1 0 -1 0 0" : "1 0 0 0 1 0 0 0 1"} 3001.dat`;
}

function course(y: number): string[] {
  return [
    wall(-40, y, -60, false),
    wall(40, y, -60, false),
    wall(-40, y, 60, false),
    wall(40, y, 60, false),
    wall(-60, y, 0, true),
    wall(60, y, 0, true),
  ];
}

function customCottage(): string {
  return [
    "0 Custom cottage built for the track stroke test",
    `0 Name: ${COTTAGE_NAME}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    ...course(-24),
    ...course(-48),
    "",
  ].join("\n");
}

test("an oval drawn by hand in two strokes lays along both and closes with every end joined", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  const top = -BEND_RADIUS_LDU;
  const west = -STRAIGHT_RUN_LDU / 2;
  const east = STRAIGHT_RUN_LDU / 2;

  const out = await editor.strokeTrack(
    byHand(
      chained(
        line({ x: west, z: top }, { x: east, z: top }),
        arc({ x: east, z: 0 }, BEND_RADIUS_LDU, -90, 90),
        line({ x: east, z: -top }, { x: west, z: -top }),
      ),
      0.4,
    ),
  );
  expect(out).toMatchObject({ lastCommit: "laid", openEnds: 2 });
  const ends = await editor.trackEnds();
  expect(ends.map((end) => [end.xLdu, end.zLdu])).toEqual(
    expect.arrayContaining([
      [west, top],
      [west, -top],
    ]),
  );

  const back = await editor.strokeTrack(
    byHand(
      chained([{ x: west, z: -top }], arc({ x: west, z: 0 }, BEND_RADIUS_LDU, 90, 270), [
        { x: west, z: top },
      ]),
      1.9,
    ),
  );
  expect(back.lastCommit).toBe("joined");
  expect(back.openEnds).toBe(0);
  expect(back.joins).toBe(back.pieces);

  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("hand-drawn-oval.png") });
});

test("a stroke through an imported custom cottage stops before its walls and says what it would hit", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(COTTAGE_NAME);
  await writeFile(file, customCottage());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(500);
  await editor.placeAt(imported.item, COTTAGE_AT);
  await editor.escape();
  await editor.choose(TRACK_ITEM);

  const run = await editor.strokeTrack(
    byHand(line({ x: -APPROACH_LDU, z: 0 }, { x: APPROACH_LDU, z: 0 }), 0.8),
  );

  expect(run.lastCommit).toBe("laid");
  expect(run.pieces).toBeGreaterThan(0);
  expect(await editor.toolHint()).toContain(`runs into ${COTTAGE_NAME.replace(/\.ldr$/u, "")}`);
  const reached = Math.max(...(await editor.trackEnds()).map((end) => end.xLdu));
  expect(reached).toBeLessThanOrEqual(COTTAGE_AT.x - WALL_HALF_LDU);

  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("stroke-stops-at-cottage.png") });
});

test("Esc during a track stroke clears the stroke and keeps the track tool, so the next stroke lays without picking the tool again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  const from = await editor.screenOf({ x: -STRAIGHT_RUN_LDU / 2, z: 0 });
  const to = await editor.screenOf({ x: STRAIGHT_RUN_LDU / 2, z: 0 });
  await page.mouse.move(from.sx, from.sy);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) {
    await page.mouse.move(from.sx + ((to.sx - from.sx) * step) / 8, from.sy);
  }
  await expect.poll(() => editor.toolHint()).toContain("Laying");

  await page.keyboard.press("Escape");
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await expect.poll(() => editor.toolHint()).not.toContain("Laying");
  await page.mouse.move(to.sx, to.sy + 40);
  await page.mouse.up();
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  expect((await editor.trackCounts()).pieces).toBe(0);

  const next = await editor.dragTrack(
    { x: -STRAIGHT_RUN_LDU / 2, z: 320 },
    { x: STRAIGHT_RUN_LDU / 2, z: 320 },
  );
  expect(next.pieces).toBeGreaterThan(0);
  await expect(editor.root).toHaveAttribute("data-mode", "track");

  await editor.escape();
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await editor.escape();
  await expect(editor.root).toHaveAttribute("data-mode", "select");
});

test("a stroke from a siding's end toward a user's yard's open end that no track can join says how far off it is and where the stroke could join", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath(YARD_NAME);
  await writeFile(file, await readFile(USERS_YARD));
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(300);
  await editor.placeAt(imported.item, { x: 800, z: 0 });
  await editor.escape();
  const moduleEnd = (await editor.trackEnds())
    .filter((end: TrackEnd) => end.heading === HALF_TURN)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!moduleEnd) throw new Error("the user's yard has no open end facing west");
  await editor.choose(TRACK_ITEM);
  const sidingZ = moduleEnd.zLdu + SIDING_ASIDE_LDU;
  const siding = await editor.dragTrack(
    { x: moduleEnd.xLdu - 64 * STUD_LDU, z: sidingZ },
    { x: moduleEnd.xLdu - 32 * STUD_LDU, z: sidingZ },
  );
  expect(siding.lastCommit).toBe("laid");
  const sidingEnd = (await editor.trackEnds()).find(
    (end: TrackEnd) => end.heading === 0 && end.zLdu === sidingZ && end.xLdu < moduleEnd.xLdu,
  );
  if (!sidingEnd) throw new Error("the siding has no open end facing the yard");
  const from = await editor.screenOf({ x: sidingEnd.xLdu, z: sidingEnd.zLdu });
  const to = await editor.screenOf({ x: moduleEnd.xLdu, z: moduleEnd.zLdu });
  await page.mouse.move(from.sx, from.sy);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) {
    await page.mouse.move(
      from.sx + ((to.sx - from.sx) * step) / 8,
      from.sy + ((to.sy - from.sy) * step) / 8,
    );
  }
  await expect.poll(() => editor.toolHint()).toContain("no exact join");
  const held = await editor.toolHint();
  await page.screenshot({ path: test.info().outputPath("stroke-join-miss.png") });
  await page.mouse.up();
  const released = await editor.trackCounts();
  await expect.poll(() => editor.toolHint()).toContain("Nothing laid");
  const after = await editor.toolHint();

  expect(held).toMatch(/target \d+ studs ahead/u);
  expect(held).toContain("this run would join exactly at the ghost's end");
  expect(held).toContain("move the module");
  expect(released.lastCommit).toBe("refused-impossible");
  expect(released.pieces).toBe(siding.pieces);
  expect(after).toMatch(/target \d+ studs ahead/u);

  const curved = (await editor.trackEnds()).find((end: TrackEnd) => end.heading % 4 !== 0);
  if (!curved) throw new Error("the user's yard has no skewed open end");
  const skewedTo = await editor.screenOf({
    x: Math.round(curved.xLdu / STUD_LDU) * STUD_LDU,
    z: Math.round(curved.zLdu / STUD_LDU) * STUD_LDU,
  });
  await page.mouse.move(from.sx, from.sy);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) {
    await page.mouse.move(
      from.sx + ((skewedTo.sx - from.sx) * step) / 8,
      from.sy + ((skewedTo.sy - from.sy) * step) / 8,
    );
  }
  await expect.poll(() => editor.toolHint()).toContain("target off this run's line");
  const skewedHeld = await editor.toolHint();
  await page.mouse.up();
  expect(skewedHeld).toContain("no exact join");
  expect(skewedHeld).not.toMatch(/about \d+ studs/u);
  expect((await editor.trackCounts()).pieces).toBe(siding.pieces);
});

test("resting on the previewed next piece and clicking lays it, again and again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(300);
  await editor.choose(TRACK_ITEM);
  const drawn = await editor.dragTrack({ x: -640, z: 0 }, { x: 0, z: 0 });
  await editor.hoverAt(await editor.screenOf({ x: 160, z: 0 }));
  await expect.poll(() => editor.toolHint()).toContain("Next piece: straight");
  await page.mouse.down();
  await page.mouse.up();
  await expect
    .poll(() => editor.trackCounts())
    .toMatchObject({ pieces: 3, openEnds: 2, joins: 2, lastCommit: "laid" });
  await editor.hoverAt(await editor.screenOf({ x: 480, z: 0 }));
  await expect.poll(() => editor.toolHint()).toContain("Next piece: straight");
  await page.mouse.down();
  await page.mouse.up();
  await expect
    .poll(() => editor.trackCounts())
    .toMatchObject({ pieces: 4, openEnds: 2, joins: 3, lastCommit: "laid" });

  expect(drawn).toMatchObject({ pieces: 2, openEnds: 2, joins: 1 });
});
