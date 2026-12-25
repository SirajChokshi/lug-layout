import { expect, test } from "@playwright/test";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const IN_PLAN: LatticePoint = { x: 800, z: 0 };
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const AFTER_ZOOM: LatticePoint = { x: 200, z: 0 };
const ZOOM_OUT = 400;
const TRACK = "track:ldraw:74746";
const OVERVIEW_ZOOM_OUT = 700;
const DRAWN_PLATES_UP = 12;
const RAISED_RUN_WEST: LatticePoint = { x: -1280, z: 0 };
const RAISED_RUN_EAST: LatticePoint = { x: -320, z: 0 };

test("aims at a lattice point first thing after the 2D plan button, while the camera is still turning to the plan", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.choose(BASEPLATE);
  await page.getByRole("button", { name: "2D plan" }).click();
  await editor.placeAt(BASEPLATE, IN_PLAN);

  expect(await editor.poses()).toHaveLength(1);
});

test("under a cover no aim is made, and once the cover goes the next aim is right for the view the camera has moved to since the last one", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  await editor.zoom(ZOOM_OUT);
  await page.evaluate(() => {
    const cover = document.createElement("div");
    cover.id = "aiming-cover";
    cover.style.cssText = "position: fixed; inset: 0; z-index: 2147483647";
    document.body.append(cover);
  });
  await expect(editor.screenOf(AFTER_ZOOM)).rejects.toThrow("off screen or under a panel");
  await page.evaluate(() => document.getElementById("aiming-cover")?.remove());

  const point = await editor.screenOfPoint(AFTER_ZOOM.x, 0, AFTER_ZOOM.z);
  expect(await editor.hoverAt(point)).toEqual(AFTER_ZOOM);
});

test("track drawn twelve plates up is aimed at the drawing plane, and the next ground aim is back on the ground", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM_OUT);
  await editor.choose(TRACK);
  for (let plate = 0; plate < DRAWN_PLATES_UP; plate++) await editor.press("PageUp");
  await editor.dragTrack(RAISED_RUN_WEST, RAISED_RUN_EAST);
  await editor.escape();
  await editor.escape();

  const point = await editor.screenOf(ORIGIN);
  expect(await editor.hoverAt(point)).toEqual(ORIGIN);
});
