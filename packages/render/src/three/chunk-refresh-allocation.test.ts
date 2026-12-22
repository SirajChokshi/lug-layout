import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { INHERIT_COLOR, type PartAsset, type StudPrimitiveAsset } from "@brr/catalog";
import { CHUNK_LDU } from "@brr/math";
import {
  PerspectiveCamera,
  type Camera,
  type Scene,
  type StandardDrawingPipeline,
  type WebGPURenderer,
} from "three/webgpu";
import { expect, it } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { ChunkInstances } from "../scene-backend.ts";
import { ChunkCullingPipeline } from "./chunk-culling.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const WINDOW_CALLS = 500;
const WARM_WINDOWS = 8;
const WINDOWS = 5;
const PART_LDU = 20;
const STUD_LDU = 4;
const RED = 4;
const OPAQUE = 255;
const SEE_THROUGH = 128;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const MIRRORED = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const TILTED = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
const QUARTER_TURN = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0];
const TRANSLATION_X = 3;
const TRANSLATION_Z = 11;
const ROW_FLOATS = 4;
const QUARTER_TURNS = 4;
const NEAR_CHUNK = 1;
const FAR_CHUNK = 2;
const PIVOT_X = CHUNK_LDU - 20;
const PIVOT_Z = 300;
const PLAIN = 0;
const CLEAR = 1;

function part(id: string): PartAsset {
  return {
    id,
    title: id,
    role: "detail",
    boundsMin: [0, 0, 0],
    boundsMax: [PART_LDU, PART_LDU, 0],
    producedColor: undefined,
    producedColors: undefined,
    mesh: {
      positions: Float32Array.of(0, 0, 0, PART_LDU, 0, 0, 0, PART_LDU, 0),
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

function stud(): StudPrimitiveAsset {
  return {
    mesh: {
      positions: Float32Array.of(0, 0, 0, STUD_LDU, 0, 0, 0, STUD_LDU, 0),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
      indices: Uint32Array.of(0, 1, 2),
    },
  };
}

function backend(tiered: boolean): ThreeSceneBackend {
  const made = new ThreeSceneBackend();
  made.setPalette({
    detailed: { parts: [part("a"), part("b")], studPrimitives: [stud()] },
    colors: plasticColors(Uint8Array.of(200, 0, 0, 0, 0, 200), Uint8Array.of(OPAQUE, SEE_THROUGH)),
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  });
  if (tiered) {
    made.setFarStuds([stud()]);
    made.setPartMeshes([
      { index: 0, level: "far", part: part("a") },
      { index: 1, level: "far", part: part("b") },
    ]);
    made.forceTier("mid");
  }
  return made;
}

interface Placed {
  readonly part: number;
  readonly color: number;
  readonly transform: ReadonlyArray<number>;
  readonly x: number;
  readonly z: number;
  readonly voxelized?: boolean;
}

function posed({ transform, x, z }: Pick<Placed, "transform" | "x" | "z">): number[] {
  return transform.map((value, i) =>
    i === TRANSLATION_X ? value + x : i === TRANSLATION_Z ? value + z : value,
  );
}

function chunk(
  parts: ReadonlyArray<Placed>,
  studs: ReadonlyArray<Placed>,
  originX = 0,
): ChunkInstances {
  const local = (placed: Placed): number[] => posed({ ...placed, x: placed.x - originX });
  return {
    originX,
    originZ: 0,
    count: parts.length,
    partIndex: Uint16Array.from(parts, (p) => p.part),
    colorIndex: Uint16Array.from(parts, (p) => p.color),
    matrices: Float32Array.from(parts.flatMap(local)),
    voxelized: Uint8Array.from(parts, (p) => (p.voxelized ? 1 : 0)),
    studs: {
      count: studs.length,
      primitiveIndex: new Uint8Array(studs.length),
      colorIndex: Uint16Array.from(studs, (s) => s.color),
      matrices: Float32Array.from(studs.flatMap(local)),
    },
  };
}

function quarterTurned(transform: ReadonlyArray<number>): number[] {
  const row = (r: number): number[] => transform.slice(r * ROW_FLOATS, (r + 1) * ROW_FLOATS);
  return [...row(2), ...row(1), ...row(0).map((value) => -value)];
}

function turnedAbout(placed: Placed, turns: number): Placed {
  let transform = posed(placed);
  for (let turn = 0; turn < turns; turn++) transform = quarterTurned(transform);
  return {
    ...placed,
    transform: posed({ transform, x: PIVOT_X, z: PIVOT_Z }),
    x: 0,
    z: 0,
  };
}

function chunkXOf(placed: Placed): number {
  return Math.floor((posed(placed)[TRANSLATION_X] ?? 0) / CHUNK_LDU);
}

interface ChunkStep {
  readonly key: number;
  readonly instances: ChunkInstances;
}

function split(parts: ReadonlyArray<Placed>, studs: ReadonlyArray<Placed>): ChunkStep[] {
  return [NEAR_CHUNK, FAR_CHUNK].map((key) => {
    const x = key - NEAR_CHUNK;
    const inChunk = (placed: Placed): boolean => chunkXOf(placed) === x;
    return { key, instances: chunk(parts.filter(inChunk), studs.filter(inChunk), x * CHUNK_LDU) };
  });
}

const PLACED = chunk(
  [
    { part: 0, color: PLAIN, transform: IDENTITY, x: 0, z: 0 },
    { part: 0, color: PLAIN, transform: MIRRORED, x: 40, z: 0 },
    { part: 0, color: CLEAR, transform: IDENTITY, x: 80, z: 0 },
    { part: 1, color: PLAIN, transform: TILTED, x: 120, z: 0, voxelized: true },
  ],
  [
    { part: 0, color: PLAIN, transform: IDENTITY, x: 0, z: 20 },
    { part: 0, color: PLAIN, transform: MIRRORED, x: 20, z: 20 },
    { part: 0, color: CLEAR, transform: QUARTER_TURN, x: 40, z: 20 },
  ],
);

const MOVED = chunk(
  [
    { part: 0, color: PLAIN, transform: QUARTER_TURN, x: 20, z: 40 },
    { part: 0, color: PLAIN, transform: MIRRORED, x: 60, z: 40 },
    { part: 0, color: CLEAR, transform: QUARTER_TURN, x: 100, z: 40 },
    { part: 0, color: CLEAR, transform: IDENTITY, x: 140, z: 40 },
    { part: 1, color: PLAIN, transform: IDENTITY, x: 180, z: 40 },
  ],
  [
    { part: 0, color: PLAIN, transform: QUARTER_TURN, x: 20, z: 60 },
    { part: 0, color: CLEAR, transform: IDENTITY, x: 40, z: 60 },
  ],
);

const THIRD = chunk(
  [
    { part: 1, color: PLAIN, transform: QUARTER_TURN, x: 0, z: 80 },
    { part: 0, color: CLEAR, transform: TILTED, x: 40, z: 80 },
    { part: 0, color: PLAIN, transform: IDENTITY, x: 80, z: 80 },
    { part: 0, color: PLAIN, transform: QUARTER_TURN, x: 120, z: 80 },
    { part: 1, color: PLAIN, transform: MIRRORED, x: 160, z: 80 },
    { part: 0, color: PLAIN, transform: MIRRORED, x: 200, z: 80, voxelized: true },
  ],
  [
    { part: 0, color: PLAIN, transform: IDENTITY, x: 0, z: 100 },
    { part: 0, color: PLAIN, transform: QUARTER_TURN, x: 20, z: 100 },
    { part: 0, color: CLEAR, transform: MIRRORED, x: 40, z: 100 },
    { part: 0, color: PLAIN, transform: TILTED, x: 60, z: 100 },
  ],
);

const MODEL_PARTS: ReadonlyArray<Placed> = [
  { part: 0, color: PLAIN, transform: IDENTITY, x: 0, z: 0 },
  { part: 0, color: PLAIN, transform: IDENTITY, x: 60, z: 0 },
  { part: 0, color: PLAIN, transform: MIRRORED, x: 100, z: 20 },
  { part: 0, color: CLEAR, transform: IDENTITY, x: -40, z: 60 },
  { part: 1, color: PLAIN, transform: TILTED, x: 20, z: -80 },
  { part: 1, color: PLAIN, transform: IDENTITY, x: -80, z: -20, voxelized: true },
];

const MODEL_STUDS: ReadonlyArray<Placed> = [
  { part: 0, color: PLAIN, transform: IDENTITY, x: 0, z: 20 },
  { part: 0, color: PLAIN, transform: IDENTITY, x: 60, z: 20 },
  { part: 0, color: CLEAR, transform: MIRRORED, x: 100, z: -20 },
  { part: 0, color: PLAIN, transform: IDENTITY, x: -40, z: 40 },
  { part: 0, color: PLAIN, transform: IDENTITY, x: -60, z: 0 },
];

const ORIENTATIONS: ReadonlyArray<ReadonlyArray<ChunkStep>> = Array.from(
  { length: QUARTER_TURNS },
  (_, turns) =>
    split(
      MODEL_PARTS.map((placed) => turnedAbout(placed, turns)),
      MODEL_STUDS.map((placed) => turnedAbout(placed, turns)),
    ),
);

function applied(target: ThreeSceneBackend, steps: ReadonlyArray<ChunkStep>): void {
  for (const { key, instances } of steps) target.setChunk(key, instances);
}

function windowsCycling(
  tiered: boolean,
  cycle: ReadonlyArray<ReadonlyArray<ChunkStep>>,
): ReadonlyArray<HeapAllocation> {
  const rebuilt = backend(tiered);
  let next = 0;
  return allocationWindows(
    () => {
      applied(rebuilt, cycle[next] ?? []);
      next = (next + 1) % cycle.length;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );
}

const TIERINGS = [
  { tiering: "tiered, at the mid tier", tiered: true },
  { tiering: "untiered", tiered: false },
];

it("turns a model about a point near a chunk border so that both chunks it spans see four states", () => {
  const counts = ORIENTATIONS.map((steps) =>
    steps.map(({ instances }) => [instances.count, instances.studs.count]),
  );
  for (const at of [0, 1]) {
    const inChunk = counts.map((step) => step[at] ?? []);
    expect(new Set(inChunk.map((pair) => pair.join("+"))).size).toBe(QUARTER_TURNS);
    expect(inChunk.every(([parts = 0, studs = 0]) => parts > 0 && studs > 0)).toBe(true);
  }
});

it.each(TIERINGS)(
  "rebuilds a chunk through three states in turn, each with its own instance counts, looks and tier needs, allocating nothing once warm, $tiering",
  ({ tiered }) => {
    const cycle = [PLACED, MOVED, THIRD].map((instances) => [{ key: NEAR_CHUNK, instances }]);

    expect(windowsCycling(tiered, cycle)).toEqual(
      Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
    );
  },
  240_000,
);

it.each(TIERINGS)(
  "rebuilds the two chunks a model spans as it turns through all four orientations about a point near their border, allocating nothing once warm, $tiering",
  ({ tiered }) => {
    expect(windowsCycling(tiered, ORIENTATIONS)).toEqual(
      Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
    );
  },
  240_000,
);

it.each(TIERINGS)(
  "rebuilds a chunk whose models move and turn, gaining and losing parts, studs and rows, mirrored or not, opaque or see-through, allocating nothing in either generation once warm, in every measured window, with inlining off, $tiering",
  ({ tiered }) => {
    const rebuilt = backend(tiered);
    let moved = false;

    const windows = allocationWindows(
      () => {
        rebuilt.setChunk(1, moved ? PLACED : MOVED);
        moved = !moved;
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );

    expect(windows).toEqual(Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED));
  },
  240_000,
);

const NO_CLIPPING = null as unknown as Parameters<StandardDrawingPipeline["project"]>[4];
const FAR_AWAY_LDU = 40 * CHUNK_LDU;

function cameraOver(x: number, z: number): Camera {
  const camera = new PerspectiveCamera(40, 16 / 9, 10, 100_000);
  camera.position.set(x, 600, z - 600);
  camera.lookAt(x, 0, z);
  camera.updateMatrixWorld();
  return camera;
}

it.each(TIERINGS)(
  "culls whole the chunks a model spans from a camera looking away from them, frame after frame, allocating nothing once warm, $tiering",
  ({ tiered }) => {
    const target = backend(tiered);
    applied(target, ORIENTATIONS[0] ?? []);
    const scene: Scene = target["scene"];
    scene.updateMatrixWorld();
    const pipeline = new ChunkCullingPipeline();
    pipeline.renderer = { sortObjects: true } as unknown as WebGPURenderer;
    const context = { frustumArray: null };
    let pushed = 0;
    const list = {
      push: () => {
        pushed++;
      },
      pushLight: () => undefined,
    };
    const over = cameraOver(PIVOT_X, PIVOT_Z);
    pipeline.begin(over, context);
    pipeline.project(scene, over, 0, list, NO_CLIPPING);
    const drawnOver = pushed;
    const away = cameraOver(FAR_AWAY_LDU, FAR_AWAY_LDU);
    pipeline.begin(away, context);

    const windows = allocationWindows(() => pipeline.project(scene, away, 0, list, NO_CLIPPING), {
      windowCalls: WINDOW_CALLS,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });

    expect({
      windows,
      drawsRowsInView: drawnOver > 0,
      drawsNothingAway: pushed === drawnOver,
    }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
      drawsRowsInView: true,
      drawsNothingAway: true,
    });
  },
  240_000,
);
