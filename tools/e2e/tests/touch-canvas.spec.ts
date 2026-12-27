import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD } from "./editor-page.ts";

test.use({ hasTouch: true });

const CABIN_FILE = "my-signal-cabin.ldr";
const BASEPLATE = "ldraw:3811@2";
const STEPS = 12;
const PINCH_SPREAD_PX = 120;
const PAN_PX = { x: 120, y: 80 };
const TWIST_RADIANS = Math.PI / 6;
const TILT_PX = 100;
const ANCHORED_PINCH_PX = { still: -100, from: 20, to: 200 };
const DIAGONAL_PINCH_PX = { half: 40, out: 40, drift: 30 };
const LAST_MOVE_SPREAD_PX = 12;

const USER_CABIN = [
  `0 ${CABIN_FILE}, a user's own signal cabin of official parts on a 6 x 8 plate`,
  `0 Name: ${CABIN_FILE}`,
  "0 Author: lug-layout e2e",
  "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 4 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 1 -20 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "",
].join("\n");

type TouchPhase = "touchStart" | "touchMove" | "touchEnd";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface CameraView {
  readonly targetX: number;
  readonly targetZ: number;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

class Fingers {
  constructor(
    private readonly page: Page,
    private readonly cdp: CDPSession,
  ) {}

  static async of(page: Page): Promise<Fingers> {
    return new Fingers(page, await page.context().newCDPSession(page));
  }

  private async send(type: TouchPhase, points: ReadonlyArray<Point>): Promise<void> {
    await this.cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((point, id) => ({ x: point.x, y: point.y, id })),
    });
  }

  async tap(at: Point): Promise<void> {
    await this.page.touchscreen.tap(at.x, at.y);
  }

  async drag(from: Point, to: Point): Promise<void> {
    await this.slide([from], [to]);
  }

  async press(at: ReadonlyArray<Point>): Promise<void> {
    for (let down = 1; down <= at.length; down++) {
      await this.send("touchStart", at.slice(0, down));
    }
  }

  async moveTo(at: ReadonlyArray<Point>): Promise<void> {
    await this.send("touchMove", at);
  }

  async lift(): Promise<void> {
    await this.send("touchEnd", []);
    await nextFrames(this.page);
  }

  async moveAndLift(at: ReadonlyArray<Point>): Promise<void> {
    await Promise.all([this.send("touchMove", at), this.send("touchEnd", [])]);
    await nextFrames(this.page);
  }

  async slide(from: ReadonlyArray<Point>, to: ReadonlyArray<Point>): Promise<void> {
    await this.press(from);
    for (let step = 1; step <= STEPS; step++) await this.moveTo(between(from, to, step / STEPS));
    await this.lift();
  }
}

function between(
  from: ReadonlyArray<Point>,
  to: ReadonlyArray<Point>,
  t: number,
): ReadonlyArray<Point> {
  return from.map((start, i) => {
    const end = to[i] ?? start;
    return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
  });
}

async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

type WebKitGesture = "gesturestart" | "gesturechange" | "gestureend";

async function webKitGesture(page: Page, type: WebKitGesture, scale: number): Promise<void> {
  await page.locator("canvas.scene").evaluate(
    (canvas, fired) => {
      const event = new Event(fired.type, { cancelable: true });
      Object.defineProperty(event, "scale", { value: fired.scale });
      canvas.dispatchEvent(event);
    },
    { type, scale },
  );
}

interface LaidOut {
  readonly editor: EditorPage;
  readonly fingers: Fingers;
  readonly cabin: string;
}

async function cabinOnBaseplate(page: Page): Promise<LaidOut> {
  const file = test.info().outputPath(CABIN_FILE);
  await writeFile(file, USER_CABIN);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cabin = await editor.importModel(file);
  expect(cabin.status, cabin.text).toBe("placeable");
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(cabin.item, { x: 0, z: 0 });
  await editor.escape();
  return { editor, fingers: await Fingers.of(page), cabin: cabin.item };
}

async function emptyCanvas(page: Page): Promise<Omit<LaidOut, "cabin">> {
  const editor = await EditorPage.open(page);
  return { editor, fingers: await Fingers.of(page) };
}

async function screenPoint(editor: EditorPage, x: number, z: number): Promise<Point> {
  const point = await editor.screenOf({ x, z });
  return { x: point.sx, y: point.sy };
}

async function centreOf(page: Page, selector: string): Promise<Point> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} isn't laid out`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function cameraView(editor: EditorPage): Promise<CameraView> {
  const view: CameraView = JSON.parse(await editor.cameraView());
  return view;
}

async function pageScale(page: Page): Promise<number> {
  return page.evaluate(() => window.visualViewport?.scale ?? 1);
}

function apart(centre: Point, spread: number, turn = 0): ReadonlyArray<Point> {
  const dx = (Math.cos(turn) * spread) / 2;
  const dy = (Math.sin(turn) * spread) / 2;
  return [
    { x: centre.x - dx, y: centre.y - dy },
    { x: centre.x + dx, y: centre.y + dy },
  ];
}

test.describe("on a touchscreen", () => {
  test("one finger dragging a user's own model moves it, as a mouse drag does", async ({
    page,
  }) => {
    const { editor, fingers, cabin } = await cabinOnBaseplate(page);
    const cabinBox = async () =>
      (await editor.footprints()).find((entry) => entry.ref === cabin)?.box;
    const onCabin = await screenPoint(editor, -2 * STUD, 0);
    const movedTo = await screenPoint(editor, 8 * STUD, 4 * STUD);
    const before = await cabinBox();

    await fingers.tap(onCabin);
    await fingers.drag(onCabin, movedTo);

    const after = await cabinBox();
    expect(
      before && after && { east: after.minX - before.minX, south: after.minZ - before.minZ },
    ).toEqual({ east: 10 * STUD, south: 4 * STUD });
  });

  test("one finger dragging from empty ground box-selects", async ({ page }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);

    await fingers.drag(
      await screenPoint(editor, -24 * STUD, -24 * STUD),
      await screenPoint(editor, 24 * STUD, 20 * STUD),
    );

    expect(await editor.selectionCount()).toBe(2);
  });

  test("one finger dragging with the track tool draws track", async ({ page }) => {
    const { editor, fingers } = await emptyCanvas(page);
    const from = await screenPoint(editor, -24 * STUD, 28 * STUD);
    const to = await screenPoint(editor, 24 * STUD, 28 * STUD);

    await fingers.tap(await centreOf(page, '[data-action="draw-track"]'));
    await expect(editor.root).toHaveAttribute("data-mode", "track");
    await fingers.drag(from, to);

    await expect(page.locator("section.track-panel")).toHaveAttribute("data-track-pieces", "3");
  });

  test("two fingers spreading zoom the view in, not the page, and select nothing", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const centre = await centreOf(page, "canvas.scene");
    const before = await cameraView(editor);

    await fingers.slide(apart(centre, PINCH_SPREAD_PX), apart(centre, 3 * PINCH_SPREAD_PX));

    const after = await cameraView(editor);
    expect({
      zoomedIn: after.distance < before.distance / 2,
      pageScale: await pageScale(page),
      selected: await editor.selectionCount(),
    }).toEqual({ zoomedIn: true, pageScale: 1, selected: 0 });
  });

  test("two fingers sliding together pan the view at the same distance, and select nothing", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const centre = await centreOf(page, "canvas.scene");
    const moved = { x: centre.x + PAN_PX.x, y: centre.y + PAN_PX.y };
    const before = await cameraView(editor);

    await fingers.slide(apart(centre, PINCH_SPREAD_PX), apart(moved, PINCH_SPREAD_PX));

    const after = await cameraView(editor);
    expect({
      panned: Math.hypot(after.targetX - before.targetX, after.targetZ - before.targetZ) > STUD,
      pageScale: await pageScale(page),
      selected: await editor.selectionCount(),
    }).toEqual({ panned: true, pageScale: 1, selected: 0 });
    expect(after.distance).toBeCloseTo(before.distance, 6);
  });

  test("two fingers twisting clockwise turn the view with them, at the same tilt and distance", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const eastOfCentre = await screenPoint(editor, 16 * STUD, 0);
    const centre = await centreOf(page, "canvas.scene");
    const before = await cameraView(editor);

    await fingers.slide(
      apart(centre, PINCH_SPREAD_PX),
      apart(centre, PINCH_SPREAD_PX, TWIST_RADIANS),
    );

    const after = await cameraView(editor);
    const underEast = await editor.hoverAt({ sx: eastOfCentre.x, sy: eastOfCentre.y });
    expect({
      turned: after.yaw !== before.yaw,
      groundUnderEastPointCameFromNorth: (underEast?.z ?? 0) < 0,
      pageScale: await pageScale(page),
      selected: await editor.selectionCount(),
    }).toEqual({
      turned: true,
      groundUnderEastPointCameFromNorth: true,
      pageScale: 1,
      selected: 0,
    });
    expect(after.pitch).toBeCloseTo(before.pitch, 9);
    expect(after.distance).toBeCloseTo(before.distance, 6);
  });

  test("two fingers sliding up together tilt the view towards the horizon, at the same heading and distance", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const centre = await centreOf(page, "canvas.scene");
    const raised = { x: centre.x, y: centre.y - TILT_PX };
    const before = await cameraView(editor);

    await fingers.slide(apart(centre, PINCH_SPREAD_PX), apart(raised, PINCH_SPREAD_PX));

    const after = await cameraView(editor);
    expect({
      flatter: after.pitch < before.pitch,
      pageScale: await pageScale(page),
      selected: await editor.selectionCount(),
    }).toEqual({ flatter: true, pageScale: 1, selected: 0 });
    expect(after.yaw).toBeCloseTo(before.yaw, 9);
    expect(after.distance).toBeCloseTo(before.distance, 6);
  });

  test("two fingers sliding up together tilt the view even when each finger's move reaches the page a frame after the other's", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const centre = await centreOf(page, "canvas.scene");
    const from = apart(centre, PINCH_SPREAD_PX);
    const to = apart({ x: centre.x, y: centre.y - TILT_PX }, PINCH_SPREAD_PX);
    const before = await cameraView(editor);

    await fingers.press(from);
    let at: ReadonlyArray<Point> = from;
    for (let step = 1; step <= STEPS; step++) {
      const next = between(from, to, step / STEPS);
      for (let finger = 0; finger < next.length; finger++) {
        at = at.map((point, i) => (i === finger ? (next[i] ?? point) : point));
        await fingers.moveTo(at);
        await nextFrames(page);
      }
    }
    await fingers.lift();

    const after = await cameraView(editor);
    expect({
      flatter: after.pitch < before.pitch,
      selected: await editor.selectionCount(),
    }).toEqual({ flatter: true, selected: 0 });
    expect(after.yaw).toBeCloseTo(before.yaw, 9);
    expect(after.distance).toBeCloseTo(before.distance, 6);
  });

  test("a pinch with one finger still keeps the ground that was under the fingers' midpoint under it as the midpoint moves", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const centre = await centreOf(page, "canvas.scene");
    const still = { x: centre.x + ANCHORED_PINCH_PX.still, y: centre.y };
    const from = { x: centre.x + ANCHORED_PINCH_PX.from, y: centre.y };
    const to = { x: centre.x + ANCHORED_PINCH_PX.to, y: centre.y };
    const midpointBefore = { sx: (still.x + from.x) / 2, sy: centre.y };
    const midpointAfter = { sx: (still.x + to.x) / 2, sy: centre.y };
    const groundBefore = await editor.hoverAt(midpointBefore);
    const before = await cameraView(editor);

    await fingers.slide([still, from], [still, to]);

    const after = await cameraView(editor);
    const groundAfter = await editor.hoverAt(midpointAfter);
    expect({
      zoomedIn: after.distance < before.distance,
      groundStaysUnderMidpoint:
        groundBefore !== null &&
        groundAfter !== null &&
        Math.abs(groundAfter.x - groundBefore.x) <= STUD &&
        Math.abs(groundAfter.z - groundBefore.z) <= STUD,
    }).toEqual({ zoomedIn: true, groundStaysUnderMidpoint: true });
  });

  test("a diagonal pinch out that drifts up as it goes zooms the view in, at the same tilt and heading", async ({
    page,
  }) => {
    const { editor, fingers } = await cabinOnBaseplate(page);
    const centre = await centreOf(page, "canvas.scene");
    const { half, out, drift } = DIAGONAL_PINCH_PX;
    const lower = { x: centre.x - half, y: centre.y + half };
    const upper = { x: centre.x + half, y: centre.y - half };
    const before = await cameraView(editor);

    await fingers.slide(
      [lower, upper],
      [
        { x: lower.x, y: lower.y - drift },
        { x: upper.x + out, y: upper.y - out - drift },
      ],
    );

    const after = await cameraView(editor);
    expect({
      zoomedIn: after.distance < before.distance,
      selected: await editor.selectionCount(),
    }).toEqual({
      zoomedIn: true,
      selected: 0,
    });
    expect(after.pitch).toBeCloseTo(before.pitch, 9);
    expect(after.yaw).toBeCloseTo(before.yaw, 9);
  });

  test("two fingers that spread past the threshold on their last move before lifting still zoom the view by that spread", async ({
    page,
  }) => {
    const { editor, fingers } = await emptyCanvas(page);
    const centre = await centreOf(page, "canvas.scene");
    const before = await cameraView(editor);

    await fingers.press(apart(centre, PINCH_SPREAD_PX));
    await fingers.moveAndLift(apart(centre, PINCH_SPREAD_PX + LAST_MOVE_SPREAD_PX));

    const after = await cameraView(editor);
    expect(before.distance / after.distance).toBeCloseTo(
      (PINCH_SPREAD_PX + LAST_MOVE_SPREAD_PX) / PINCH_SPREAD_PX,
      6,
    );
  });

  test("an iOS pinch zooms the view once: the gesture events WebKit fires alongside a two-finger touch pinch add no zoom of their own", async ({
    page,
  }) => {
    const { editor, fingers } = await emptyCanvas(page);
    const centre = await centreOf(page, "canvas.scene");
    const from = apart(centre, PINCH_SPREAD_PX);
    const to = apart(centre, 2 * PINCH_SPREAD_PX);
    const before = await cameraView(editor);

    await fingers.press(from);
    await webKitGesture(page, "gesturestart", 1);
    for (let step = 1; step <= STEPS; step++) {
      await fingers.moveTo(between(from, to, step / STEPS));
      await webKitGesture(page, "gesturechange", 1 + step / STEPS);
    }
    await webKitGesture(page, "gestureend", 2);
    await fingers.lift();

    const after = await cameraView(editor);
    expect(before.distance / after.distance).toBeCloseTo(2, 6);
    expect(await pageScale(page)).toBe(1);
  });

  test("a Safari trackpad pinch still zooms the view when no finger is down", async ({ page }) => {
    const { editor } = await emptyCanvas(page);
    const before = await cameraView(editor);

    await webKitGesture(page, "gesturestart", 1);
    await webKitGesture(page, "gesturechange", 1.5);
    await webKitGesture(page, "gesturechange", 2);
    await webKitGesture(page, "gestureend", 2);
    await nextFrames(page);

    const after = await cameraView(editor);
    expect(before.distance / after.distance).toBeCloseTo(2, 6);
  });

  test("one finger dragging sideways across the view, the library, the side column or the top bar never takes the tab back out of the editor", async ({
    page,
  }) => {
    await page.goto("about:blank");
    const { fingers } = await emptyCanvas(page);
    const opened = page.url();
    const view = await centreOf(page, "canvas.scene");
    const across = async (selector: string): Promise<readonly [Point, Point]> => {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) throw new Error(`${selector} isn't laid out`);
      const y = box.y + Math.min(box.height / 2, 300);
      return [
        { x: box.x + 4, y },
        { x: box.x + box.width - 4, y },
      ];
    };
    const left: Array<readonly [string, string]> = [];
    const drags: ReadonlyArray<readonly [string, readonly [Point, Point]]> = [
      [
        "view",
        [
          { x: view.x - 200, y: view.y },
          { x: view.x + 400, y: view.y },
        ],
      ],
      ["library", await across(".palette-list")],
      ["side column", await across(".side-panel")],
      ["top bar", await across(".chrome")],
    ];

    for (const [where, [from, to]] of drags) {
      await fingers.drag(from, to);
      await page.waitForTimeout(1000);
      left.push([where, page.url()]);
    }

    expect({
      left,
      status: await page
        .locator(".editor")
        .getAttribute("data-status", { timeout: 2000 })
        .catch(() => "gone"),
      pageScale: await pageScale(page),
    }).toEqual({
      left: drags.map(([where]) => [where, opened]),
      status: "ready",
      pageScale: 1,
    });
  });
});
