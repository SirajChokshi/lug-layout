import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, STUD, TRACK_ITEM, type LatticePoint } from "./editor-page.ts";

const NINE_VOLT = "rebrickable-theme:236";
const OVAL = "track-blueprint:oval:ldraw:74746";
const DOUBLE_OVAL = "track-blueprint:double-oval:ldraw:74746";
const SIDING = "track-blueprint:passing-siding:ldraw:74746";
const TABLE_FROM: LatticePoint = { x: -64 * STUD, z: -48 * STUD };
const TABLE_TO: LatticePoint = { x: 64 * STUD, z: 48 * STUD };
const MIDDLE: LatticePoint = { x: 0, z: 0 };
const NEAR_EDGE: LatticePoint = { x: 55 * STUD, z: 0 };
const CLUB_OVAL = new URL(
  "../../../packages/test-fixtures/user-files/my-club-oval.ldr",
  import.meta.url,
);
const TABLE = "the 128 × 96-stud table";

test("a held oval, siding, a drawn run and a user's own oval say their size and whether they fit the table before they are laid", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(1400);
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  await editor.chooseMode("build");
  await page.locator('.palette [role="tab"][data-filter="track"]').click();
  await editor.chooseTrackSystem(NINE_VOLT);
  const hud = page.locator(".tool-hud");
  const hold = async (item: string, at: LatticePoint) => {
    const slot = page.locator(`.hotbar .hotbar-slot[data-item="${item}"]`);
    const tile = page.locator(`.palette [data-item="${item}"]`);
    if ((await slot.count()) > 0) await slot.click();
    else if ((await tile.count()) === 0 || (await tile.getAttribute("aria-pressed")) !== "true") {
      await editor.choose(item);
    }
    const screen = await editor.screenOf(at);
    await page.mouse.move(screen.sx, screen.sy, { steps: 8 });
  };

  await hold(DOUBLE_OVAL, MIDDLE);
  await expect(hud).toContainText("248 × 152 studs");
  await expect(hud).toContainText(`too big for ${TABLE}`);
  await page.screenshot({ path: test.info().outputPath("double-oval-too-big.png") });

  await hold(OVAL, MIDDLE);
  await expect(hud).toContainText("120 × 88 studs");
  await expect(hud).toContainText(`fits on ${TABLE}`);

  await hold(OVAL, NEAR_EDGE);
  await expect(hud).toContainText(`fits on ${TABLE} if you move it in`);

  await hold(SIDING, MIDDLE);
  await expect(hud).toContainText(/Passing siding · \d+ studs long · \d+ × \d+ studs/u);
  await expect(hud).toContainText(`fits on ${TABLE} if you move it in`);
  await page.keyboard.press(".");
  await expect(hud).toContainText(`too big for ${TABLE}`);

  await editor.escape();
  const trackTile = page.locator(`.palette [data-item="${TRACK_ITEM}"]`);
  if ((await trackTile.getAttribute("aria-pressed")) !== "true") await editor.choose(TRACK_ITEM);
  const drawFrom = await editor.screenOf({ x: -20 * STUD, z: 0 });
  const drawTo = await editor.screenOf({ x: 80 * STUD, z: 0 });
  await page.mouse.move(drawFrom.sx, drawFrom.sy);
  await page.mouse.down();
  await page.mouse.move(drawTo.sx, drawTo.sy, { steps: 8 });
  await expect(hud).toContainText(
    /takes \d+ × \d+ studs and fits on the 128 × 96-stud table if you move it in/u,
  );
  await page.screenshot({ path: test.info().outputPath("drawn-run-off-edge.png") });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await editor.escape();
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-club-oval.ldr");
  await writeFile(file, await readFile(CLUB_OVAL, "utf8"));
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await page.locator('.palette [role="tab"][data-filter="all"]').click();
  await hold(imported.item, MIDDLE);
  await expect(page.locator(".placement-chip:not([hidden])")).toContainText(
    `takes 216 × 88 studs, too big for ${TABLE}`,
  );
  await page.screenshot({ path: test.info().outputPath("own-oval-too-big.png") });
});
