import { expect, test, type Page } from "@playwright/test";
import { copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  isCurve,
  nearestLattice,
  routeMiddle,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const OLD_CALLOUT_WIDTH_PX = 220;
const PAST_TEXT_PX = 8;
const INSIDE_TEXT_PX = 6;
const OVAL_ROWS = [-700, 0, 700];
const SWITCH_OFFSETS = [-240, 240, -480, 480];
const SCROLLING_SWITCHES = 8;

async function ovalsWithSwitches(page: Page, rows: ReadonlyArray<number>, trainFile: string) {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(rows.length === 1 ? 700 : 400);
  await editor.choose(TRACK_ITEM);
  for (const z of rows) {
    await editor.dragTrack({ x: -800, z }, { x: 800, z });
    const ends = await editor.trackEnds();
    const east = ends.find((end) => end.heading === EAST);
    const west = ends.find((end) => end.heading === WEST);
    if (!east || !west) throw new Error("a straight run has two ends");
    await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  }
  await editor.escape();
  const straights = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  const middle = straights[0];
  if (!middle) throw new Error("the oval has no straight");
  const spots =
    rows.length === 1
      ? [middle]
      : straights.flatMap((spot) => [
          spot,
          ...SWITCH_OFFSETS.flatMap((d) => [
            { x: spot.x + d, z: spot.z },
            { x: spot.x, z: spot.z + d },
          ]),
        ]);
  let switches = 0;
  for (const spot of spots) {
    if (switches >= SCROLLING_SWITCHES) break;
    await editor.placeAt(RIGHT_SWITCH, spot);
    await editor.escape();
    switches = (await editor.laidTrack()).filter((piece) => piece.ref.includes("75541")).length;
  }
  const wagons = await editor.importModel(trainFile);
  await editor.placeAt(wagons.item, middle);
  await editor.escape();
  await chooseShellMode(page, "play");
  await expect(page.locator("section.play-panel")).toHaveAttribute("data-play-status", "running");
  await page.getByRole("button", { name: "Free", exact: true }).click();
}

test("a resting pointer on console switch 1 pairs the switch that scrolling the switch list brings under it", async ({
  page,
}) => {
  await ovalsWithSwitches(page, OVAL_ROWS, MY_WAGONS);
  await page.setViewportSize({ width: 420, height: 900 });
  const list = page.locator(".play-console-switches");
  await expect
    .poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(0);
  const buttons = page.locator(".play-console .play-switch");
  await buttons.nth(0).hover();
  const first = await buttons.nth(0).boundingBox();
  if (!first) throw new Error("switch 1 has no box");
  const x = first.x + first.width / 2;
  const y = first.y + first.height / 2;
  await page.mouse.move(x, y);
  expect(
    await page.evaluate(
      ([px, py]) =>
        document
          .elementFromPoint(px ?? 0, py ?? 0)
          ?.closest(".play-switch")
          ?.getAttribute("data-switch"),
      [x, y],
    ),
  ).toBe("0");
  await expect(buttons.nth(0)).toHaveAttribute("data-paired", "true");
  await expect(page.locator('.switch-lever[data-switch="0"]')).toHaveAttribute(
    "data-paired",
    "true",
  );

  await page.mouse.wheel(0, first.height);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const under = await page.evaluate(
    ([px, py]) =>
      document
        .elementFromPoint(px ?? 0, py ?? 0)
        ?.closest(".play-switch")
        ?.getAttribute("data-switch") ?? "",
    [x, y],
  );
  expect(under).not.toBe("");
  expect(under).not.toBe("0");
  await expect(page.locator(`.play-console .play-switch[data-switch="${under}"]`)).toHaveAttribute(
    "data-paired",
    "true",
  );
  await expect(page.locator(`.switch-lever[data-switch="${under}"]`)).toHaveAttribute(
    "data-paired",
    "true",
  );
  await expect(buttons.nth(0)).toHaveAttribute("data-paired", "false");
  await expect(page.locator('.switch-lever[data-switch="0"]')).toHaveAttribute(
    "data-paired",
    "false",
  );
});

async function refusedCallout(page: Page, trainFile: string) {
  await ovalsWithSwitches(page, [0], trainFile);
  const lever = page.locator(".switch-lever");
  await expect(lever).toHaveAttribute("data-locked", "true");
  await lever.locator(".switch-lever-base").click();
  const callout = lever.locator(".switch-lever-callout");
  await expect(callout).toHaveCount(1);
  const text = await callout.boundingBox();
  if (!text) throw new Error("the lever callout has no box");
  return {
    lever,
    button: page.locator(".play-console .play-switch"),
    headY: text.y + text.height / 2,
    textEnd: text.x + text.width,
    textWidth: text.width,
  };
}

test("a short lock callout pairs its lever over its drawn text and not over the canvas just past the text", async ({
  page,
}) => {
  const shortTrain = test.info().outputPath("van.ldr");
  await copyFile(MY_WAGONS, shortTrain);
  const { lever, button, headY, textEnd } = await refusedCallout(page, shortTrain);

  await page.mouse.move(textEnd - INSIDE_TEXT_PX, headY);
  await expect(lever).toHaveAttribute("data-paired", "true");
  await expect(button).toHaveAttribute("data-paired", "true");

  await page.mouse.move(textEnd + PAST_TEXT_PX, headY);
  await expect(lever).toHaveAttribute("data-paired", "false");
  await expect(button).toHaveAttribute("data-paired", "false");
});

test("a long lock callout pairs its lever over the end of its drawn text", async ({ page }) => {
  const { lever, button, headY, textEnd, textWidth } = await refusedCallout(page, MY_WAGONS);
  expect(textWidth - INSIDE_TEXT_PX).toBeGreaterThan(OLD_CALLOUT_WIDTH_PX);
  const callout = await lever.locator(".switch-lever-callout").boundingBox();
  const panel = await page.locator(".side-panel").boundingBox();
  if (!callout || !panel) throw new Error("the callout or side panel has no box");
  expect(callout.x).toBeGreaterThanOrEqual(0);
  expect(callout.x + callout.width).toBeLessThanOrEqual(panel.x);

  await page.mouse.move(textEnd - INSIDE_TEXT_PX, headY);
  await expect(lever).toHaveAttribute("data-paired", "true");
  await expect(button).toHaveAttribute("data-paired", "true");

  await page.mouse.move(textEnd + PAST_TEXT_PX, headY);
  await expect(lever).toHaveAttribute("data-paired", "false");
  await expect(button).toHaveAttribute("data-paired", "false");
});
