import {
  EDITOR,
  EDITOR_CAMERA,
  mainThreadModules,
  PANEL_LAYOUT,
  PLAN_SERVICE,
  type IEditorCamera,
} from "@brr/client";
import { cleanup, render } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Minimap } from "./minimap.tsx";

const MAP_WIDTH_PX = 300;
const MAP_HEIGHT_PX = 176;
const HELD_POINTER = { button: 0, pointerId: 1, clientX: 190, clientY: 88 };

let nextFrame: FrameRequestCallback | null = null;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    nextFrame = null;
  });
  const context = new Proxy({}, { get: () => () => undefined, set: () => true });
  const canvases: { getContext(kind: string): unknown } = HTMLCanvasElement.prototype;
  vi.spyOn(canvases, "getContext").mockReturnValue(context);
  vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(MAP_WIDTH_PX);
  vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(MAP_HEIGHT_PX);
  vi.spyOn(HTMLCanvasElement.prototype, "setPointerCapture").mockReturnValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "releasePointerCapture").mockReturnValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function drawFrame(): void {
  nextFrame?.(0);
}

function openMinimap(): { readonly camera: IEditorCamera; readonly canvas: HTMLCanvasElement } {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const camera = container.get(EDITOR_CAMERA);
  const panels = container.get(PANEL_LAYOUT);
  panels.setOpen("minimap", true);
  camera.resize(1200, 800);
  const { container: page } = render(
    createElement(Minimap, {
      editor,
      camera,
      plans: container.get(PLAN_SERVICE),
      panels,
      mode: "build",
      snapshot: editor.snapshot(),
    }),
  );
  const canvas = page.querySelector("canvas");
  if (!canvas) throw new Error("the minimap is not open");
  drawFrame();
  return { camera, canvas };
}

it("keeps the view under a pointer held still off the middle of an empty world's minimap", () => {
  const { camera, canvas } = openMinimap();
  canvas.dispatchEvent(new PointerEvent("pointerdown", HELD_POINTER));
  canvas.dispatchEvent(new PointerEvent("pointermove", HELD_POINTER));
  const underPointer = camera.target();
  for (let move = 0; move < 5; move++) {
    drawFrame();
    canvas.dispatchEvent(new PointerEvent("pointermove", HELD_POINTER));
  }

  expect(underPointer).not.toEqual({ x: 0, z: 0 });
  expect(camera.target()).toEqual(underPointer);
});

it("draws at the screen's new pixel density after a browser zoom or a move to another monitor", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  const { canvas } = openMinimap();
  const before = [canvas.width, canvas.height];
  vi.stubGlobal("devicePixelRatio", 2);
  drawFrame();

  expect({ before, after: [canvas.width, canvas.height] }).toEqual({
    before: [MAP_WIDTH_PX, MAP_HEIGHT_PX],
    after: [2 * MAP_WIDTH_PX, 2 * MAP_HEIGHT_PX],
  });
});
