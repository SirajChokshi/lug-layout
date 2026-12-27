import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { EditorPage, type CameraView, type ScreenPoint } from "./editor-page.ts";

const PAGE_ZOOM = 1.1;
const CHROME_ZOOM_LEVEL_BASE = 1.2;
const SWIPE_EVENTS = 24;
const TRACKPAD_STEP_PX = 3.5;
const TRACKPAD_CROSS_STEP_PX = 2.25;
const FLICK_STEPS_PX: ReadonlyArray<number> = [2, 5, 9, 14, 20, 28, 36, 30, 22, 15, 9, 4];
const MOUSE_NOTCH_PX = 100;
const MOUSE_NOTCHES = 3;
const EVENT_GAP_MS = 16;
const HAND_BETWEEN_DEVICES_MS = 1000;
const DISTANCE_DIGITS = 6;

interface WheelStep {
  readonly deltaX: number;
  readonly deltaY: number;
}

class CanvasWheel {
  private constructor(
    private readonly page: Page,
    private readonly cdp: CDPSession,
    private readonly at: ScreenPoint,
  ) {}

  static async atCentre(editor: EditorPage): Promise<CanvasWheel> {
    const cdp = await editor.page.context().newCDPSession(editor.page);
    await editor.page.evaluate((gap) => {
      let clock = performance.now();
      window.addEventListener(
        "wheel",
        (event) => {
          const root = document.documentElement;
          clock += gap + Number(root.dataset["wheelPause"] ?? 0);
          delete root.dataset["wheelPause"];
          Object.defineProperty(event, "timeStamp", { value: clock });
        },
        { capture: true },
      );
    }, EVENT_GAP_MS);
    return new CanvasWheel(editor.page, cdp, await editor.canvasCentre());
  }

  async scroll(step: WheelStep, events: number): Promise<void> {
    for (let event = 0; event < events; event++) {
      await this.cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: this.at.sx,
        y: this.at.sy,
        deltaX: step.deltaX,
        deltaY: step.deltaY,
        pointerType: "mouse",
      });
    }
  }

  async pause(ms: number): Promise<void> {
    await this.page.evaluate(
      (pause) =>
        new Promise<void>((resolve) => {
          document.documentElement.dataset["wheelPause"] = String(pause);
          let frames = 0;
          const next = (): void => {
            frames++;
            if (frames >= 6) resolve();
            else requestAnimationFrame(next);
          };
          requestAnimationFrame(next);
        }),
      ms,
    );
  }
}

function targetShift(before: CameraView, after: CameraView): number {
  return Math.hypot(after.targetX - before.targetX, after.targetZ - before.targetZ);
}

test("the first two-finger trackpad swipe straight up pans the view instead of zooming it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const wheel = await CanvasWheel.atCentre(editor);
  const before = await editor.restingCameraView();

  await wheel.scroll({ deltaX: 0, deltaY: TRACKPAD_STEP_PX }, SWIPE_EVENTS);
  const after = await editor.restingCameraView();

  expect(after.distance).toBeCloseTo(before.distance, DISTANCE_DIGITS);
  expect(targetShift(before, after)).toBeGreaterThan(0);
});

test("a fast straight two-finger flick keeps panning while its events grow past a line of scroll", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const wheel = await CanvasWheel.atCentre(editor);
  const before = await editor.restingCameraView();

  for (const deltaY of FLICK_STEPS_PX) await wheel.scroll({ deltaX: 0, deltaY }, 1);
  const after = await editor.restingCameraView();

  expect(after.distance).toBeCloseTo(before.distance, DISTANCE_DIGITS);
  expect(targetShift(before, after)).toBeGreaterThan(0);
});

test("a mouse wheel notch zooms after a diagonal trackpad swipe has panned, and the next swipe pans again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const wheel = await CanvasWheel.atCentre(editor);
  const start = await editor.restingCameraView();

  await wheel.scroll({ deltaX: TRACKPAD_CROSS_STEP_PX, deltaY: TRACKPAD_STEP_PX }, SWIPE_EVENTS);
  const panned = await editor.restingCameraView();
  expect(panned.distance).toBeCloseTo(start.distance, DISTANCE_DIGITS);
  expect(targetShift(start, panned)).toBeGreaterThan(0);

  await wheel.pause(HAND_BETWEEN_DEVICES_MS);
  await wheel.scroll({ deltaX: 0, deltaY: MOUSE_NOTCH_PX }, MOUSE_NOTCHES);
  const zoomed = await editor.restingCameraView();
  expect(zoomed.distance).toBeGreaterThan(panned.distance);

  await wheel.pause(HAND_BETWEEN_DEVICES_MS);
  await wheel.scroll({ deltaX: 0, deltaY: TRACKPAD_STEP_PX }, SWIPE_EVENTS);
  const pannedAgain = await editor.restingCameraView();
  expect(pannedAgain.distance).toBeCloseTo(zoomed.distance, DISTANCE_DIGITS);
  expect(targetShift(zoomed, pannedAgain)).toBeGreaterThan(0);
});

test("a mouse wheel notch still zooms at 110% page zoom, which Chrome divides wheel deltas by", async ({
  playwright,
  launchOptions,
  baseURL,
  viewport,
  deviceScaleFactor,
}) => {
  const profile = test.info().outputPath("profile");
  await mkdir(`${profile}/Default`, { recursive: true });
  await writeFile(
    `${profile}/Default/Preferences`,
    JSON.stringify({
      partition: {
        default_zoom_level: { x: Math.log(PAGE_ZOOM) / Math.log(CHROME_ZOOM_LEVEL_BASE) },
      },
    }),
  );
  const context = await playwright.chromium.launchPersistentContext(profile, {
    ...launchOptions,
    ...(baseURL ? { baseURL } : {}),
    viewport,
    ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const editor = await EditorPage.open(page);
    expect(await page.evaluate(() => devicePixelRatio)).toBeCloseTo(
      PAGE_ZOOM * (deviceScaleFactor ?? 1),
    );
    const wheel = await CanvasWheel.atCentre(editor);
    const before = await editor.restingCameraView();

    await wheel.scroll({ deltaX: 0, deltaY: MOUSE_NOTCH_PX }, MOUSE_NOTCHES);
    const after = await editor.restingCameraView();

    expect(after.distance).toBeGreaterThan(before.distance);
  } finally {
    await context.close();
  }
});
