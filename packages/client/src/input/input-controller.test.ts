import { CHUNK_LDU, PLATE_LDU } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import type { WheelInput } from "../camera/editor-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA, INPUT_CONTROLLER, PLAN_SERVICE, TABLE_GROUND } from "../tokens.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const SETTLED_MS = 5_000;
const FRAME_MS = 16;
const MOUSE_NOTCH_PX = 100;
const TABLE_TOP_Y = -PLATE_LDU;
const EMPTY_WORLD_TABLE_HALF_LDU = CHUNK_LDU;
const SKIRT_DROP_LDU = 4 * PLATE_LDU;
const PAST_TABLE_Z = -2 * CHUNK_LDU;
const FAR_SAVED_DISTANCE_LDU = 200_000;
const DRAWN_TABLE_LDU = {
  minX: -8 * CHUNK_LDU,
  minZ: -4 * CHUNK_LDU,
  maxX: 8 * CHUNK_LDU,
  maxZ: 4 * CHUNK_LDU,
};

function services() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const backend = container.get(SCENE_BACKEND);
  backend.resize(WIDTH_PX, HEIGHT_PX);
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  container.get(TABLE_GROUND).lay({ depthBelowTopLdu: -TABLE_TOP_Y });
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
      eventTimeMs: nowMs,
      ndcX,
      ndcY,
    };
    input.wheel(event);
    settle();
  };
  return { camera, ndcOf, scroll, settle, plans: container.get(PLAN_SERVICE) };
}

function onScreen([ndcX, ndcY]: readonly [number, number]): boolean {
  return Math.abs(ndcX) < 1 && Math.abs(ndcY) < 1;
}

describe("the wheel over the display table", () => {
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

  it("stops zooming out at four times the distance Fit all frames the layout from, a view saved farther out only zooms in, and drawing a table that grows the layout moves the cap out with it", () => {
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

    expect(farthest / fitted).toBeCloseTo(4, 6);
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
});
