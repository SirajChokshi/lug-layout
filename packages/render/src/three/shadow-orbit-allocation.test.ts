import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { CHUNK_LDU } from "@brr/math";
import type { WebGPURenderer } from "three/webgpu";
import { expect, it } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import {
  PERSPECTIVE_VIEW,
  VIEW_AT_X,
  VIEW_AT_Y,
  VIEW_AT_Z,
  VIEW_EYE_X,
  VIEW_EYE_Y,
  VIEW_EYE_Z,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  type ChunkInstances,
  type FrameStats,
  type PartPalette,
} from "../scene-backend.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const PART_SIZE_LDU = 20;
const TOWN_CHUNKS_ACROSS = 10;
const TOWN_CHUNKS_DEEP = 3;
const SHADOWS_ONLY = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: true,
  oit: false,
} as const;
const SOFTWARE_RASTERIZER = false;
const ORBIT_STEPS = 400;
const EYE_CIRCLE_CENTRE = { x: 4.5 * CHUNK_LDU + 0.25, z: 1.5 * CHUNK_LDU - 0.75 };
const EYE_CIRCLE_RADIUS_LDU = CHUNK_LDU / 4 + 0.5;
const LOWEST_EYE_LDU = 400.25;
const HIGHEST_EYE_LDU = 1_300.75;
const TARGET_DRIFT_LDU = 1_700.5;
const TARGET_HEIGHT_LDU = 0.5;
const ORBITS_A_WINDOW = 10;
const WARM_WINDOWS = 8;
const MEASURED_WINDOWS = 5;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const ORBIT_MEASUREMENT_TIMEOUT_MS = 120_000;

function brick(): PartAsset {
  return {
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
}

function chunkAt(originX: number, originZ: number): ChunkInstances {
  return {
    originX,
    originZ,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function frameStats(): FrameStats {
  return {
    drawCalls: 0,
    triangles: 0,
    nearChunks: 0,
    midChunks: 0,
    farChunks: 0,
    nearestStudPitchPx: 0,
    renderOriginChunkX: 0,
    renderOriginChunkZ: 0,
    rebaseCount: 0,
  };
}

function shadowedTown(): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  const palette: PartPalette = {
    detailed: { parts: [brick()], studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map(),
  };
  backend.setPalette(palette);
  const renderer = {
    shadowMap: { enabled: false },
    info: { reset: () => undefined, render: { drawCalls: 0, triangles: 0 } },
    render: () => undefined,
  } as unknown as WebGPURenderer;
  backend["renderer"] = renderer;
  backend["light"](renderer, SHADOWS_ONLY, SOFTWARE_RASTERIZER);
  for (let across = 0; across < TOWN_CHUNKS_ACROSS; across++) {
    for (let deep = 0; deep < TOWN_CHUNKS_DEEP; deep++) {
      backend.setChunk(
        across * TOWN_CHUNKS_DEEP + deep,
        chunkAt(across * CHUNK_LDU, deep * CHUNK_LDU),
      );
    }
  }
  backend.setShadows(true);
  return backend;
}

function orbitViews(): Float64Array {
  const views = new Float64Array(ORBIT_STEPS * VIEW_FLOATS);
  for (let step = 0; step < ORBIT_STEPS; step++) {
    const turn = (2 * Math.PI * step) / ORBIT_STEPS;
    const zoom = (1 - Math.cos(turn)) / 2;
    const view = step * VIEW_FLOATS;
    views[view + VIEW_EYE_X] = EYE_CIRCLE_CENTRE.x + EYE_CIRCLE_RADIUS_LDU * Math.cos(turn);
    views[view + VIEW_EYE_Y] = LOWEST_EYE_LDU + (HIGHEST_EYE_LDU - LOWEST_EYE_LDU) * zoom;
    views[view + VIEW_EYE_Z] = EYE_CIRCLE_CENTRE.z + EYE_CIRCLE_RADIUS_LDU * Math.sin(turn);
    views[view + VIEW_AT_X] = EYE_CIRCLE_CENTRE.x + TARGET_DRIFT_LDU * Math.sin(turn);
    views[view + VIEW_AT_Y] = TARGET_HEIGHT_LDU;
    views[view + VIEW_AT_Z] = EYE_CIRCLE_CENTRE.z;
    views[view + VIEW_PLAN_HALF_HEIGHT] = PERSPECTIVE_VIEW;
  }
  return views;
}

function orbitFrames(): () => void {
  const backend = shadowedTown();
  const stats = frameStats();
  const views = orbitViews();
  const shown = new Float64Array(VIEW_FLOATS);
  let step = 0;
  return () => {
    const view = step * VIEW_FLOATS;
    for (let i = 0; i < VIEW_FLOATS; i++) shown[i] = views[view + i] ?? 0;
    backend.setView(shown);
    backend.renderFrame(stats);
    step = step + 1 === ORBIT_STEPS ? 0 : step + 1;
  };
}

it(
  "orbits, zooms and pans the 3D view with shadows on, its eye at fractional LDU inside the render origin's chunk, re-aiming the sun as the view leaves its shadow fit, without allocating a byte, young or old, in any window of frames, even when V8 inlines nothing",
  () => {
    const windows = allocationWindows(orbitFrames(), {
      windowCalls: ORBIT_STEPS * ORBITS_A_WINDOW,
      warmWindows: WARM_WINDOWS,
      windows: MEASURED_WINDOWS,
    });

    expect(windows).toEqual(Array.from({ length: MEASURED_WINDOWS }, () => NOTHING_ALLOCATED));
  },
  ORBIT_MEASUREMENT_TIMEOUT_MS,
);
