import { expect, test, type Locator } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, nearestLattice, serveLdrawLibrary } from "./editor-page.ts";

const READY_TIMEOUT_MS = 150_000;
const MY_LOG_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url),
);

async function trainStates(panel: Locator): Promise<string[]> {
  return panel.locator(".play-train-list .play-train-state").allTextContents();
}

async function chosenRoutes(panel: Locator): Promise<number[]> {
  return panel
    .locator(".play-train-list li")
    .evaluateAll((rows) => rows.map((row) => Number(row.getAttribute("data-route"))));
}

test("Run all trains sends each train on Station Street's passing siding off on its own route, and the builder can give one train another route", async ({
  page,
}) => {
  await serveLdrawLibrary(page.context());
  await page.goto("/?api=webgl2&state=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  const welcome = page.locator(".welcome");
  await welcome.locator('[data-starter="station-street"]').click();
  await expect(welcome).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await page.keyboard.press("Shift+P");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running", { timeout: READY_TIMEOUT_MS });
  await expect.poll(async () => chosenRoutes(panel)).toEqual([-1, -1]);

  await panel.locator('[data-action="run-all-trains"]').click();
  await expect
    .poll(async () => (await chosenRoutes(panel)).every((route) => route >= 0))
    .toBe(true);
  await expect
    .poll(async () => (await trainStates(panel)).every((state) => state.includes("studs/s")))
    .toBe(true);
  await expect(page.locator('.train-route-line[data-train="0"]').first()).toBeAttached();
  await expect(page.locator('.train-route-line[data-train="1"]').first()).toBeAttached();

  const lines = await page
    .locator(".train-route-line")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-train")));
  expect(new Set(lines)).toEqual(new Set(["0", "1"]));

  const second = panel.locator('[data-train-route="1"]');
  const options = await second.locator("option").count();
  expect(options).toBeGreaterThan(2);
  const current = (await chosenRoutes(panel))[1] ?? 0;
  const other = current === 0 ? 1 : 0;
  await second.selectOption(String(other));
  await expect.poll(async () => (await chosenRoutes(panel))[1]).toBe(other);

  await second.selectOption("-1");
  await expect.poll(async () => (await chosenRoutes(panel))[1]).toBe(-1);
  await expect(page.locator('.train-route-line[data-train="1"]')).toHaveCount(0);
});

test("a builder's own imported train runs on a route Play finds for it", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === 0);
  const west = ends.find((end) => end.heading === 8);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const train = await editor.importModel(MY_LOG_TRAIN);
  expect(train.status, train.text).toBe("placeable");
  await editor.placeAt(train.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.startPlay();
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  const select = panel.locator('[data-train-route="0"]');
  await expect(select.locator("option").nth(1)).toContainText("Loop");
  await select.selectOption("0");
  await expect.poll(() => chosenRoutes(panel)).toEqual([0]);
  await expect.poll(async () => (await trainStates(panel))[0] ?? "").toContain("studs/s");
});
