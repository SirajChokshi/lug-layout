import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import { boxInContext, type WheelInput } from "./editor-camera.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const SETTLED_MS = 5_000;
const FRAME_MS = 16;
const MOUSE_NOTCH_PX = 100;
const ONE_ZOOM_STEP = Math.exp(-0.35);

function services() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const backend = container.get(SCENE_BACKEND);
  backend.resize(WIDTH_PX, HEIGHT_PX);
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.frame(0);
  camera.frame(SETTLED_MS);
  return { camera, backend };
}

function wheel(patch: Partial<WheelInput>): WheelInput {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ndcX: 0,
    ndcY: 0,
    ...patch,
  };
}

function settle(camera: { frame(nowMs: number): void }): void {
  for (let ms = SETTLED_MS; ms <= SETTLED_MS * 2; ms += FRAME_MS) camera.frame(ms);
}

describe("the editor camera's wheel", () => {
  it("never switches what scrolling does by itself: a diagonal two-finger scroll keeps zooming and the Scroll setting stays as chosen", () => {
    const { camera } = services();
    const before = camera.savedView();
    for (let event = 0; event < 10; event++) {
      camera.wheel(wheel({ deltaX: 1, deltaY: 12, ndcX: 0.1, ndcY: -0.1 }), null);
    }
    settle(camera);
    const after = camera.savedView();
    expect({
      scroll: camera.snapshot().scroll,
      zoomedOut: after.distance > before.distance,
    }).toEqual({ scroll: "zoom", zoomedOut: true });
  });

  it("orbits on Alt and scroll whatever Scroll is set to, and pans on Shift and scroll while scrolling zooms", () => {
    const { camera } = services();
    const start = camera.savedView();
    camera.wheel(wheel({ deltaY: 12, altKey: true }), null);
    const altZooming = camera.savedView();
    camera.setScroll("pan");
    camera.wheel(wheel({ deltaX: 12, altKey: true }), null);
    const altPanning = camera.savedView();
    camera.setScroll("zoom");
    camera.wheel(wheel({ deltaX: 40, shiftKey: true }), null);
    settle(camera);
    const shiftZooming = camera.savedView();

    expect({
      altZoomingTilts: altZooming.pitch !== start.pitch,
      altZoomingKeepsDistance: altZooming.distance === start.distance,
      altPanningTurns: altPanning.yaw !== altZooming.yaw,
      shiftPans:
        shiftZooming.targetX !== altPanning.targetX || shiftZooming.targetZ !== altPanning.targetZ,
      shiftKeepsDistance: shiftZooming.distance === altPanning.distance,
    }).toEqual({
      altZoomingTilts: true,
      altZoomingKeepsDistance: true,
      altPanningTurns: true,
      shiftPans: true,
      shiftKeepsDistance: true,
    });
  });

  it("zooms toward the surface it's given, which stays where it was on screen, and toward the target when the ground under the pointer lies past the horizon's reach", () => {
    const { camera, backend } = services();
    const facade = new Float64Array([180, 260, -140]);
    const onScreen = (): ReadonlyArray<number> => {
      camera.frame(SETTLED_MS);
      const ndc = new Float64Array(2);
      backend.projectToNdc(facade[0] ?? 0, facade[1] ?? 0, facade[2] ?? 0, ndc, 0);
      return [...ndc];
    };
    const before = onScreen();
    camera.wheel(
      wheel({ deltaY: -MOUSE_NOTCH_PX, ctrlKey: true, ndcX: before[0] ?? 0, ndcY: before[1] ?? 0 }),
      facade,
    );
    const after = onScreen();

    const low = services().camera;
    low.orbit(0, -10_000);
    const lowStart = low.savedView();
    low.wheel(wheel({ deltaY: -300, ctrlKey: true, ndcY: 0.95 }), null);
    const lowAfter = low.savedView();

    expect(after[0]).toBeCloseTo(before[0] ?? Number.NaN, 6);
    expect(after[1]).toBeCloseTo(before[1] ?? Number.NaN, 6);
    expect({
      lowTargetX: lowAfter.targetX,
      lowTargetZ: lowAfter.targetZ,
      zoomedIn: lowAfter.distance < lowStart.distance,
    }).toEqual({ lowTargetX: lowStart.targetX, lowTargetZ: lowStart.targetZ, zoomedIn: true });
  });

  it("zooms one step at most for a Ctrl+wheel mouse notch, as for a pinch", () => {
    const { camera } = services();
    const before = camera.savedView().distance;
    camera.wheel(wheel({ deltaY: -MOUSE_NOTCH_PX, ctrlKey: true }), null);
    expect(camera.savedView().distance / before).toBeCloseTo(ONE_ZOOM_STEP, 9);
  });
});

it("puts a box in context: three times its plan span, centred on it, at its own heights", () => {
  expect(boxInContext({ minX: 100, minY: -8, minZ: 200, maxX: 740, maxY: 24, maxZ: 520 })).toEqual({
    minX: -540,
    minY: -8,
    minZ: -120,
    maxX: 1380,
    maxY: 24,
    maxZ: 840,
  });
});
