import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  curveFarthestFrom,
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
const THROTTLE_PRESSES = 3;

test("Play starts with a user's own train standing and its HUD titled Playing and offering the Play keys, and the Play cab throws a switch dropped into a hand-drawn oval from its lever on the layout, by click or key, Space after that click stops the train, and Space on a lever reached by key throws it without stopping the train; the driving console over the layout steps the throttle, turns the train back, throws that switch and stops it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
  await editor.escape();
  const middle = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
  if (!middle) throw new Error("the oval has no straight");
  await editor.placeAt(RIGHT_SWITCH, middle);
  await editor.escape();
  expect((await editor.laidTrack()).filter((piece) => piece.ref.includes("75541"))).toHaveLength(1);
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.placeAt(wagons.item, curveFarthestFrom(await editor.trackRoutes(), [middle]));
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);

  await expect
    .poll(() =>
      page
        .locator('.switch-routes .switch-route[visibility="visible"]')
        .evaluateAll((legs) => legs.map((leg) => leg.getAttribute("data-set")).toSorted()),
    )
    .toEqual(["false", "true"]);

  await chooseShellMode(page, "play");
  const hud = page.locator(".tool-hud");
  const hints = hud.locator(".tool-hints li");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await expect(hud.locator(".tool-title")).toHaveText("Playing");
  await expect(hints.and(page.locator('[data-hint="play"]'))).toHaveCount(1);
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await page.locator(":focus").blur();
  await page.keyboard.press("]");
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  const lever = page.locator(".switch-lever");
  await expect(lever).toHaveCount(1);
  const thrown = async () => [
    await panel.getAttribute("data-switches"),
    await lever.getAttribute("aria-pressed"),
  ];
  const states = [await thrown()];
  await lever.locator(".switch-lever-base").click();
  await expect(panel).toHaveAttribute("data-switches", "d");
  states.push(await thrown());
  await page.keyboard.press("]");
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await expect(panel).toHaveAttribute("data-switches", "d");
  await lever.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toHaveAttribute("data-switches", "s");
  states.push(await thrown());

  const driving = page.locator(".play-console");
  await expect(driving).toBeVisible();
  await expect(panel.locator(".play-throttle, .play-drive")).toHaveCount(0);
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect
    .poll(async () => Number(await driving.locator(".play-speed").textContent()))
    .toBeGreaterThan(0);
  const throttle = driving.locator('input[type="range"]');
  const target = await throttle.inputValue();
  await page.locator(":focus").blur();
  await lever.focus();
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-switches", "d");
  states.push(await thrown());

  expect(states).toEqual([
    ["s", "false"],
    ["d", "true"],
    ["s", "false"],
    ["d", "true"],
  ]);
  expect(Number(target)).toBeGreaterThan(0);
  expect(await throttle.inputValue()).toBe(target);
  await expect(driving.locator('[data-action="drive-forward"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await driving.locator('[data-action="throttle-up"]').click();
  await expect
    .poll(async () => Number(await throttle.inputValue()))
    .toBeGreaterThan(Number(target));
  await driving.locator('[data-action="drive-back"]').click();
  await expect(panel).toHaveAttribute("data-direction", "-1");
  await expect(driving.locator(".play-motion")).toContainText("backward");
  await expect(driving.locator('[data-action="drive-back"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await driving.locator(".play-stop").click();
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  const switchButton = driving.locator(".play-switch");
  const before = await lever.getAttribute("aria-pressed");
  const flipped = before === "true" ? "false" : "true";
  await expect(switchButton).toHaveAttribute("aria-pressed", before ?? "");
  await expect(lever).toHaveAttribute("data-locked", "false");
  await expect(lever.locator(".switch-lever-number")).toHaveText(
    (await switchButton.locator(".play-switch-number").textContent()) ?? "",
  );
  await expect(switchButton.locator(".play-switch-lever")).toHaveAttribute(
    "data-lever",
    before === "true" ? "branching" : "straight",
  );
  await page.getByRole("button", { name: "Free", exact: true }).click();
  await switchButton.hover();
  await expect(lever).toHaveAttribute("data-paired", "true");
  await expect(switchButton).toHaveAttribute("data-paired", "true");
  await lever.locator(".switch-lever-base").hover();
  await expect(switchButton).toHaveAttribute("data-paired", "true");
  await page.mouse.move(5, 5);
  await expect(switchButton).toHaveAttribute("data-paired", "false");
  await driving.locator('[data-action="throttle-up"]').focus();
  await page.keyboard.press("Tab");
  await expect(switchButton).toBeFocused();
  await expect(switchButton).toHaveAttribute("data-paired", "true");
  await expect(lever).toHaveAttribute("data-paired", "true");
  await lever.focus();
  await expect(switchButton).toHaveAttribute("data-paired", "true");
  await lever.blur();
  await expect(lever).toHaveAttribute("data-paired", "false");
  await switchButton.click();
  await page.mouse.move(5, 5);
  await expect(switchButton).toHaveAttribute("data-paired", "false");
  await page.keyboard.press("Shift");
  await expect(switchButton).toHaveAttribute("data-paired", "true");
  await expect(lever).toHaveAttribute("data-paired", "true");
  await switchButton.blur();
  await expect(lever).toHaveAttribute("data-paired", "false");
  await switchButton.dblclick();
  await expect(lever).toHaveAttribute("aria-pressed", flipped);
  await expect(switchButton).toHaveAttribute("aria-pressed", flipped);
  await expect(panel).toHaveAttribute("data-switches", flipped === "true" ? "d" : "s");

  await chooseShellMode(page, "build");
  const other = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted(
      (a, b) =>
        Math.hypot(b.x - middle.x, b.z - middle.z) - Math.hypot(a.x - middle.x, a.z - middle.z),
    )[0];
  if (!other) throw new Error("the oval has no second straight");
  await editor.placeAt(RIGHT_SWITCH, other);
  await editor.escape();
  await chooseShellMode(page, "play");
  const levers = page.locator(".switch-lever");
  const buttons = page.locator(".play-console .play-switch");
  await expect(buttons).toHaveCount(2);
  await page.getByRole("button", { name: "Free", exact: true }).click();
  await levers.nth(0).locator(".switch-lever-base").hover();
  await expect(levers.nth(0)).toHaveAttribute("data-paired", "true");
  await driving.locator('[data-action="throttle-up"]').focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(buttons.nth(1)).toBeFocused();
  await expect(buttons.nth(1)).toHaveAttribute("data-paired", "true");
  await expect(levers.nth(1)).toHaveAttribute("data-paired", "true");
  await expect(levers.nth(0)).toHaveAttribute("data-paired", "false");
  await page.mouse.move(6, 6);
  await expect(levers.nth(1)).toHaveAttribute("data-paired", "true");
  await levers.nth(0).locator(".switch-lever-base").hover();
  await expect(levers.nth(0)).toHaveAttribute("data-paired", "true");
  await expect(levers.nth(1)).toHaveAttribute("data-paired", "false");
});
