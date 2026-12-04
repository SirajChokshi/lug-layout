import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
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
import { youngAllocatedBy, type YoungAllocation } from "../edit/young-allocation.test-support.ts";
import { EDITOR_CAMERA } from "../tokens.ts";
import type { WheelInput } from "./editor-camera.ts";

const WIDTH_PX = 1600;
const HEIGHT_PX = 900;
const CHUNK_REACH = 2;
const PART_SIZE_LDU = 20;
const INSTANCE_OFFSET_LDU = 100;
const ZOOMED_OUT = 0.5;
const WARM_UP_ROUNDS = 2;
const WARM_UP_CALLS = 100_000;
const MEASURED_CALLS = 100_000;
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
const TRACKPAD_PINCH_IN = wheelAt(-TRACKPAD_PINCH_DELTA_PX, true);
const TRACKPAD_PINCH_OUT = wheelAt(TRACKPAD_PINCH_DELTA_PX, true);
const WHEEL_NOTCH_IN = wheelAt(-WHEEL_NOTCH_PX, false);
const WHEEL_NOTCH_OUT = wheelAt(WHEEL_NOTCH_PX, false);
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
  const pans = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.pan(0, 0, PAN_TO_NDC, 0);
      camera.pan(0, 0, PAN_BACK_NDC, 0);
    }
  };
  const pinches = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.pinch(PINCH_IN, PINCH_AT_NDC_X, PINCH_AT_NDC_Y);
      camera.pinch(PINCH_OUT, PINCH_AT_NDC_X, PINCH_AT_NDC_Y);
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
      camera.wheel(TRACKPAD_PINCH_IN);
      camera.wheel(TRACKPAD_PINCH_OUT);
    }
  };
  const wheelNotches = (calls: number): void => {
    for (let call = 0; call < calls; call += 2) {
      camera.wheel(WHEEL_NOTCH_IN);
      nowMs += FRAME_MS;
      camera.frame(nowMs);
      camera.wheel(WHEEL_NOTCH_OUT);
      nowMs += FRAME_MS;
      camera.frame(nowMs);
    }
  };
  return { pans, pinches, trackpadPinches, wheelNotches, showPlan, tierChanges };
}

function warmedThenMeasured(gesture: (calls: number) => void): YoungAllocation {
  gesture(WARM_UP_CALLS);
  return youngAllocatedBy(() => gesture(MEASURED_CALLS));
}

function perCall({ bytes, collections }: YoungAllocation) {
  return { bytesPerCall: Math.round(bytes / MEASURED_CALLS), collections };
}

it("pans and pinches the editor camera over placed chunks and open track ends, one carrying its track's width and one without, without allocating once warm, in 3D and panning the 2D plan", () => {
  const { pans, pinches, showPlan, tierChanges } = cameraOverPlacedChunks();
  for (let round = 0; round < WARM_UP_ROUNDS; round++) {
    pans(WARM_UP_CALLS);
    pinches(WARM_UP_CALLS);
  }
  const heldBefore = tierChanges.held;
  const pan = youngAllocatedBy(() => pans(MEASURED_CALLS));
  const pinch = youngAllocatedBy(() => pinches(MEASURED_CALLS));
  const heldWhileMeasuring = tierChanges.held - heldBefore;
  showPlan();
  pans(WARM_UP_CALLS);
  const planPan = youngAllocatedBy(() => pans(MEASURED_CALLS));

  expect(heldWhileMeasuring).toBe(0);
  expect({ pan: perCall(pan), pinch: perCall(pinch), planPan: perCall(planPan) }).toEqual({
    pan: { bytesPerCall: 0, collections: 0 },
    pinch: { bytesPerCall: 0, collections: 0 },
    planPan: { bytesPerCall: 0, collections: 0 },
  });
}, 120_000);

it("zooms the 2D plan by pinch, trackpad pinch and mouse wheel over placed chunks and open track ends without allocating once warm", () => {
  const { pinches, trackpadPinches, wheelNotches, showPlan } = cameraOverPlacedChunks();
  showPlan();
  for (let round = 0; round < WARM_UP_ROUNDS; round++) {
    pinches(WARM_UP_CALLS);
    trackpadPinches(WARM_UP_CALLS);
    wheelNotches(WARM_UP_CALLS);
  }
  const pinch = warmedThenMeasured(pinches);
  const trackpadPinch = warmedThenMeasured(trackpadPinches);
  const wheel = warmedThenMeasured(wheelNotches);

  expect({
    pinch: perCall(pinch),
    trackpadPinch: perCall(trackpadPinch),
    wheel: perCall(wheel),
  }).toEqual({
    pinch: { bytesPerCall: 0, collections: 0 },
    trackpadPinch: { bytesPerCall: 0, collections: 0 },
    wheel: { bytesPerCall: 0, collections: 0 },
  });
}, 120_000);
