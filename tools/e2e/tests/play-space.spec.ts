import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, nearestLattice } from "./editor-page.ts";

const MY_LOG_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url),
);
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;

test("in Play, Space stops a user's own train without pressing the camera button a mouse click focused, still presses a camera button reached by Tab, and on the Throttle still stops the train", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const train = await editor.importModel(MY_LOG_TRAIN);
  expect(train.status, train.text).toBe("placeable");
  await editor.placeAt(train.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.startPlay();
  const panel = page.locator("section.play-panel");
  const speed = async () => Number(await panel.getAttribute("data-speed"));
  const camera = (mode: string) => page.locator(`.play-camera [data-camera="${mode}"]`);
  const chosenCamera = () =>
    page.locator('.play-camera [aria-pressed="true"]').getAttribute("data-camera");
  const throttle = page.locator(".play-throttle input");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await page.keyboard.press("]");
  await expect.poll(speed).toBeGreaterThan(0);

  await camera("free").click();
  const clicked = await chosenCamera();
  await camera("chase").dispatchEvent("click");
  const switched = await chosenCamera();
  const focusStayedOnClicked = await camera("free").evaluate(
    (button) => button === document.activeElement,
  );
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  const afterMouseSpace = await chosenCamera();

  await page.keyboard.press("]");
  await expect.poll(speed).toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  await expect(camera("follow")).toBeFocused();
  await page.keyboard.press(" ");
  const afterTabSpace = await chosenCamera();
  const stillMoving = await speed();

  await throttle.focus();
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");

  expect({
    clicked,
    switched,
    focusStayedOnClicked,
    afterMouseSpace,
    afterTabSpace,
    moving: stillMoving > 0,
  }).toEqual({
    clicked: "free",
    switched: "chase",
    focusStayedOnClicked: true,
    afterMouseSpace: "chase",
    afterTabSpace: "follow",
    moving: true,
  });
  await expect(throttle).toHaveValue("0");

  await page.locator('[data-action="drive-forward"]').focus();
  await page.keyboard.press("Shift+P");
  await expect(page.locator(".hotbar button").first()).toBeVisible();
  await expect(page.locator("#layout")).toBeFocused();
});

test("in Play, Space starts a user's own train from rest, stops it after Forward is clicked, starts it again at the speed it had after Back is clicked and Space stops it, and types a space in Find's search without driving", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const train = await editor.importModel(MY_LOG_TRAIN);
  expect(train.status, train.text).toBe("placeable");
  await editor.placeAt(train.item, { x: 0, z: 0 });
  await editor.escape();
  await page.locator('.toolbar [data-action="undo"]').focus();
  await editor.startPlay();
  await expect(page.locator("#layout")).toBeFocused();
  const panel = page.locator("section.play-panel");
  const throttle = page.locator(".play-throttle input");
  const forward = page.locator('[data-action="drive-forward"]');
  const back = page.locator('[data-action="drive-back"]');
  const stop = page.locator(".play-console .play-stop");
  const target = async () => Number(await throttle.inputValue());
  await expect(panel).toHaveAttribute("data-speed", "0.0");

  await page.keyboard.press(" ");
  await expect.poll(target).toBeGreaterThan(0);
  const started = await target();

  await forward.click();
  await expect.poll(target).toBe(started);
  await expect(stop).toBeEnabled();
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  await stop.evaluate((button: HTMLButtonElement) => {
    const playPanel = document.querySelector("section.play-panel");
    const throttleInput = document.querySelector<HTMLInputElement>(".play-throttle input");
    if (!playPanel || !throttleInput) throw new Error("Play has no panel or throttle");
    const seen = new Set<string>();
    button.dataset["whileBraking"] = "none";
    const record = () => {
      if (throttleInput.value !== "0" || Number(playPanel.getAttribute("data-speed")) <= 0) return;
      seen.add(button.ariaDisabled === "true" ? "off" : "on");
      button.dataset["whileBraking"] = [...seen].join(",");
    };
    const observer = new MutationObserver(record);
    observer.observe(button, { attributes: true, attributeFilter: ["aria-disabled"] });
    observer.observe(playPanel, { attributes: true, attributeFilter: ["data-speed"] });
    observer.observe(throttleInput, { attributes: true });
    throttleInput.addEventListener("input", record);
    throttleInput.addEventListener("change", record);
  });
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await expect(stop).not.toHaveAttribute("data-while-braking", /(^|,)on(,|$)/u);
  await expect(stop).toBeDisabled();

  await back.click();
  await expect.poll(target).toBeLessThan(0);
  const backward = await target();
  await page.keyboard.press(" ");
  await expect.poll(target).toBe(0);
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await page.keyboard.press(" ");
  await expect.poll(target).toBe(backward);
  await page.keyboard.press(" ");
  await expect.poll(target).toBe(0);

  await page.keyboard.press("Control+k");
  const find = page.locator(".cmdk-input");
  await find.pressSequentially("lo g");
  await expect(find).toHaveValue("lo g");
  expect(await target()).toBe(0);
});
