import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, byPosition, type Box, type Pose } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const TECHNIC_PIN = { part: "3673", color: 71 };
const TECHNIC_AXLE = { part: "3705", color: 4 };
const ORIGIN = { x: 0, z: 0 };
const SECOND_POST = { x: 0, z: 100 };
const IMPORT_REF = /^import:[0-9a-f]{64}$/u;

function customTechnicPost(): string {
  return [
    "0 Technic post built for the connector placement test: a 1 x 2 Technic brick on a 1 x 2 plate, its hole facing east and west",
    "0 Name: custom-technic-post.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 -8 0 0 0 1 0 1 0 -1 0 0 3023.dat",
    "1 4 0 -32 0 0 0 1 0 1 0 -1 0 0 3700.dat",
    "",
  ].join("\n");
}

function byItem(a: Pose, b: Pose): number {
  return a.item < b.item ? -1 : a.item > b.item ? 1 : byPosition(a, b);
}

function eastFace(box: Box): readonly [number, number, number] {
  return [box.maxX, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2];
}

async function heldItem(page: Page): Promise<string | null> {
  return page.locator("#edit-state").getAttribute("data-held-item");
}

test("a Technic pin and a Technic axle from the pinned library, which have no stud or anti-stud, go into the raised holes of a custom model by their own pin and axle and the holes, and are still there after a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  const postFile = test.info().outputPath("custom-technic-post.ldr");
  await writeFile(postFile, customTechnicPost());
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const post = await editor.importModel(postFile);
  expect(post.status, post.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.clickAt(SECOND_POST);
  await editor.escape();
  const posts = (await editor.footprints())
    .filter((footprint) => footprint.ref === post.item)
    .map((footprint) => footprint.box)
    .toSorted((a, b) => a.minZ - b.minZ);
  expect(posts).toHaveLength(2);

  const seated: string[] = [];
  for (const [index, { part, color }] of [TECHNIC_PIN, TECHNIC_AXLE].entries()) {
    const box = posts[index];
    if (!box) throw new Error(`post ${index} has no footprint`);
    await editor.searchPalette(part);
    const picked = await editor.pickLibraryPart(part, color);
    expect(picked.status, picked.text).toBe("placeable");
    const [x, y, z] = eastFace(box);
    const atHole = await editor.screenOfPoint(x, y, z);
    await page.mouse.move(atHole.sx, atHole.sy);
    await expect
      .poll(async () => (await editor.hoverPlacement())?.joints ?? 0, {
        message: `the held ${part} engages the hole of post ${index}`,
      })
      .toBeGreaterThan(0);
    expect(await editor.hoverPlacement(), `${part} is carried by the hole`).toMatchObject({
      accepted: true,
    });
    const item = await heldItem(page);
    expect(item).toMatch(IMPORT_REF);
    expect(item).not.toBe(picked.item);
    seated.push(item ?? "");
    await page.mouse.click(atHole.sx, atHole.sy);
    await editor.escape();
  }
  const placed = (await editor.poses()).toSorted(byItem);
  await expect(page.locator(".world-name")).toHaveAttribute("data-save", "saved");
  const reopened = await EditorPage.open(page);

  expect(placed.map((pose) => pose.item).toSorted()).toEqual(
    [BASEPLATE, post.item, post.item, ...seated].toSorted(),
  );
  await expect
    .poll(async () => (await reopened.poses()).toSorted(byItem), {
      timeout: 180_000,
      message: "the pin and the axle come back in their holes",
    })
    .toEqual(placed);
});
