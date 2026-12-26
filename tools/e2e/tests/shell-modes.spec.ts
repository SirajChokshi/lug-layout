import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, nearestLattice } from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const WAGONS_AT = { x: 0, z: 0 };

const SECTIONS = {
  library: ".library",
  layers: ".layers-panel",
  checks: ".layout-checks",
  minimap: ".minimap",
  play: "section.play-panel",
  event: ".event-panel",
  plan: ".plan-panel",
  parts: ".bom",
  hotbar: ".hotbar",
  drawTrack: '.toolbar [data-action="draw-track"]',
  find: '.toolbar [data-action="open-palette"]',
} as const;

async function shown(page: Page): Promise<ReadonlyArray<string>> {
  const visible: string[] = [];
  for (const [name, selector] of Object.entries(SECTIONS)) {
    if (await page.locator(selector).isVisible()) visible.push(name);
  }
  return visible;
}

async function view(page: Page): Promise<string | null> {
  return page.locator(".view-controls").getAttribute("data-view");
}

test("the reason Play has nothing to run goes away on leaving for Plan", async ({ page }) => {
  const editor = await EditorPage.open(page);
  const outcome = page.locator(".tool-outcome");
  await editor.chooseMode("play");
  await expect(outcome).toContainText("no track is laid");
  await editor.chooseMode("plan");
  await expect(outcome).toBeEmpty({ timeout: 1000 });
});

test("Build, Plan and Play each show their own panels and open in 3D, 2D and 3D; entering Plan puts the track tool down so a drag there lays no track; entering Play runs a user's own train standing still, and Leave play, Shift+P or Build leave Play, stop it and give back the view it was entered from, the 2D plan in Build and 3D in Plan included; a tool picked in Play goes to Build and the table tool to Plan; the palette switches too", async ({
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
  expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.placeAt(wagons.item, WAGONS_AT);
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);

  const build = { mode: "build", view: await view(page), shown: await shown(page) };
  await editor.choose(TRACK_ITEM);
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  const piecesBeforePlan = (await editor.trackCounts()).pieces;
  await editor.chooseMode("plan");
  await expect(editor.root).toHaveAttribute("data-mode", "select");
  await editor.dragTrack({ x: -400, z: 600 }, { x: 400, z: 600 });
  expect((await editor.trackCounts()).pieces).toBe(piecesBeforePlan);
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await editor.chooseMode("plan");
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await page.locator(".toolbar").getByRole("button", { name: "Select" }).click();
  await expect(editor.root).toHaveAttribute("data-mode", "select");
  const plan = { mode: "plan", view: await view(page), shown: await shown(page) };
  await editor.chooseMode("play");
  const play = { mode: "play", view: await view(page), shown: await shown(page) };
  expect([build, plan, play]).toEqual([
    {
      mode: "build",
      view: "orbit",
      shown: ["library", "layers", "checks", "minimap", "parts", "hotbar", "drawTrack", "find"],
    },
    {
      mode: "plan",
      view: "plan",
      shown: [
        "library",
        "layers",
        "checks",
        "event",
        "plan",
        "parts",
        "hotbar",
        "drawTrack",
        "find",
      ],
    },
    { mode: "play", view: "orbit", shown: ["minimap", "play", "find"] },
  ]);

  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await editor.chooseMode("build");
  await expect(panel).toHaveAttribute("data-play-status", "idle");
  const buildView = await editor.restingView();

  await editor.chooseMode("play");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await editor.press("]");
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  await panel.locator('[data-action="stop-play"]').click();
  await expect(panel).toHaveAttribute("data-play-status", "idle");
  await expect(editor.root).toHaveAttribute("data-shell-mode", "build");
  expect(await editor.restingView()).toBe(buildView);

  await editor.startPlay();
  await expect(editor.root).toHaveAttribute("data-shell-mode", "play");
  await editor.press("Shift+P");
  await expect(page.locator("section.play-panel")).toHaveAttribute("data-play-status", "idle");
  await expect(editor.root).toHaveAttribute("data-shell-mode", "build");

  await editor.chooseMode("play");
  await editor.press("t");
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await expect(editor.root).toHaveAttribute("data-shell-mode", "build");

  await editor.press("b");
  await expect(editor.root).toHaveAttribute("data-mode", "table");
  await expect(editor.root).toHaveAttribute("data-shell-mode", "plan");
  await editor.chooseMode("build");
  await expect(editor.root).toHaveAttribute("data-mode", "select");

  for (const [mode, other] of [
    ["build", "view-plan"],
    ["plan", "view-orbit"],
  ] as const) {
    await editor.chooseMode(mode);
    await page.locator(`[data-action="${other}"]`).click();
    const chosen = { mode, view: await view(page), camera: await editor.restingView() };
    for (const leave of ["stop-play", `${mode}-mode`]) {
      await editor.startPlay();
      await page.locator(`[data-action="${leave}"]`).click();
      await expect(page.locator("section.play-panel")).toHaveAttribute("data-play-status", "idle");
      expect({
        mode: await editor.root.getAttribute("data-shell-mode"),
        view: await view(page),
        camera: await editor.restingView(),
      }).toEqual(chosen);
    }
    await editor.startPlay();
    const destination = mode === "build" ? "plan" : "build";
    await editor.chooseMode(destination);
    await expect(page.locator("section.play-panel")).toHaveAttribute("data-play-status", "idle");
    await expect(editor.root).toHaveAttribute("data-shell-mode", destination);
    await expect(page.locator(".view-controls")).toHaveAttribute(
      "data-view",
      destination === "plan" ? "plan" : "orbit",
    );
  }
  await editor.chooseMode("build");

  await editor.press("/");
  await page.locator(".cmdk-input").fill("plan mode");
  await expect(page.locator(".cmdk-result").first()).toHaveAttribute(
    "data-result",
    "command:plan-mode",
  );
  await page.keyboard.press("Enter");
  await expect(page.locator(".cmdk")).toHaveCount(0);
  await expect(editor.root).toHaveAttribute("data-shell-mode", "plan");
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
});
