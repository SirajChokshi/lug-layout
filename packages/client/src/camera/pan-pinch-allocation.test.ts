import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { CHUNK_LDU, STUD_LDU, chunkKey } from "@brr/math";
import {
  SCENE_BACKEND,
  finishIndexOf,
  type ChunkInstances,
  type PartPalette,
  type TrackEndMarker,
} from "@brr/render";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import type { WheelInput } from "./editor-camera.ts";

const WIDTH_PX = 1600;
const HEIGHT_PX = 900;
const CHUNK_REACH = 2;
const PART_SIZE_LDU = 20;
const INSTANCE_OFFSET_LDU = 100;
const ZOOMED_OUT = 0.5;
const GESTURE_CALLS = 2;
const WINDOW_CALLS = 10_000;
const WARM_WINDOWS = 20;
const WINDOWS = 5;
const PAN_TO_NDC = 0.01;
const PAN_BACK_NDC = -0.01;
const PINCH_IN = 1.01;
const PINCH_OUT = 1 / PINCH_IN;
const PINCH_AT_NDC_X = 0.2;
const PINCH_AT_NDC_Y = -0.1;
const PLAN_TWEEN_FRAMES = 250;
const FRAME_MS = 16;
const TRACK_WIDTH_LDU = 8 * STUD_LDU;
const TRACKPAD_PINCH_DELTA_PX = 3;
const WHEEL_NOTCH_PX = 100;
const WHEEL_EVENT_TIME_MS = 1_000;
const TRACKPAD_PINCH_IN = wheelAt(-TRACKPAD_PINCH_DELTA_PX, true);
const TRACKPAD_PINCH_OUT = wheelAt(TRACKPAD_PINCH_DELTA_PX, true);
const WHEEL_NOTCH_IN = wheelAt(-WHEEL_NOTCH_PX, false);
const WHEEL_NOTCH_OUT = wheelAt(WHEEL_NOTCH_PX, false);
const SHIFT_SCROLL_OUT: WheelInput = { ...WHEEL_NOTCH_OUT, shiftKey: true };
const SHIFT_SCROLL_BACK: WheelInput = { ...WHEEL_NOTCH_IN, shiftKey: true };
const ROOF = Float64Array.of(35.5, 240.5, -20.25);
const ABOVE_THE_EYE = Float64Array.of(35.5, 100_000.5, -20.25);
const OPEN_ENDS: ReadonlyArray<TrackEndMarker> = [
  { xLdu: 160, yLdu: 16, zLdu: 0, headingRadians: 0, kind: "open", widthLdu: TRACK_WIDTH_LDU },
  { xLdu: -160, yLdu: 16, zLdu: 0, headingRadians: Math.PI, kind: "open", widthLdu: null },
];

function wheelAt(deltaY: number, ctrlKey: boolean): WheelInput {
  return {
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey,
    altKey: false,
    shiftKey: false,
    eventTimeMs: WHEEL_EVENT_TIME_MS,
    ndcX: PINCH_AT_NDC_X,
    ndcY: PINCH_AT_NDC_Y,
  };
}

const BRICK: PartAsset = {
  id: "brick",
  title: "brick",
  role: "detail",
  boundsMin: [0, 0, 0],
  boundsMax: [PART_SIZE_LDU, PART_SIZE_LDU, 0],
  producedColor: undefined,
  producedColors: undefined,
  mesh: {
    positions: Float32Array.of(0, 0, 0, PART_SIZE_LDU, 0, 0, 0, PART_SIZE_LDU, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
  },
  studPrimitiveIndex: new Uint8Array(0),
  studColors: new Uint32Array(0),
  studMatrices: new Float32Array(0),
  technic: null,
  rolling: null,
  topSurface: null,
  outline: null,
};

const PALETTE: PartPalette = {
  detailed: { parts: [BRICK], studPrimitives: [] },
  colors: {
    srgb: Uint8Array.of(200, 0, 0),
    alpha: Uint8Array.of(255),
    edgeSrgb: new Uint8Array(3),
    finish: Uint8Array.of(finishIndexOf(undefined)),
    luminance: new Uint8Array(1),
    grainSrgb: new Uint8Array(3),
    grainFraction: new Float32Array(1),
  },
  ldrawColors: new Map(),
};

function chunkAt(chunkX: number, chunkZ: number): ChunkInstances {
  return {
    originX: chunkX * CHUNK_LDU,
    originZ: chunkZ * CHUNK_LDU,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.of(
      1,
      0,
      0,
      INSTANCE_OFFSET_LDU,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
      INSTANCE_OFFSET_LDU,
    ),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function cameraOverPlacedChunks() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const backend = container.get(SCENE_BACKEND);
  backend.resize(WIDTH_PX, HEIGHT_PX);
  backend.setPalette(PALETTE);
  backend.setFarStuds([]);
  for (let chunkX = -CHUNK_REACH; chunkX <= CHUNK_REACH; chunkX++) {
    for (let chunkZ = -CHUNK_REACH; chunkZ <= CHUNK_REACH; chunkZ++) {
      backend.setChunk(chunkKey(chunkX, chunkZ), chunkAt(chunkX, chunkZ));
    }
  }
  backend.setTrackEnds(OPEN_ENDS);
  const tierChanges = { held: 0 };
  backend.setNeededMeshListener({
    hold: () => {
      tierChanges.held++;
    },
    release: () => {},
  });
  const camera = container.get(EDITOR_CAMERA);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.frame(0);
  camera.zoomBy(ZOOMED_OUT);
  const pans = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.pan(0, 0, PAN_TO_NDC, 0, null);
      camera.pan(0, 0, PAN_BACK_NDC, 0, null);
    }
  };
  const pansGrabbing =
    (surface: Float64Array) =>
    (calls: number): void => {
      for (let call = 0; call < calls; call += 2) {
        camera.pan(0, 0, PAN_TO_NDC, 0, surface);
        camera.pan(0, 0, PAN_BACK_NDC, 0, surface);
      }
    };
  const shiftScrolls = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.wheel(SHIFT_SCROLL_OUT, null);
      camera.wheel(SHIFT_SCROLL_BACK, null);
    }
  };
  const pinches = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.pinch(PINCH_IN, PINCH_AT_NDC_X, PINCH_AT_NDC_Y, null);
      camera.pinch(PINCH_OUT, PINCH_AT_NDC_X, PINCH_AT_NDC_Y, null);
    }
  };
  let nowMs = 0;
  const showPlan = (): void => {
    camera.setMode("plan");
    for (let frame = 1; frame <= PLAN_TWEEN_FRAMES; frame++) {
      nowMs += FRAME_MS;
      camera.frame(nowMs);
    }
  };
  const trackpadPinches = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.wheel(TRACKPAD_PINCH_IN, null);
      camera.wheel(TRACKPAD_PINCH_OUT, null);
    }
  };
  const wheelNotches = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.wheel(WHEEL_NOTCH_IN, null);
      nowMs += FRAME_MS;
      camera.frame(nowMs);
      camera.wheel(WHEEL_NOTCH_OUT, null);
      nowMs += FRAME_MS;
      camera.frame(nowMs);
    }
  };
  return {
    pans,
    pansGrabbing,
    shiftScrolls,
    pinches,
    trackpadPinches,
    wheelNotches,
    showPlan,
    tierChanges,
  };
}

function windowsOf(gesture: (calls: number) => void): ReadonlyArray<HeapAllocation> {
  return allocationWindows(() => gesture(GESTURE_CALLS), {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
  });
}

const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

it("pans and pinches the editor camera over placed chunks and open track ends, one carrying its track's width and one without, in 3D and panning the 2D plan, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const { pans, pinches, showPlan, tierChanges } = cameraOverPlacedChunks();
  const heldBefore = tierChanges.held;
  const pan = windowsOf(pans);
  const pinch = windowsOf(pinches);
  const heldWhilePanningAndPinching = tierChanges.held - heldBefore;
  showPlan();
  const planPan = windowsOf(pans);

  expect({ heldWhilePanningAndPinching, pan, pinch, planPan }).toEqual({
    heldWhilePanningAndPinching: 0,
    pan: ALLOCATES_NOTHING,
    pinch: ALLOCATES_NOTHING,
    planPan: ALLOCATES_NOTHING,
  });
}, 120_000);

it("drags a roof, drags a wall reaching above the eye, and pans on Shift and scroll, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const { pansGrabbing, shiftScrolls } = cameraOverPlacedChunks();
  const roof = windowsOf(pansGrabbing(ROOF));
  const wall = windowsOf(pansGrabbing(ABOVE_THE_EYE));
  const shiftScroll = windowsOf(shiftScrolls);

  expect({ roof, wall, shiftScroll }).toEqual({
    roof: ALLOCATES_NOTHING,
    wall: ALLOCATES_NOTHING,
    shiftScroll: ALLOCATES_NOTHING,
  });
}, 120_000);

it("zooms the 2D plan by pinch, trackpad pinch and mouse wheel over placed chunks and open track ends, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const { pinches, trackpadPinches, wheelNotches, showPlan } = cameraOverPlacedChunks();
  showPlan();
  const pinch = windowsOf(pinches);
  const trackpadPinch = windowsOf(trackpadPinches);
  const wheel = windowsOf(wheelNotches);

  expect({ pinch, trackpadPinch, wheel }).toEqual({
    pinch: ALLOCATES_NOTHING,
    trackpadPinch: ALLOCATES_NOTHING,
    wheel: ALLOCATES_NOTHING,
  });
}, 120_000);
