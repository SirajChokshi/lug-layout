import { CHUNK_LDU, PLATE_LDU } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { EditorCamera, type WheelInput } from "../camera/editor-camera.ts";
import type { CameraTarget } from "../camera/view-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import {
  EDITOR,
  EDITOR_CAMERA,
  HOTBAR,
  INPUT_CONTROLLER,
  PLAN_SERVICE,
  SHOWCASE,
  TABLE_GROUND,
  TRAIN_PLAY,
} from "../tokens.ts";
import { InputController } from "./input-controller.ts";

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
const WARM_UP_ROUNDS = 20_000;
const WINDOW_ROUNDS = 5_000;
const WINDOWS = 5;
const INPUTS_PER_ROUND = 4;
const PINCH_IN = 1.01;
const PINCH_OUT = 1 / PINCH_IN;
const ROOMS = 12;
const ROOM_MM = 2400;
const ROOM_SPACING_CHUNKS = 6;
const FIRST_FINGER = 7;
const SECOND_FINGER = 9;

class NoView implements CameraTarget {
  setView(): void {}
}

interface Finger {
  pointerId: number;
  touch: boolean;
  button: number;
  clientX: number;
  clientY: number;
  ndcX: number;
  ndcY: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  timeStampMs: number;
  readonly view: { left: number; top: number; right: number; bottom: number };
}

function wheelOf(deltaY: number): WheelInput {
  return {
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey: false,
    altKey: false,
    eventTimeMs: 0,
    ndcX: 0,
    ndcY: 0,
  };
}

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

interface ZoomRig {
  readonly input: InputController;
  readonly rounds: (count: number) => void;
  readonly windows: number[];
}

function zoomRig(rooms: number): ZoomRig {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const plans = container.get(PLAN_SERVICE);
  for (let room = 0; room < rooms; room++) {
    plans.createPlan({
      name: `Room ${room + 1}`,
      roomWidthMm: ROOM_MM,
      roomDepthMm: ROOM_MM,
      originChunkX: room * ROOM_SPACING_CHUNKS,
      originChunkZ: 0,
    });
  }
  const camera = new EditorCamera(new NoView(), plans);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  const input = new InputController(
    container.get(EDITOR),
    camera,
    container.get(TRAIN_PLAY),
    container.get(HOTBAR),
    container.get(SHOWCASE),
  );
  const finger: Finger = {
    pointerId: FIRST_FINGER,
    touch: true,
    button: 0,
    clientX: 0,
    clientY: HEIGHT_PX / 2,
    ndcX: 0,
    ndcY: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: { left: 0, top: 0, right: WIDTH_PX, bottom: HEIGHT_PX },
  };
  const place = (pointerId: number, clientX: number) => {
    finger.pointerId = pointerId;
    finger.clientX = clientX;
    finger.ndcX = (clientX / WIDTH_PX) * 2 - 1;
    return finger;
  };
  const wheelOut = wheelOf(MOUSE_NOTCH_PX);
  const wheelIn = wheelOf(-MOUSE_NOTCH_PX);
  input.pointerDown(place(FIRST_FINGER, 540));
  input.pointerDown(place(SECOND_FINGER, 740));
  const rounds = (count: number): void => {
    for (let round = 0; round < count; round++) {
      const out = round % 2 === 0;
      camera.wheel(out ? wheelOut : wheelIn, null);
      camera.pinch(out ? PINCH_OUT : PINCH_IN, 0, 0, null);
      input.pointerMove(place(FIRST_FINGER, out ? 530 : 540));
      input.pointerMove(place(SECOND_FINGER, out ? 750 : 740));
    }
  };
  return { input, rounds, windows: [] };
}

function median(windows: ReadonlyArray<number>): number {
  return windows.toSorted((a, b) => a - b)[Math.floor(WINDOWS / 2)] ?? 0;
}

describe("the zoom-out cap", () => {
  it("rebuilds nothing on a zoom input: after warm-up, wheel notches, trackpad pinches and two-finger pinch moves through the input controller allocate the same young-generation bytes per input whether the layout is empty or twelve plan rooms", () => {
    const empty = zoomRig(0);
    const rooms = zoomRig(ROOMS);
    empty.rounds(WARM_UP_ROUNDS);
    rooms.rounds(WARM_UP_ROUNDS);
    for (let window = 0; window < WINDOWS; window++) {
      for (const rig of [empty, rooms]) {
        rig.windows.push(youngAllocatedBy(() => rig.rounds(WINDOW_ROUNDS)).bytes);
      }
    }

    expect({
      twoFingers: [empty.input.snapshot().drag, rooms.input.snapshot().drag],
      bytesPerInputApart: Math.abs(
        Math.round(
          (median(rooms.windows) - median(empty.windows)) / (WINDOW_ROUNDS * INPUTS_PER_ROUND),
        ),
      ),
    }).toEqual({ twoFingers: ["pinch", "pinch"], bytesPerInputApart: 0 });
  });
});
