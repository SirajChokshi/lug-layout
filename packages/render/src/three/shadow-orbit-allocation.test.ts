import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { CHUNK_LDU } from "@brr/math";
import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";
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

const COUNTED_SPACES: ReadonlyArray<string> = [
  "new_space",
  "new_large_object_space",
  "old_space",
  "large_object_space",
];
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
const HARDWARE = false;
const ORBIT_STEPS = 400;
const ORBIT_TARGET = { x: 3_200.25, y: 0.5, z: 960.75 };
const ORBIT_TARGET_DRIFT_LDU = 1_700.5;
const NEAREST_EYE_LDU = 400.25;
const FARTHEST_EYE_LDU = 1_300.75;
const ORBIT_EYE_RISE = 0.6;
const FRAMES_PER_WINDOW = 20_000;
const WARM_WINDOWS = 8;
const MEASURED_WINDOWS = 5;
const EMPTY_WINDOWS = 3;

interface Allocation {
  readonly bytes: number;
  readonly collections: number;
}

function countedIn(spaces: ReadonlyArray<HeapSpaceStatistics>): number {
  let bytes = 0;
  for (const space of spaces) {
    if (COUNTED_SPACES.includes(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function countedNow(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (COUNTED_SPACES.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function allocatedBy(run: () => void): Allocation {
  const collect = globalThis.gc;
  if (!collect) throw new Error("the allocation project runs with --expose-gc");
  collect({ type: "minor" });
  const profiler = new GCProfiler();
  profiler.start();
  const before = countedNow();
  run();
  const after = countedNow();
  const collections = profiler.stop().statistics;
  let bytes = 0;
  let segmentStart = before;
  for (const collection of collections) {
    bytes += countedIn(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = countedIn(collection.afterGC.heapSpaceStatistics);
  }
  return { bytes: bytes + after - segmentStart, collections: collections.length };
}

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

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

function shadowedTown(shadows: boolean): ThreeSceneBackend {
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
  backend["light"](renderer, SHADOWS_ONLY, HARDWARE);
  for (let across = 0; across < TOWN_CHUNKS_ACROSS; across++) {
    for (let deep = 0; deep < TOWN_CHUNKS_DEEP; deep++) {
      backend.setChunk(
        across * TOWN_CHUNKS_DEEP + deep,
        chunkAt(across * CHUNK_LDU, deep * CHUNK_LDU),
      );
    }
  }
  backend.setShadows(shadows);
  return backend;
}

function orbitViews(): Float64Array {
  const views = new Float64Array(ORBIT_STEPS * VIEW_FLOATS);
  for (let step = 0; step < ORBIT_STEPS; step++) {
    const turn = (2 * Math.PI * step) / ORBIT_STEPS;
    const zoom = (1 - Math.cos(turn)) / 2;
    const distance = NEAREST_EYE_LDU + (FARTHEST_EYE_LDU - NEAREST_EYE_LDU) * zoom;
    const atX = ORBIT_TARGET.x + ORBIT_TARGET_DRIFT_LDU * Math.sin(turn);
    const view = step * VIEW_FLOATS;
    views[view + VIEW_EYE_X] = atX + distance * Math.cos(turn);
    views[view + VIEW_EYE_Y] = ORBIT_TARGET.y + distance * ORBIT_EYE_RISE;
    views[view + VIEW_EYE_Z] = ORBIT_TARGET.z + distance * Math.sin(turn);
    views[view + VIEW_AT_X] = atX;
    views[view + VIEW_AT_Y] = ORBIT_TARGET.y;
    views[view + VIEW_AT_Z] = ORBIT_TARGET.z;
    views[view + VIEW_PLAN_HALF_HEIGHT] = PERSPECTIVE_VIEW;
  }
  return views;
}

function orbitWindows(shadows: boolean): ReadonlyArray<Allocation> {
  const backend = shadowedTown(shadows);
  const stats = frameStats();
  const views = orbitViews();
  const shown = new Float64Array(VIEW_FLOATS);
  let step = 0;
  const orbitWindow = (): void => {
    for (let frame = 0; frame < FRAMES_PER_WINDOW; frame++) {
      const view = (step % ORBIT_STEPS) * VIEW_FLOATS;
      for (let i = 0; i < VIEW_FLOATS; i++) shown[i] = views[view + i] ?? 0;
      backend.setView(shown);
      backend.renderFrame(stats);
      step++;
    }
  };
  for (let window = 0; window < WARM_WINDOWS; window++) orbitWindow();
  const windows: Allocation[] = [];
  for (let window = 0; window < MEASURED_WINDOWS; window++) windows.push(allocatedBy(orbitWindow));
  return windows;
}

function nothing(): void {}

function probeOwnBytes(): number {
  const bytes: number[] = [];
  for (let window = 0; window < EMPTY_WINDOWS; window++) bytes.push(allocatedBy(nothing).bytes);
  return median(bytes);
}

function collectionsIn(windows: ReadonlyArray<Allocation>): number {
  return windows.reduce((sum, window) => sum + window.collections, 0);
}

it("orbits, zooms and pans the 3D view with shadows on, refitting the shadow map as the view leaves its fit, for no more bytes a frame than with shadows off, even when V8 inlines nothing", () => {
  const probe = probeOwnBytes();
  const off = orbitWindows(false);
  const on = orbitWindows(true);
  const perFrame = (windows: ReadonlyArray<Allocation>) =>
    (median(windows.map((window) => window.bytes)) - probe) / FRAMES_PER_WINDOW;

  expect({
    bytesPerFrameOverShadowsOff: Math.abs(Math.round(perFrame(on) - perFrame(off))),
    collections: collectionsIn(on) + collectionsIn(off),
  }).toEqual({ bytesPerFrameOverShadowsOff: 0, collections: 0 });
}, 300_000);
