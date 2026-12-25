import {
  expect,
  test,
  type CDPSession,
  type Download,
  type Locator,
  type Page,
} from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  EditorPage,
  TRACK_ITEM,
  chooseFromFileMenu,
  chooseShellMode,
  newWorldFromFileMenu,
  serveLdrawLibrary,
} from "./editor-page.ts";

const PHONE = { width: 390, height: 844 } as const;
const READY_TIMEOUT_MS = 150_000;
const SELECTION_RGB = [0x1d, 0x63, 0xc9] as const;
const SELECTION_TOLERANCE = 10;
const LOOP_MIDDLE = { x: 0, z: 0 } as const;
const BASEPLATE = "ldraw:3811@2";
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const RUN_FROM = { x: -200, z: -200 } as const;
const RUN_TO = { x: 200, z: -200 } as const;
const BASEPLATE_CLEAR_OF_RUN = { x: 160, z: 160 } as const;
const PANELS = [
  ".chrome",
  ".library",
  ".side-panel",
  ".tool-hud",
  ".hotbar-dock",
  ".canvas-key",
] as const;
const LAYOUT_CLIP = { x: 420, y: 160, width: 740, height: 560 } as const;
const PLAN_ZOOM_STEPS = 3;
const THROTTLE_PRESSES = 3;
const TOUCH_STEPS = 12;
const FINGER_FROM = { x: 860, y: 520 } as const;
const FINGER_TO = { x: 700, y: 470 } as const;
const PINCH_FROM = [
  { x: 760, y: 470 },
  { x: 840, y: 470 },
] as const;
const PINCH_TO = [
  { x: 700, y: 470 },
  { x: 900, y: 470 },
] as const;
const TABLE_ZOOM = 500;
const TABLE_FROM = { x: 0, z: 0 } as const;
const TABLE_TO = { x: 960, z: 640 } as const;
const TABLE_EDGE = { x: 940, z: 320 } as const;
const TABLE_PULLED = { x: 1240, z: 320 } as const;
const MOUSE_DRAG_STEPS = 12;

interface Point {
  readonly x: number;
  readonly y: number;
}

type TouchPhase = "touchStart" | "touchMove" | "touchEnd";

function touch(cdp: CDPSession, type: TouchPhase, points: ReadonlyArray<Point>): Promise<unknown> {
  return cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map((point, id) => ({ x: point.x, y: point.y, id })),
  });
}

function between(from: ReadonlyArray<Point>, to: ReadonlyArray<Point>, t: number): Point[] {
  return from.map((start, i) => {
    const end = to[i] ?? start;
    return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
  });
}

async function slideFingers(
  cdp: CDPSession,
  from: ReadonlyArray<Point>,
  to: ReadonlyArray<Point>,
  midway: () => Promise<string | null>,
): Promise<string | null> {
  for (let down = 1; down <= from.length; down++)
    await touch(cdp, "touchStart", from.slice(0, down));
  for (let step = 1; step <= TOUCH_STEPS / 2; step++) {
    await touch(cdp, "touchMove", between(from, to, step / TOUCH_STEPS));
  }
  const seen = await midway();
  for (let step = TOUCH_STEPS / 2 + 1; step <= TOUCH_STEPS; step++) {
    await touch(cdp, "touchMove", between(from, to, step / TOUCH_STEPS));
  }
  await touch(cdp, "touchEnd", []);
  return seen;
}

interface PictureFile {
  readonly name: string;
  readonly bytes: Buffer;
}

interface PictureLook {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly selectionPixels: number;
}

async function openTrainLoop(page: Page): Promise<void> {
  await serveLdrawLibrary(page.context());
  await page.goto("/?api=webgl2&state=1");
  const editor = page.locator(".editor");
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: READY_TIMEOUT_MS });
  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await expect(editor).toHaveAttribute("data-meshes", "settled", { timeout: READY_TIMEOUT_MS });
  await expect(editor).not.toHaveAttribute("data-far-tier", "loading");
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function resting(page: Page, camera: Locator): Promise<boolean> {
  const before = await camera.textContent();
  await settled(page);
  return (await camera.textContent()) === before;
}

function lookAt(page: Page, png: Buffer): Promise<PictureLook> {
  return page.evaluate(
    async ({ base64, selection, tolerance }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2D canvas to read the picture with");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let selectionPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const near =
          Math.abs((data[i] ?? 0) - selection[0]) <= tolerance &&
          Math.abs((data[i + 1] ?? 0) - selection[1]) <= tolerance &&
          Math.abs((data[i + 2] ?? 0) - selection[2]) <= tolerance;
        if (near) selectionPixels++;
      }
      return { widthPx: canvas.width, heightPx: canvas.height, selectionPixels };
    },
    { base64: png.toString("base64"), selection: SELECTION_RGB, tolerance: SELECTION_TOLERANCE },
  );
}

async function pictureFile(download: Download): Promise<PictureFile> {
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

async function savedPicture(page: Page, action: string): Promise<PictureFile> {
  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, action);
  return pictureFile(await download);
}

async function savedRightAfterSelectingAll(page: Page, button: string): Promise<PictureFile> {
  const download = page.waitForEvent("download");
  await page.evaluate((selector) => {
    const save = document.querySelector<HTMLElement>(selector);
    if (!save) throw new Error(`no ${selector} to click`);
    const selectAll = new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true });
    return new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        (document.activeElement ?? document.body).dispatchEvent(selectAll);
        requestAnimationFrame(() => {
          save.click();
          resolve();
        });
      });
    });
  }, button);
  return pictureFile(await download);
}

async function tableRects(built: EditorPage) {
  const [plan] = await built.plans();
  return (plan?.footprint.tables ?? []).map(({ rect }) => rect);
}

async function canvasSize(page: Page): Promise<{ widthPx: number; heightPx: number }> {
  return page.locator("canvas.scene").evaluate((canvas: HTMLCanvasElement) => ({
    widthPx: canvas.width,
    heightPx: canvas.height,
  }));
}

test("the showcase view hides the editor and its overlays, keeps the camera and the selection, refuses edits, and Esc brings the editor back without the refusals made in the showcase", async ({
  page,
}) => {
  const built = await EditorPage.open(page);
  await built.placeAt(BASEPLATE, { x: 0, z: 0 });
  await built.choose(TRACK_ITEM);
  await built.dragTrack(RUN_FROM, RUN_TO);
  await built.escape();
  expect(await built.select(BASEPLATE_CLEAR_OF_RUN)).toBe(BASEPLATE);
  await expect(page.locator('.canvas-key li[data-cue="end-open"]')).toBeAttached();
  const editor = page.locator(".editor");
  const camera = page.locator("#camera-state");
  const selected = await editor.getAttribute("data-selection-count");
  const placements = await page.locator("#edit-state").getAttribute("data-placements");
  await settled(page);
  const editingLook = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const view = await camera.textContent();

  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  for (const panel of PANELS) await expect(page.locator(panel)).toBeHidden();
  await expect(page.locator(".showcase-bar")).toBeVisible();
  await expect(page.locator("footer.editor-footer")).toBeVisible();
  await page.keyboard.press("Delete");
  await page.keyboard.press("t");
  await settled(page);
  const showcaseLook = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const showcase = {
    camera: await camera.textContent(),
    placements: await page.locator("#edit-state").getAttribute("data-placements"),
    mode: await editor.getAttribute("data-mode"),
  };

  await page.keyboard.press("Escape");
  await expect(editor).toHaveAttribute("data-showcase", "off");
  for (const panel of PANELS) await expect(page.locator(panel)).toBeVisible();
  await expect(page.locator(".showcase-bar")).toBeHidden();
  const lineAfterLeaving = await page.locator(".tool-outcome").textContent();

  expect(editingLook.selectionPixels).toBeGreaterThan(0);
  expect({ ...showcase, selectionPixels: showcaseLook.selectionPixels, lineAfterLeaving }).toEqual({
    camera: view,
    placements,
    mode: "select",
    selectionPixels: 0,
    lineAfterLeaving: "",
  });
  await expect(editor).toHaveAttribute("data-selection-count", selected ?? "");

  await page.keyboard.press("p");
  const scaleBar = page.locator(".scale-bar");
  await expect(scaleBar).toBeVisible();
  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  await expect(scaleBar).toHaveCount(1);
  await expect(scaleBar).toBeHidden();
});

test("Save picture saves the 3D view and the 2D plan at the canvas size, named after the world, with none of the editor's overlays, and twice the size on request", async ({
  page,
}) => {
  const built = await EditorPage.openStarter(page, "train-loop");
  expect(await built.select(LOOP_MIDDLE)).toBe(BASEPLATE);
  const canvas = await canvasSize(page);
  await settled(page);
  const orbitView = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const orbit = await savedPicture(page, "save-picture");
  await expect(page.locator('.world-title [data-picture="saved"]')).toContainText(orbit.name);
  await page.keyboard.press("p");
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  for (let step = 0; step < PLAN_ZOOM_STEPS; step++) await page.keyboard.press("=");
  const camera = page.locator("#camera-state");
  await expect.poll(async () => resting(page, camera)).toBe(true);
  await expect(page.locator(".editor")).toHaveAttribute("data-meshes", "settled");
  await settled(page);
  const planView = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const plan = await savedPicture(page, "save-picture-2x");

  expect([orbitView.selectionPixels, planView.selectionPixels].every((count) => count > 0)).toBe(
    true,
  );
  expect([
    { name: orbit.name, ...(await lookAt(page, orbit.bytes)) },
    { name: plan.name, ...(await lookAt(page, plan.bytes)) },
  ]).toEqual([
    { name: "Train-loop.3d.png", ...canvas, selectionPixels: 0 },
    {
      name: "Train-loop.plan.2x.png",
      widthPx: canvas.widthPx * 2,
      heightPx: canvas.heightPx * 2,
      selectionPixels: 0,
    },
  ]);
  expect(await canvasSize(page)).toEqual(canvas);
});

test("in a phone-wide window the showcase bar keeps the saved picture's whole name and both its buttons on screen", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await EditorPage.open(page);
  await newWorldFromFileMenu(page, "Greater Pacific Northwest Winter Exposition");
  await page.locator('.welcome [data-action="start-empty"]').click();
  await page.keyboard.press("h");
  const bar = page.getByRole("toolbar", { name: "Showcase view" });
  const save = bar.getByRole("button", { name: "Save picture" });
  await save.click();
  const status = bar.locator('[data-picture="saved"]');
  await expect(status).toBeVisible();
  for (const shown of [status, save, bar.getByRole("button", { name: "Leave" })]) {
    await expect(shown).toBeInViewport({ ratio: 1 });
  }
});

test("Save picture leaves out of the 3D view a selection the editor drew in the same animation frame as the click, at either size", async ({
  page,
}) => {
  await EditorPage.openStarter(page, "train-loop");
  const fileMenu = page.locator(".menubar .menu-button", { hasText: "File" });
  const canvas = await canvasSize(page);
  await fileMenu.click();
  const picture = await savedRightAfterSelectingAll(
    page,
    '.menu-list [data-action="save-picture"]',
  );
  await fileMenu.click();
  const doubled = await savedRightAfterSelectingAll(
    page,
    '.menu-list [data-action="save-picture-2x"]',
  );
  await settled(page);
  const onScreen = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));

  expect(onScreen.selectionPixels).toBeGreaterThan(0);
  expect([
    { name: picture.name, ...(await lookAt(page, picture.bytes)) },
    { name: doubled.name, ...(await lookAt(page, doubled.bytes)) },
  ]).toEqual([
    { name: "Train-loop.3d.png", ...canvas, selectionPixels: 0 },
    {
      name: "Train-loop.3d.2x.png",
      widthPx: canvas.widthPx * 2,
      heightPx: canvas.heightPx * 2,
      selectionPixels: 0,
    },
  ]);
});

test("while a train runs, Space in the showcase stops it, and after a click on the bar's Save picture it stops the train rather than saving a second picture", async ({
  page,
}) => {
  await openTrainLoop(page);
  const editor = page.locator(".editor");
  await chooseShellMode(page, "play");
  const cab = page.locator("section.play-panel");
  await expect(cab).toHaveAttribute("data-play-status", "running");
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await cab.getAttribute("data-speed"))).toBeGreaterThan(0);
  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  const pictures: string[] = [];
  page.on("download", (download) => pictures.push(download.suggestedFilename()));
  const savePicture = page.locator('.showcase-bar [data-action="save-picture"]');
  await savePicture.click();
  await expect.poll(() => pictures.length).toBe(1);

  await page.keyboard.press(" ");
  await expect(cab).toHaveAttribute("data-speed", "0.0");
  await settled(page);

  expect({ pictures, showcase: await editor.getAttribute("data-showcase") }).toEqual({
    pictures: ["Train-loop.3d.png"],
    showcase: "on",
  });
});

test("the showcase takes the route arrows off a laid switch, and leaving it puts them back", async ({
  page,
}) => {
  const built = await EditorPage.open(page);
  await built.placeAt(RIGHT_SWITCH, LOOP_MIDDLE);
  await built.escape();
  const editor = page.locator(".editor");
  const routes = page.locator(".switch-routes");
  await expect(routes).toBeVisible();

  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  await expect(routes).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(editor).toHaveAttribute("data-showcase", "off");
  await expect(routes).toBeVisible();
});

test("the showcase and Play are left one at a time: Esc in the showcase leaves only the showcase, and Shift+P in the showcase leaves only Play", async ({
  page,
}) => {
  await openTrainLoop(page);
  const editor = page.locator(".editor");
  const cab = page.locator("section.play-panel");
  const trainNames = page.locator(".train-tags");
  await chooseShellMode(page, "play");
  await expect(cab).toHaveAttribute("data-play-status", "running");
  await expect(trainNames).toBeVisible();
  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  await expect(trainNames).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveAttribute("data-showcase", "off");
  const playAfterEscape = await cab.getAttribute("data-play-status");
  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");

  await page.keyboard.press("Shift+P");
  await expect(cab).toHaveAttribute("data-play-status", "idle");

  expect({ playAfterEscape, showcase: await editor.getAttribute("data-showcase") }).toEqual({
    playAfterEscape: "running",
    showcase: "on",
  });
});

test("Layers, which only Ctrl+K offers and which reveals the right column, leaves the showcase so its panel shows", async ({
  page,
}) => {
  await openTrainLoop(page);
  const editor = page.locator(".editor");
  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  await expect(page.locator(".side-panel")).toBeHidden();

  await page.keyboard.press("Control+k");
  await page.locator(".cmdk-input").fill("layers");
  await page.keyboard.press("Enter");

  await expect(editor).toHaveAttribute("data-showcase", "off");
  await expect(page.locator(".layers-panel")).toBeVisible();
  await expect(page.locator(".cmdk")).toHaveCount(0);
});

test("the showcase puts the table tool down, so a drag from the edge of a drawn table, which resizes it while editing, resizes nothing", async ({
  page,
}) => {
  const built = await EditorPage.open(page);
  const editor = page.locator(".editor");
  const canvas = page.locator("canvas.scene");
  await built.zoom(TABLE_ZOOM);
  await built.press("b");
  await built.dragFrom(TABLE_FROM, TABLE_TO);
  const pulled = await built.screenOf(TABLE_PULLED);
  const edge = await built.screenOf(TABLE_EDGE);
  await expect(editor).toHaveAttribute("data-mode", "table");
  await expect(canvas).toHaveAttribute("data-table-cursor", /resize$/);
  const drawn = await tableRects(built);
  const placements = await page.locator("#edit-state").getAttribute("data-placements");

  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  await page.mouse.move(pulled.sx, pulled.sy);
  await page.mouse.move(edge.sx, edge.sy);
  await settled(page);
  const showcaseCursor = await canvas.getAttribute("data-table-cursor");
  await page.mouse.down();
  for (let step = 1; step <= MOUSE_DRAG_STEPS; step++) {
    const t = step / MOUSE_DRAG_STEPS;
    await page.mouse.move(edge.sx + (pulled.sx - edge.sx) * t, edge.sy + (pulled.sy - edge.sy) * t);
  }
  await page.mouse.up();
  await settled(page);
  const showcase = {
    mode: await editor.getAttribute("data-mode"),
    selection: await editor.getAttribute("data-selection-count"),
    showcaseCursor,
  };
  await page.keyboard.press("Escape");
  await expect(editor).toHaveAttribute("data-showcase", "off");

  expect(drawn).toHaveLength(1);
  expect({
    ...showcase,
    tables: await tableRects(built),
    placements: await page.locator("#edit-state").getAttribute("data-placements"),
  }).toEqual({
    mode: "select",
    selection: "0",
    showcaseCursor: null,
    tables: drawn,
    placements,
  });
});

test.describe("on a touchscreen", () => {
  test.use({ hasTouch: true });

  test("the showcase view turns a finger drag into an orbit and a two-finger spread into a zoom, and a tap selects nothing", async ({
    page,
  }) => {
    await openTrainLoop(page);
    const editor = page.locator(".editor");
    const camera = page.locator("#camera-state");
    const canvas = page.locator("canvas.scene");
    const placements = await page.locator("#edit-state").getAttribute("data-placements");
    const cdp = await page.context().newCDPSession(page);
    await page.keyboard.press("h");
    await expect(editor).toHaveAttribute("data-showcase", "on");
    await expect.poll(async () => resting(page, camera)).toBe(true);
    const start = await camera.textContent();

    const fingerDrag = await slideFingers(cdp, [FINGER_FROM], [FINGER_TO], () =>
      canvas.getAttribute("data-drag"),
    );
    await expect.poll(async () => resting(page, camera)).toBe(true);
    const orbited = await camera.textContent();
    const spread = await slideFingers(cdp, PINCH_FROM, PINCH_TO, () =>
      canvas.getAttribute("data-drag"),
    );
    await expect.poll(async () => resting(page, camera)).toBe(true);
    const zoomed = await camera.textContent();
    await page.touchscreen.tap(FINGER_FROM.x, FINGER_FROM.y);
    await settled(page);

    expect({
      fingerDrag,
      orbited: orbited !== start,
      spread,
      zoomed: zoomed !== orbited,
      placements: await page.locator("#edit-state").getAttribute("data-placements"),
      selection: await editor.getAttribute("data-selection-count"),
      showcase: await editor.getAttribute("data-showcase"),
    }).toEqual({
      fingerDrag: "orbit",
      orbited: true,
      spread: "pinch",
      zoomed: true,
      placements,
      selection: "0",
      showcase: "on",
    });
  });
});
