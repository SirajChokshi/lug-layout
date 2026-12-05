import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { CHUNK_LDU, chunkKey } from "@brr/math";
import {
  SCENE_BACKEND,
  finishIndexOf,
  type ChunkInstances,
  type PartPalette,
  type TrackEndMarker,
} from "@brr/render";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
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
const WARM_UP_WINDOWS = 1;
const MEASURED_CALLS = 100_000;
const CALLS_PER_RUN = 2;
const PAN_TO_NDC = 0.01;
const PAN_BACK_NDC = -0.01;
const PINCH_IN = 1.01;
const PINCH_OUT = 1 / PINCH_IN;
const PINCH_AT_NDC_X = 0.2;
const PINCH_AT_NDC_Y = -0.1;
const PLAN_TWEEN_FRAMES = 250;
const FRAME_MS = 16;
const TRACKPAD_PINCH_DELTA_PX = 3;
const WHEEL_NOTCH_PX = 100;
const TRACKPAD_PINCH_IN = wheelAt(-TRACKPAD_PINCH_DELTA_PX, true);
const TRACKPAD_PINCH_OUT = wheelAt(TRACKPAD_PINCH_DELTA_PX, true);
const WHEEL_NOTCH_IN = wheelAt(-WHEEL_NOTCH_PX, false);
const WHEEL_NOTCH_OUT = wheelAt(WHEEL_NOTCH_PX, false);
const OPEN_ENDS: ReadonlyArray<TrackEndMarker> = [
  { xLdu: 160, yLdu: 16, zLdu: 0, headingRadians: 0, kind: "open" },
  { xLdu: -160, yLdu: 16, zLdu: 0, headingRadians: Math.PI, kind: "open" },
];

function wheelAt(deltaY: number, ctrlKey: boolean): WheelInput {
  return {
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey,
    altKey: false,
    shiftKey: false,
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
  studColors: new Uint16Array(0),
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
  const panAndBack = (): void => {
    camera.pan(0, 0, PAN_TO_NDC, 0);
    camera.pan(0, 0, PAN_BACK_NDC, 0);
  };
  const pinchInAndOut = (): void => {
    camera.pinch(PINCH_IN, PINCH_AT_NDC_X, PINCH_AT_NDC_Y);
    camera.pinch(PINCH_OUT, PINCH_AT_NDC_X, PINCH_AT_NDC_Y);
  };
  let nowMs = 0;
  const showPlan = (): void => {
    camera.setMode("plan");
    for (let frame = 1; frame <= PLAN_TWEEN_FRAMES; frame++) {
      nowMs += FRAME_MS;
      camera.frame(nowMs);
    }
  };
  const trackpadPinchInAndOut = (): void => {
    camera.wheel(TRACKPAD_PINCH_IN);
    camera.wheel(TRACKPAD_PINCH_OUT);
  };
  const wheelNotchInAndOut = (): void => {
    camera.wheel(WHEEL_NOTCH_IN);
    nowMs += FRAME_MS;
    camera.frame(nowMs);
    camera.wheel(WHEEL_NOTCH_OUT);
    nowMs += FRAME_MS;
    camera.frame(nowMs);
  };
  return {
    panAndBack,
    pinchInAndOut,
    trackpadPinchInAndOut,
    wheelNotchInAndOut,
    showPlan,
    tierChanges,
  };
}

function perCall({ young, old, collections }: HeapAllocation) {
  return {
    young: Math.round(young / MEASURED_CALLS),
    old: Math.round(old / MEASURED_CALLS),
    collections,
  };
}

function warmedThenMeasured(gesture: () => void) {
  const [window] = allocationWindows(gesture, {
    windowCalls: MEASURED_CALLS / CALLS_PER_RUN,
    warmWindows: WARM_UP_WINDOWS,
    windows: 1,
  });
  if (!window) throw new Error("no window was measured");
  return perCall(window);
}

const NOTHING_PER_CALL = { young: 0, old: 0, collections: 0 };

it("pans and pinches the editor camera over placed chunks and open track ends without allocating in either generation once warm, in 3D and panning the 2D plan", () => {
  const { panAndBack, pinchInAndOut, showPlan, tierChanges } = cameraOverPlacedChunks();
  const heldBefore = tierChanges.held;
  const pan = warmedThenMeasured(panAndBack);
  const pinch = warmedThenMeasured(pinchInAndOut);
  const heldWhileMeasuring = tierChanges.held - heldBefore;
  showPlan();
  const planPan = warmedThenMeasured(panAndBack);

  expect(heldWhileMeasuring).toBe(0);
  expect({ pan, pinch, planPan }).toEqual({
    pan: NOTHING_PER_CALL,
    pinch: NOTHING_PER_CALL,
    planPan: NOTHING_PER_CALL,
  });
}, 120_000);

it("zooms the 2D plan by pinch, trackpad pinch and mouse wheel over placed chunks and open track ends without allocating in either generation once warm", () => {
  const { pinchInAndOut, trackpadPinchInAndOut, wheelNotchInAndOut, showPlan } =
    cameraOverPlacedChunks();
  showPlan();
  const pinch = warmedThenMeasured(pinchInAndOut);
  const trackpadPinch = warmedThenMeasured(trackpadPinchInAndOut);
  const wheel = warmedThenMeasured(wheelNotchInAndOut);

  expect({ pinch, trackpadPinch, wheel }).toEqual({
    pinch: NOTHING_PER_CALL,
    trackpadPinch: NOTHING_PER_CALL,
    wheel: NOTHING_PER_CALL,
  });
}, 120_000);
