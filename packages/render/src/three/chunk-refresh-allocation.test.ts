import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { INHERIT_COLOR, type PartAsset, type StudPrimitiveAsset } from "@brr/catalog";
import { expect, it } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { ChunkInstances } from "../scene-backend.ts";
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

function chunk(parts: ReadonlyArray<Placed>, studs: ReadonlyArray<Placed>): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: parts.length,
    partIndex: Uint16Array.from(parts, (p) => p.part),
    colorIndex: Uint16Array.from(parts, (p) => p.color),
    matrices: Float32Array.from(parts.flatMap(posed)),
    voxelized: Uint8Array.from(parts, (p) => (p.voxelized ? 1 : 0)),
    studs: {
      count: studs.length,
      primitiveIndex: new Uint8Array(studs.length),
      colorIndex: Uint16Array.from(studs, (s) => s.color),
      matrices: Float32Array.from(studs.flatMap(posed)),
    },
  };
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

it.each([
  { tiering: "tiered, at the mid tier", tiered: true },
  { tiering: "untiered", tiered: false },
])(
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
