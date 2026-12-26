import { CHUNK_LDU, PLATE_LDU } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import type { WheelInput } from "../camera/editor-camera.ts";
import { safeInsets, type ScreenRect } from "../camera/safe-insets.ts";
import { mainThreadModules } from "../client.module.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { EDITOR, EDITOR_CAMERA, INPUT_CONTROLLER, PLAN_SERVICE, TABLE_GROUND } from "../tokens.ts";
import type { PointerInput } from "./input-controller.ts";

const useTestEngine = await preloadedLayoutEngine();

const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const SETTLED_MS = 5_000;
const FRAME_MS = 16;
const MOUSE_NOTCH_PX = 100;
const TABLE_TOP_Y = -PLATE_LDU;
const EMPTY_WORLD_TABLE_HALF_LDU = CHUNK_LDU;
const ZOOM_OUT_FLOOR_HALF_LDU = 2 * CHUNK_LDU;
const ONE_LONG_ZOOM_OUT_PX = 1_400;
const WIDE_LAYOUT = { widthPx: 1_600, heightPx: 900 };
const WIDE_LAYOUT_PANELS: ReadonlyArray<ScreenRect> = [
  { left: 0, top: 0, right: 1_600, bottom: 60 },
  { left: 0, top: 60, right: 272, bottom: 878 },
  { left: 1_280, top: 60, right: 1_600, bottom: 878 },
  { left: 272, top: 812, right: 1_280, bottom: 878 },
  { left: 0, top: 878, right: 1_600, bottom: 900 },
];
const FRAMES_PER_KEY_REPEAT = 2;
const HELD_KEY_REPEATS = 200;
const SKIRT_DROP_LDU = 4 * PLATE_LDU;
const PAST_TABLE_Z = -EMPTY_WORLD_TABLE_HALF_LDU - EMPTY_WORLD_TABLE_HALF_LDU / 4;
const FAR_SAVED_DISTANCE_LDU = 200_000;
const DRAWN_TABLE_LDU = {
  minX: -8 * CHUNK_LDU,
  minZ: -4 * CHUNK_LDU,
  maxX: 8 * CHUNK_LDU,
  maxZ: 4 * CHUNK_LDU,
};
const CLUB_TABLE_LDU = {
  minX: -5 * CHUNK_LDU,
  minZ: (-5 * CHUNK_LDU) / 2,
  maxX: 5 * CHUNK_LDU,
  maxZ: (5 * CHUNK_LDU) / 2,
};

function services(
  viewport = { widthPx: WIDTH_PX, heightPx: HEIGHT_PX },
  tableTopY: number = TABLE_TOP_Y,
) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  const backend = container.get(SCENE_BACKEND);
  backend.resize(viewport.widthPx, viewport.heightPx);
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(viewport.widthPx, viewport.heightPx);
  container.get(TABLE_GROUND).lay({ depthBelowTopLdu: -tableTopY });
  const input = container.get(INPUT_CONTROLLER);
  let nowMs = 0;
  const settle = () => {
    const until = nowMs + SETTLED_MS;
    for (; nowMs <= until; nowMs += FRAME_MS) camera.frame(nowMs);
  };
  settle();
  const ndcOf = (x: number, y: number, z: number): [number, number] => {
    camera.frame(nowMs);
    const ndc = new Float64Array(2);
    backend.projectToNdc(x, y, z, ndc, 0);
    return [ndc[0] ?? Number.NaN, ndc[1] ?? Number.NaN];
  };
  const scroll = ([ndcX, ndcY]: readonly [number, number], deltaY: number) => {
    const event: WheelInput = {
      deltaX: 0,
      deltaY,
      deltaMode: 0,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      eventTimeMs: nowMs,
      ndcX,
      ndcY,
    };
    input.wheel(event);
    settle();
  };
  const holdKey = (id: "cursor-right", repeats: number, repeated: () => void) => {
    for (let repeat = 0; repeat < repeats; repeat++) {
      input.run(id, nowMs);
      for (let frame = 0; frame < FRAMES_PER_KEY_REPEAT; frame++) camera.frame((nowMs += FRAME_MS));
      repeated();
    }
  };
  return {
    camera,
    input,
    editor: container.get(EDITOR),
    ndcOf,
    scroll,
    holdKey,
    settle,
    plans: container.get(PLAN_SERVICE),
    ground: container.get(TABLE_GROUND),
  };
}

function onScreen([ndcX, ndcY]: readonly [number, number]): boolean {
  return Math.abs(ndcX) < 1 && Math.abs(ndcY) < 1;
}

interface Press {
  readonly pointerId: number;
  readonly touch?: boolean;
  readonly button?: number;
  readonly shiftKey?: boolean;
}

function pointerAt([ndcX, ndcY]: readonly [number, number], press: Press): PointerInput {
  return {
    touch: false,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: { left: 0, top: 0, right: WIDTH_PX, bottom: HEIGHT_PX },
    ...press,
    clientX: ((ndcX + 1) * WIDTH_PX) / 2,
    clientY: ((1 - ndcY) * HEIGHT_PX) / 2,
    ndcX,
    ndcY,
  };
}

describe("panning over a table top standing high above the ground", () => {
  const RAISED_TOP_Y = 480;
  const GRABBED = [40, RAISED_TOP_Y, 60] as const;
  const DRAG_NDC = [0.24, -0.18] as const;
  const DRAG_STEPS = 6;

  it.each<[string, Press]>([
    ["Shift-drag", { pointerId: 1, shiftKey: true }],
    ["middle-drag", { pointerId: 1, button: 1 }],
    ["Shift and right-drag", { pointerId: 1, button: 2, shiftKey: true }],
  ])("%s keeps the grabbed point under the cursor", (_, press) => {
    const { input, ndcOf } = services(undefined, RAISED_TOP_Y);
    const start = ndcOf(...GRABBED);
    input.pointerDown(pointerAt(start, press));
    for (let step = 1; step <= DRAG_STEPS; step++) {
      const share = step / DRAG_STEPS;
      const at = [start[0] + DRAG_NDC[0] * share, start[1] + DRAG_NDC[1] * share] as const;
      input.pointerMove(pointerAt(at, press));
    }
    const landed = ndcOf(...GRABBED);

    expect(landed[0]).toBeCloseTo(start[0] + DRAG_NDC[0], 5);
    expect(landed[1]).toBeCloseTo(start[1] + DRAG_NDC[1], 5);
  });

  it("two fingers keep the point between them there", () => {
    const { input, ndcOf } = services(undefined, RAISED_TOP_Y);
    const start = ndcOf(...GRABBED);
    const fingers = [-0.1, 0.1].map((side, index) => ({
      side,
      press: { pointerId: index + 1, touch: true },
    }));
    const place = (share: number, send: (pointer: PointerInput) => void): void => {
      for (const { side, press } of fingers) {
        const at = [start[0] + side + DRAG_NDC[0] * share, start[1] + DRAG_NDC[1] * share] as const;
        send(pointerAt(at, press));
      }
    };
    place(0, (pointer) => input.pointerDown(pointer));
    for (let step = 1; step <= DRAG_STEPS; step++) {
      place(step / DRAG_STEPS, (pointer) => input.pointerMove(pointer));
    }
    const landed = ndcOf(...GRABBED);

    expect(landed[0]).toBeCloseTo(start[0] + DRAG_NDC[0], 2);
    expect(landed[1]).toBeCloseTo(start[1] + DRAG_NDC[1], 2);
  });
});

it("keeps the keyboard cursor on screen all the while its arrow key is held", () => {
  const { editor, ndcOf, holdKey } = services();
  let shown = 0;
  holdKey("cursor-right", HELD_KEY_REPEATS, () => {
    const cursor = editor.snapshot().keyboardCursor;
    if (cursor !== null && onScreen(ndcOf(cursor.x, TABLE_TOP_Y, cursor.z))) shown++;
  });

  expect(shown).toBe(HELD_KEY_REPEATS);
});

describe("the wheel over the display table", () => {
  it.each([
    { widthPx: WIDTH_PX, heightPx: HEIGHT_PX },
    { widthPx: 1_024, heightPx: 768 },
    { widthPx: 393, heightPx: 852 },
  ])(
    "opens an empty world with the whole empty table on screen at $widthPx × $heightPx",
    (viewport) => {
      const { camera, ndcOf, ground } = services(viewport);
      camera.restoreView(null);
      const reach = EMPTY_WORLD_TABLE_HALF_LDU * 3;
      ground.holdEmpty([{ minX: 0, minZ: 0, maxX: 2 * reach, maxZ: reach }]);
      const stage = ground.emptyWorldStage();
      const corners = [stage.minX, stage.maxX].flatMap((x) =>
        [stage.minZ, stage.maxZ].map((z) => onScreen(ndcOf(x, TABLE_TOP_Y, z))),
      );
      const kept = camera.storedView();
      const reopened = services(
        viewport.heightPx > viewport.widthPx ? WIDE_LAYOUT : { widthPx: 393, heightPx: 852 },
      );
      reopened.ground.holdEmpty([{ minX: 0, minZ: 0, maxX: 2 * reach, maxZ: reach }]);
      reopened.camera.restoreView(kept);
      const reopenedCorners = [stage.minX, stage.maxX].flatMap((x) =>
        [stage.minZ, stage.maxZ].map((z) => onScreen(reopened.ndcOf(x, TABLE_TOP_Y, z))),
      );
      expect(stage.maxX).toBeGreaterThan(reach);
      expect({ corners, reopenedCorners }).toEqual({
        corners: [true, true, true, true],
        reopenedCorners: [true, true, true, true],
      });
    },
  );

  it("zooms toward the table top under the pointer, which stays where it was on screen, and straight in about the view target over the skirt or the floor past the table", () => {
    const top = services();
    const onTop = [
      EMPTY_WORLD_TABLE_HALF_LDU / 2,
      TABLE_TOP_Y,
      EMPTY_WORLD_TABLE_HALF_LDU / 2,
    ] as const;
    const topBefore = top.ndcOf(...onTop);
    top.scroll(topBefore, -MOUSE_NOTCH_PX);
    const topAfter = top.ndcOf(...onTop);

    const zoomedOver = (point: readonly [number, number, number]) => {
      const { camera, ndcOf, scroll } = services();
      const pointer = ndcOf(...point);
      const before = camera.savedView();
      scroll(pointer, -MOUSE_NOTCH_PX);
      const after = camera.savedView();
      return {
        onScreen: onScreen(pointer),
        targetKept: after.targetX === before.targetX && after.targetZ === before.targetZ,
        zoomedIn: after.distance < before.distance,
      };
    };
    const skirt = zoomedOver([0, TABLE_TOP_Y - SKIRT_DROP_LDU, EMPTY_WORLD_TABLE_HALF_LDU]);
    const floor = zoomedOver([0, TABLE_TOP_Y, PAST_TABLE_Z]);

    expect(onScreen(topBefore)).toBe(true);
    expect(topAfter[0]).toBeCloseTo(topBefore[0], 6);
    expect(topAfter[1]).toBeCloseTo(topBefore[1], 6);
    const straightIn = { onScreen: true, targetKept: true, zoomedIn: true };
    expect({ skirt, floor }).toEqual({ skirt: straightIn, floor: straightIn });
  });

  it("stops zooming out in an empty world at four times the distance that frames two chunks each way, so a long scroll never leaves flat beige, and with a layout bigger than that at four times the distance Fit all frames it from; a view saved farther out only zooms in, and drawing a table that grows the layout moves the cap out with it", () => {
    const { camera, scroll, settle, plans } = services();
    camera.fitAll();
    settle();
    const centre = [0, 0] as const;
    const fitted = camera.savedView().distance;
    for (let notch = 0; notch < 100; notch++) scroll(centre, MOUSE_NOTCH_PX);
    const farthest = camera.savedView().distance;
    scroll(centre, MOUSE_NOTCH_PX);
    const pastIt = camera.savedView().distance;

    camera.restoreView({ ...camera.savedView(), distance: FAR_SAVED_DISTANCE_LDU });
    scroll(centre, MOUSE_NOTCH_PX);
    const savedOut = camera.savedView().distance;
    scroll(centre, -MOUSE_NOTCH_PX);
    const savedIn = camera.savedView().distance;

    plans.drawTable(DRAWN_TABLE_LDU);
    camera.fitAll();
    settle();
    const fittedWithTable = camera.savedView().distance;
    for (let notch = 0; notch < 100; notch++) scroll(centre, MOUSE_NOTCH_PX);
    const farthestWithTable = camera.savedView().distance;

    expect(farthest / fitted).toBeCloseTo(
      (4 * ZOOM_OUT_FLOOR_HALF_LDU) / EMPTY_WORLD_TABLE_HALF_LDU,
      6,
    );
    expect(farthestWithTable / fittedWithTable).toBeCloseTo(4, 6);
    expect(farthestWithTable).toBeGreaterThan(farthest);
    expect({
      pastIt,
      savedOut,
      savedInCloser: savedIn < FAR_SAVED_DISTANCE_LDU,
      savedInStillPastCap: savedIn > farthest,
    }).toEqual({
      pastIt: farthest,
      savedOut: FAR_SAVED_DISTANCE_LDU,
      savedInCloser: true,
      savedInStillPastCap: true,
    });
  });

  it("brings all four corners of a club table five chunks out each way clear of the editor's panels with one 1,400 px zoom-out in an empty world, so the table can be dragged out in one go", () => {
    const { camera, ndcOf, scroll, settle } = services(WIDE_LAYOUT);
    const safe = safeInsets(WIDE_LAYOUT.widthPx, WIDE_LAYOUT.heightPx, WIDE_LAYOUT_PANELS);
    camera.setSafeArea(safe.left, safe.top, safe.right, safe.bottom);
    settle();
    scroll([0, 0], ONE_LONG_ZOOM_OUT_PX);
    const clearOfPanels = (x: number, z: number): boolean => {
      const [ndcX, ndcY] = ndcOf(x, TABLE_TOP_Y, z);
      const px = ((ndcX + 1) / 2) * WIDE_LAYOUT.widthPx;
      const py = ((1 - ndcY) / 2) * WIDE_LAYOUT.heightPx;
      return (
        px > safe.left &&
        px < WIDE_LAYOUT.widthPx - safe.right &&
        py > safe.top &&
        py < WIDE_LAYOUT.heightPx - safe.bottom
      );
    };

    expect([
      clearOfPanels(CLUB_TABLE_LDU.minX, CLUB_TABLE_LDU.minZ),
      clearOfPanels(CLUB_TABLE_LDU.maxX, CLUB_TABLE_LDU.minZ),
      clearOfPanels(CLUB_TABLE_LDU.maxX, CLUB_TABLE_LDU.maxZ),
      clearOfPanels(CLUB_TABLE_LDU.minX, CLUB_TABLE_LDU.maxZ),
    ]).toEqual([true, true, true, true]);
  });
});
