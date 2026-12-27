import { Palette } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, STUD, chooseFromFileMenu } from "./editor-page.ts";

const MINIFIG = "omr:2150-1/2150 - minifig 2.ldr";

async function model(name: string, lines: ReadonlyArray<string>): Promise<string> {
  const file = test.info().outputPath(name);
  await writeFile(file, [`0 ${name}`, ...lines, ""].join("\n"));
  return file;
}

async function aim(page: Page, editor: EditorPage, x: number, y: number, z: number) {
  const point = await editor.screenOfPoint(x, y, z);
  await page.mouse.move(point.sx, point.sy);
  return point;
}

test("a custom standing minifigure sits on a custom seat and bench through their leg connectors, and the seated figures remain after reloading", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(120);
  const box = await page.locator("canvas.scene").boundingBox();
  if (!box) throw new Error("no canvas");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 208, { steps: 4 });
  await page.mouse.up({ button: "right" });
  await editor.placeAt("ldraw:3811@2", { x: 0, z: 0 });
  await editor.escape();

  const seat = await editor.importModel(
    await model("my-seat.ldr", ["1 14 0 0 0 1 0 0 0 1 0 0 0 1 4079.dat"]),
  );
  expect(seat.status, seat.text).toBe("placeable");
  await editor.placeAt(seat.item, { x: -4 * STUD, z: 0 });
  await editor.escape();
  const bench = await editor.importModel(
    await model("my-bench.ldr", [
      "1 70 -40 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
      "1 70 40 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
      "1 70 0 -32 0 1 0 0 0 1 0 0 0 1 3832.dat",
      "1 70 0 -56 10 1 0 0 0 1 0 0 0 1 3009.dat",
    ]),
  );
  expect(bench.status, bench.text).toBe("placeable");
  await editor.placeAt(bench.item, { x: 4 * STUD, z: 0 });
  await editor.escape();
  await editor.zoom(180);

  const figure = await editor.importModel(
    await model("my-figure.mpd", [
      "0 FILE my-figure.mpd",
      "0 My figure",
      "0 !COLOUR My_Orange CODE 500 VALUE #E8761B EDGE #333333",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 person.ldr",
      "0 FILE person.ldr",
      "1 16 0 -96 0 1 0 0 0 1 0 0 0 1 my-head.dat",
      "1 4 0 -72 0 1 0 0 0 1 0 0 0 1 973.dat",
      "1 1 0 -40 0 1 0 0 0 1 0 0 0 1 3815.dat",
      "1 1 0 -28 0 1 0 0 0 1 0 0 0 1 3817.dat",
      "1 1 0 -28 0 1 0 0 0 1 0 0 0 1 3816.dat",
      "0 FILE my-head.dat",
      "0 My head",
      "0 !LDRAW_ORG Unofficial_Part",
      "1 500 0 0 0 1 0 0 0 1 0 0 0 1 3626b.dat",
    ]),
  );
  expect(figure.status, figure.text).toBe("placeable");
  await editor.choose(figure.item);
  await editor.turnGhostTo(0);

  const sit = page.getByRole("button", { name: "Sit down", exact: true });
  const stand = page.getByRole("button", { name: "Stand up", exact: true });
  await sit.click();
  await expect(stand).toBeVisible();
  await stand.click();
  await expect(sit).toBeVisible();
  await sit.click();
  await expect(stand).toBeVisible();
  await expect(page.locator(".tool-title")).toContainText("my-figure (seated)");

  const onSeat = await aim(page, editor, -70, 8, -10);
  await expect
    .poll(async () => {
      const hover = await editor.hoverPlacement();
      return { accepted: hover?.accepted, joints: hover?.joints, y: hover?.pose.yPlates };
    })
    .toEqual({ accepted: true, joints: 2, y: 1 });
  await page.mouse.click(onSeat.sx, onSeat.sy);
  await expect.poll(async () => (await editor.poses()).length).toBe(4);
  await editor.escape();

  await editor.choose(figure.item);
  await editor.turnGhostTo(0);
  await sit.click();
  await expect(stand).toBeVisible();

  const onBench = await aim(page, editor, 70, 32, 10);
  await expect
    .poll(async () => {
      const hover = await editor.hoverPlacement();
      return { accepted: hover?.accepted, joints: hover?.joints, y: hover?.pose.yPlates };
    })
    .toEqual({ accepted: true, joints: 2, y: 4 });
  await page.mouse.click(onBench.sx, onBench.sy);
  await expect.poll(async () => (await editor.poses()).length).toBe(5);
  await editor.escape();

  const placed = await editor.poses();
  expect(placed.some((pose) => pose.item === figure.item)).toBe(false);
  await editor.saved();
  await editor.reload();
  expect(await editor.poses()).toEqual(placed);

  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, "export-ldraw");
  const exported = await readFile(await (await download).path(), "utf8");
  const legs = exported
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("1 ") && / 381[67]\.dat$/u.test(line));
  expect(legs.length).toBe(2);
  for (const leg of legs) {
    expect(leg.split(/\s+/u).slice(5, 14)).toEqual(["1", "0", "0", "0", "0", "1", "0", "-1", "0"]);
  }

  expect(exported).toContain("0 !COLOUR My_Orange CODE 500 VALUE #E8761B EDGE #333333");

  const seated = placed.find(
    (pose) => pose.item !== seat.item && pose.item !== bench.item && pose.item !== "ldraw:3811@2",
  );
  if (!seated) throw new Error("no seated figure was placed");
  await editor.choose(seated.item);
  await expect(stand).toBeVisible();
  await stand.click();
  await expect(sit).toBeVisible();
  await expect(page.locator(".tool-title")).toContainText("my-figure");
  await expect(page.locator(".tool-title")).not.toContainText("(seated)");

  await editor.choose(figure.item);
  await expect(sit).toBeVisible();
  await editor.choose(bench.item);
  await expect(page.locator('[data-action="toggle-seated"]')).toHaveCount(0);
});

test("a minifigure taken from a set sits on a custom imported platform", async ({ page }) => {
  const palette = decodedOrThrow(
    decode(
      Palette,
      JSON.parse(
        await readFile(new URL("../../asset-pipeline/palette.json", import.meta.url), "utf8"),
      ),
    ),
    "palette",
  );
  const pinned = palette.models.find((entry) => entry.name === "2150-1");
  if (!pinned) throw new Error("the palette pins no 2150-1");
  const station = {
    url: pinned.source,
    bytes: await readFile(new URL(pinned.file, new URL("../../../.cache/omr/", import.meta.url))),
  };
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.context().route(station.url, (route) => route.fulfill({ body: station.bytes }));
  await editor.zoom(500);
  const platformFile = test.info().outputPath("custom-platform.ldr");
  await writeFile(platformFile, "0 My platform\n1 71 0 -8 0 1 0 0 0 1 0 0 0 1 3035.dat\n");
  const platform = await editor.importModel(platformFile);
  expect(platform.status, platform.text).toBe("placeable");
  await editor.clickAt({ x: 0, z: 0 });
  await editor.escape();
  const platformBox = (await editor.footprints()).find(
    (footprint) => footprint.ref === platform.item,
  )?.box;
  if (!platformBox) throw new Error("the placed platform has no footprint");

  await editor.searchPalette("minifig");
  const minifig = await editor.pickAssembly(MINIFIG);
  expect(minifig.status, minifig.text).toBe("placeable");
  await editor.turnGhostTo(0);
  await page.getByRole("button", { name: "Sit down", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stand up", exact: true })).toBeVisible();
  const onThePlatform = await editor.topFaceCentre(platformBox);
  await page.mouse.move(onThePlatform.sx, onThePlatform.sy);
  await expect
    .poll(async () => {
      const hover = await editor.hoverPlacement();
      return {
        accepted: hover?.accepted,
        joints: (hover?.joints ?? 0) >= 2,
        y: hover?.pose.yPlates,
      };
    })
    .toEqual({ accepted: true, joints: true, y: 1 });
  await page.mouse.click(onThePlatform.sx, onThePlatform.sy);
  await editor.escape();
  const placed = await editor.poses();
  expect(placed).toHaveLength(2);
  expect(placed.some((pose) => pose.item === minifig.item)).toBe(false);
  await editor.saved();
  await editor.reload();
  expect(await editor.poses()).toEqual(placed);
});
