import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, STUD, nearestLattice, type TrackEnd } from "./editor-page.ts";

const SIDING = "track-blueprint:passing-siding:ldraw:74746";
const CROSSOVER = "track-blueprint:crossover:ldraw:74746";
const DOUBLE_OVAL = "track-blueprint:double-oval:ldraw:74746";
const STRAIGHT = "ldraw:74746";
const SWITCHES = /^ldraw:7554[12]-/u;
const EAST = 0;
const WEST = 8;
const MODEL_STRAIGHTS = 3;
const DRAWN_STRAIGHTS = 7;
const HALF_TURN_CURVES = 8;

const GEOMETRY = new URL("../../../docs/verified-facts/geometry.json", import.meta.url);

interface Geometry {
  readonly rails: ReadonlyArray<{
    readonly part: string;
    readonly railTopY: string;
    readonly railTopAboveUndersideLdu: string;
  }>;
}

async function myPlatform(): Promise<string> {
  const geometry: Geometry = JSON.parse(await readFile(GEOMETRY, "utf8"));
  const rail = geometry.rails.find((entry) => entry.part === "74746");
  if (!rail) throw new Error("geometry.json measures no 74746 rail");
  const y = -(Number(rail.railTopY) + Number(rail.railTopAboveUndersideLdu));
  return [
    "0 My platform run",
    "0 Name: my-platform-run.ldr",
    "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    `1 16 0 ${y} 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 320 ${y} 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 640 ${y} 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    "1 71 160 -24 160 1 0 0 0 1 0 0 0 1 3622.dat",
    "",
  ].join("\n");
}

async function hover(page: Page, editor: EditorPage, x: number, z: number): Promise<string> {
  const at = await editor.screenOf({ x, z });
  await page.mouse.move(at.sx + 2, at.sy + 2);
  await page.mouse.move(at.sx, at.sy);
  return editor.toolHint();
}

async function importPlatform(editor: EditorPage): Promise<string> {
  const file = test.info().outputPath("my-platform-run.ldr");
  await writeFile(file, await myPlatform());
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  return imported.item;
}

function endFacing(ends: ReadonlyArray<TrackEnd>, heading: number): TrackEnd {
  const end = ends.find((candidate) => candidate.heading === heading);
  if (!end) throw new Error(`no open track end faces heading ${heading}`);
  return end;
}

async function switchCount(editor: EditorPage): Promise<number> {
  return (await editor.laidTrack()).filter((piece) => SWITCHES.test(piece.ref)).length;
}

test("a passing siding held over a closed loop that runs through my own platform model cuts in with two switches, names the straights it replaces, leaves my model's track alone, and one undo puts the loop back", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(700);
  const model = await importPlatform(editor);
  const modelEnds = await editor.trackEnds();
  expect(modelEnds).toHaveLength(2);
  const east = nearestLattice(endFacing(modelEnds, EAST));
  const west = nearestLattice(endFacing(modelEnds, WEST));
  await editor.press("t");
  await editor.hoverAt(await editor.screenOf(east));
  expect(await editor.trackChoice()).not.toBeNull();
  const keys = [
    ...Array<string>(DRAWN_STRAIGHTS).fill("w"),
    ...Array<string>(HALF_TURN_CURVES).fill("a"),
    ...Array<string>(DRAWN_STRAIGHTS + MODEL_STRAIGHTS).fill("w"),
    ...Array<string>(HALF_TURN_CURVES / 2).fill("a"),
  ];
  for (const key of keys) await editor.press(key);
  await editor.press("Enter");
  const loop = await editor.trackCounts();
  expect(loop.openEnds).toBe(0);
  await editor.escape();
  const before = await editor.laidTrack();
  const modelPose = (await editor.poses()).find((pose) => pose.item === model);
  const farSide = before
    .filter((piece) => piece.ref === STRAIGHT && piece.heading % 8 === 0)
    .filter((piece) => Number(piece.position[4]) * STUD !== east.z);
  const far = farSide
    .map((piece) => ({
      x: Number(piece.position[0]) * STUD + 8 * STUD,
      z: Number(piece.position[4]) * STUD,
    }))
    .toSorted((a, b) => a.x - b.x)[Math.floor(farSide.length / 2)];
  if (!far) throw new Error("the closed loop has no straight side opposite my model");

  await editor.choose(SIDING);
  const overModel = await hover(page, editor, west.x + 24 * STUD, west.z);
  expect(overModel).not.toContain("replaces");
  const onLaid = far;
  await hover(page, editor, onLaid.x, onLaid.z);
  await expect.poll(() => editor.toolHint()).toMatch(/replaces \d+ straights/u);
  const at = await editor.screenOf(onLaid);
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();

  const cut = await editor.trackCounts();
  expect(await switchCount(editor)).toBe(2);
  expect(cut.openEnds).toBe(0);
  expect(cut.joins - cut.pieces).toBe(loop.joins - loop.pieces + 1);
  expect((await editor.poses()).find((pose) => pose.item === model)).toEqual(modelPose);

  await editor.undo();
  expect(await editor.laidTrack()).toEqual(before);
});

test("a passing siding too long for the inner straight of a closed double oval shortens itself to cut in, and a crossover cuts into both loops with two switches as one undo step", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(1200);
  await editor.choose(DOUBLE_OVAL);
  const centre = { x: 0, z: 0 };
  await hover(page, editor, centre.x, centre.z);
  await editor.clickAt(centre);
  await editor.escape();
  const loop = await editor.trackCounts();
  expect(loop.openEnds).toBe(0);
  const before = await editor.laidTrack();
  const sides = new Map<number, number[]>();
  for (const piece of before) {
    if (piece.ref !== STRAIGHT || piece.heading % 8 !== 0) continue;
    const z = Number(piece.position[4]) * STUD;
    sides.set(z, [...(sides.get(z) ?? []), Number(piece.position[0]) * STUD]);
  }
  const zs = [...sides.keys()].toSorted((a, b) => a - b);
  const middleOf = (z: number) => {
    const xs = (sides.get(z) ?? []).toSorted((a, b) => a - b);
    return { x: (xs[Math.floor(xs.length / 2)] ?? 0) + 8 * STUD, z };
  };
  const inner = middleOf(zs[1] ?? 0);
  const innerSide = middleOf(zs[2] ?? 0);
  expect((sides.get(inner.z) ?? []).length).toBeLessThan(8);

  await editor.choose(SIDING);
  await hover(page, editor, inner.x, inner.z);
  await expect.poll(() => editor.toolHint()).toMatch(/replaces \d+ straights/u);
  expect(await editor.toolHint()).not.toContain("too long");
  await editor.escape();

  await editor.choose(CROSSOVER);
  await hover(page, editor, innerSide.x, innerSide.z);
  await expect.poll(() => editor.toolHint()).toMatch(/replaces \d+ straights/u);
  await editor.clickAt(innerSide);
  await editor.escape();
  const cut = await editor.trackCounts();
  expect(await switchCount(editor)).toBe(2);
  expect(cut.openEnds).toBe(0);
  expect(cut.joins).toBe(cut.pieces + 1);
  await editor.undo();
  expect(await editor.laidTrack()).toEqual(before);
});
