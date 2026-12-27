import { CAMERA_FOV_DEGREES, RAY_FLOATS, SCENE_BACKEND, type ISceneBackend } from "@brr/render";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { ViewCamera, type ViewMode } from "../camera/view-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import { PointerView } from "./pointer-view.ts";

const SETTLED_MS = 5_000;
const CURSORS = [
  [0, 0],
  [-0.9, -0.6],
  [0.7, -0.4],
  [0.3, 0.2],
] as const;

function onGround(rays: Pick<ISceneBackend, "rayThrough">, ndcX: number, ndcY: number) {
  const ray = new Float64Array(RAY_FLOATS);
  rays.rayThrough(ndcX, ndcY, ray);
  const [x = 0, y = 0, z = 0, alongX = 0, alongY = 0, alongZ = 0] = ray;
  return { x: x - (y / alongY) * alongX, z: z - (y / alongY) * alongZ };
}

it.each<ViewMode>(["orbit", "plan"])(
  "sees through the %s view it was made in after the camera has moved on",
  (mode) => {
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
    const backend = container.get(SCENE_BACKEND);
    backend.resize(1280, 720);
    const camera = new ViewCamera(CAMERA_FOV_DEGREES);
    camera.resize(1280, 720);
    camera.step(0);
    camera.setMode(mode);
    camera.step(1);
    camera.step(SETTLED_MS);
    camera.apply(backend);
    const before = CURSORS.map(([x, y]) => onGround(backend, x, y));
    const view = new PointerView();
    view.capture(backend);
    camera.grabPan(0, 0, 0.3, 0.2);
    camera.zoomAt(0.2, -0.3, -0.5);
    camera.apply(backend);
    const live = new PointerView();
    live.capture(backend);

    expect(view.sameAs(live)).toBe(false);
    for (const [i, [ndcX, ndcY]] of CURSORS.entries()) {
      const { x, z } = onGround(view, ndcX, ndcY);
      expect(x).toBeCloseTo(before[i]?.x ?? Number.NaN, 4);
      expect(z).toBeCloseTo(before[i]?.z ?? Number.NaN, 4);
      const projected = new Float64Array(3);
      view.projectToNdc(x, 0, z, projected, 0);
      expect(projected[0]).toBeCloseTo(ndcX, 6);
      expect(projected[1]).toBeCloseTo(ndcY, 6);
    }
  },
);
