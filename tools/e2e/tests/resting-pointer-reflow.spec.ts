import { expect, test, type Page } from "@playwright/test";
import { copyFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  STUD,
  TRACK_ITEM,
  chooseShellMode,
  isCurve,
  nearestLattice,
  routeMiddle,
  type LatticePoint,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const CALLOUT_GAP_PX = 18;
const OLD_CALLOUT_WIDTH_PX = 220;
const PAST_TEXT_PX = 8;
const INSIDE_TEXT_PX = 6;
const STRAIGHT_LDU = 16 * STUD;
const SWITCH_LDU = 32 * STUD;
const FAN_ROWS = [-1, 0, 1, 2].map((row) => row * 40 * STUD);
const SWITCHES_PER_ROW = 2;
const ROW_FROM = -(STRAIGHT_LDU + SWITCHES_PER_ROW * SWITCH_LDU) / 2;
const UPRIGHT = "1 0 0 0 1 0 0 0 1";

function switchFan(): string {
  return [
    "0 my-switch-fan.ldr, a builder's own 9V sidings, each a straight and two right switches",
    "0 Name: my-switch-fan.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    ...FAN_ROWS.flatMap((z) => [
      `1 72 ${ROW_FROM + STRAIGHT_LDU / 2} 0 ${z} ${UPRIGHT} 74746.dat`,
      ...Array.from(
        { length: SWITCHES_PER_ROW },
        (_, i) =>
          `1 72 ${ROW_FROM + STRAIGHT_LDU + (i + 0.5) * SWITCH_LDU} 0 ${z} ${UPRIGHT} 75541-f1.dat`,
      ),
    ]),
    "",
  ].join("\n");
}

async function runTrainOn(editor: EditorPage, page: Page, trainFile: string, at: LatticePoint) {
  const wagons = await editor.importModel(trainFile);
  await editor.placeAt(wagons.item, at);
  await editor.escape();
  await chooseShellMode(page, "play");
  await expect(page.locator("section.play-panel")).toHaveAttribute("data-play-status", "running");
  await page.getByRole("button", { name: "Free", exact: true }).click();
}

async function openSwitchFan(page: Page): Promise<void> {
  const file = test.info().outputPath("my-switch-fan.ldr");
  await writeFile(file, switchFan());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);
  const fan = await editor.importModel(file);
  expect(fan.status, fan.text).toBe("placeable");
  await editor.placeAt(fan.item, { x: 0, z: 0 });
  await editor.escape();
  const straight = (await editor.trackRoutes()).find((route) => !isCurve(route));
  if (!straight) throw new Error("the fan has no straight");
  await runTrainOn(editor, page, MY_WAGONS, routeMiddle(straight));
}

async function openOvalWithSwitch(page: Page, trainFile: string): Promise<void> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error("a straight run has two ends");
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const middle = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
  if (!middle) throw new Error("the oval has no straight");
  await editor.placeAt(RIGHT_SWITCH, middle);
  await editor.escape();
  await runTrainOn(editor, page, trainFile, middle);
}

test("a resting pointer on console switch 1 pairs the switch that scrolling the switch list brings under it", async ({
  page,
}) => {
  await openSwitchFan(page);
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
  await openOvalWithSwitch(page, trainFile);
  const lever = page.locator(".switch-lever");
  await expect(lever).toHaveAttribute("data-locked", "true");
  await lever.locator(".switch-lever-base").click();
  const callout = lever.locator(".switch-lever-callout");
  await expect(callout).toHaveCount(1);
  const base = await lever.locator(".switch-lever-base").boundingBox();
  const text = await callout.boundingBox();
  if (!base || !text) throw new Error("the lever has no box");
  return {
    lever,
    button: page.locator(".play-console .play-switch"),
    headY: text.y + text.height / 2,
    textEnd: text.x + text.width,
    oldBoxEnd: base.x + base.width / 2 + CALLOUT_GAP_PX + OLD_CALLOUT_WIDTH_PX,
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
  const { lever, button, headY, textEnd, oldBoxEnd } = await refusedCallout(page, MY_WAGONS);
  expect(textEnd - INSIDE_TEXT_PX).toBeGreaterThan(oldBoxEnd);

  await page.mouse.move(textEnd - INSIDE_TEXT_PX, headY);
  await expect(lever).toHaveAttribute("data-paired", "true");
  await expect(button).toHaveAttribute("data-paired", "true");

  await page.mouse.move(textEnd + PAST_TEXT_PX, headY);
  await expect(lever).toHaveAttribute("data-paired", "false");
  await expect(button).toHaveAttribute("data-paired", "false");
});
