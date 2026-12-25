import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { INHERIT_COLOR, type PartAsset } from "@brr/catalog";
import { Object3D } from "three/webgpu";
import { expect, it } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { ChunkInstances, PartPalette } from "../scene-backend.ts";
import { HeldGlyph } from "./held-glyph.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const ROTS = [0, 1, 2, 3] as const;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 8;
const WINDOWS = 5;
const PART_LDU = 20;
const RED = 4;
const STEP_FROM = { x: 40, y: 8, z: 60 } as const;
const STEP_TO = { x: 60, y: 8, z: 60 } as const;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };

type Rot = (typeof ROTS)[number];

function part(): PartAsset {
  return {
    id: "a",
    title: "a",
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

function palette(): PartPalette {
  return {
    detailed: { parts: [part()], studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: 255 }]]),
  };
}

function oneHeldPart(): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.from(IDENTITY),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function eulerPosed(x: number, y: number, z: number, rot: Rot): ReadonlyArray<number> {
  const reference = new Object3D();
  reference.position.set(x, y, z);
  reference.rotation.set(0, (rot * Math.PI) / 2, 0);
  reference.updateMatrix();
  return [...reference.matrix.elements];
}

function poseSteps(place: (x: number, y: number, z: number, rot: Rot) => void, rot: Rot) {
  let toward = true;
  return () => {
    const { x, y, z } = toward ? STEP_TO : STEP_FROM;
    place(x, y, z, rot);
    toward = !toward;
  };
}

function windowsAtEveryRot(
  place: (x: number, y: number, z: number, rot: Rot) => void,
): Record<Rot, ReadonlyArray<HeapAllocation>> {
  const windowsAt = (rot: Rot) =>
    allocationWindows(poseSteps(place, rot), {
      windowCalls: WINDOW_CALLS,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });
  return { 0: windowsAt(0), 1: windowsAt(1), 2: windowsAt(2), 3: windowsAt(3) };
}

const NOTHING_AT_EVERY_ROT: Record<Rot, ReadonlyArray<HeapAllocation>> = {
  0: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  1: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  2: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  3: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
};

it("steps a held ghost and its plan glyph through poses at each quarter turn, posed exactly as three.js's own Euler rotation poses them, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette());
  backend.setFarStuds([]);
  backend.setGhost(oneHeldPart());
  const ghost: Object3D | undefined = backend["ghost"];
  const glyph: Object3D = backend["plan"]["held"]["group"];
  if (!ghost) throw new Error("the backend holds no ghost");
  const posedAt = (rot: Rot) => {
    backend.placeGhost(STEP_TO.x, STEP_TO.y, STEP_TO.z, rot);
    return { ghost: [...ghost.matrix.elements], glyph: [...glyph.matrix.elements] };
  };
  const posed = ROTS.map(posedAt);

  const windows = windowsAtEveryRot((x, y, z, rot) => backend.placeGhost(x, y, z, rot));

  expect({ posed, windows }).toEqual({
    posed: ROTS.map((rot) => {
      const exact = eulerPosed(STEP_TO.x, STEP_TO.y, STEP_TO.z, rot);
      return { ghost: exact, glyph: exact };
    }),
    windows: NOTHING_AT_EVERY_ROT,
  });
}, 240_000);

it("steps a plan's held glyph alone through poses at each quarter turn, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const glyph = new HeldGlyph();

  const windows = windowsAtEveryRot((x, y, z, rot) => {
    glyph.place(x, y, z, rot);
  });

  expect(windows).toEqual(NOTHING_AT_EVERY_ROT);
}, 240_000);

const BIG_GHOST_PARTS = 40;
const SMALL_GHOST_PARTS = 10;
const FIT_MOVES = 6;
const FIT_POSE = { x: 200, yLdu: 0, z: 120, rot: 1 } as const;
const MATRIX_FLOATS = 16;
const TRANSLATION_X = 12;
const TRANSLATION_Z = 14;

function heldParts(count: number): ChunkInstances {
  const matrices = new Float32Array(count * IDENTITY.length);
  for (let i = 0; i < count; i++) {
    matrices.set(IDENTITY, i * IDENTITY.length);
    matrices[i * IDENTITY.length + 3] = (i % 8) * PART_LDU;
    matrices[i * IDENTITY.length + 11] = Math.floor(i / 8) * PART_LDU;
  }
  return {
    originX: 0,
    originZ: 0,
    count,
    partIndex: new Uint16Array(count),
    colorIndex: new Uint16Array(count),
    matrices,
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function activePartCounts(backend: ThreeSceneBackend): number[] {
  return backend["ghostPartRows"].filter((row) => row.active).map((row) => row.mesh.count);
}

it("draws one fit copy beside a ghost whose row a bigger ghost used before, on every move, and drops it with no stale copies once the fit clears", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette());
  backend.setFarStuds([]);
  backend.setGhost(heldParts(BIG_GHOST_PARTS));
  backend.placeGhost(STEP_FROM.x, STEP_FROM.y, STEP_FROM.z, 0);
  backend.placeFitGhost(FIT_POSE);
  const big = activePartCounts(backend);
  backend.placeFitGhost(null);
  const bigCleared = activePartCounts(backend);
  backend.setGhost(null);
  backend.setGhost(heldParts(SMALL_GHOST_PARTS));
  backend.placeGhost(STEP_FROM.x, STEP_FROM.y, STEP_FROM.z, 0);
  const moves: number[][] = [];
  for (let move = 0; move < FIT_MOVES; move++) {
    backend.placeGhost(STEP_FROM.x + move * PART_LDU, STEP_FROM.y, STEP_FROM.z, 0);
    backend.placeFitGhost(FIT_POSE);
    moves.push(activePartCounts(backend));
  }
  const row = backend["ghostPartRows"].find((r) => r.active);
  if (!row) throw new Error("the backend holds no ghost row");
  const copy = row.mesh.instanceMatrix.array;
  const lastMoveX = STEP_FROM.x + (FIT_MOVES - 1) * PART_LDU;
  const copyWorldX = lastMoveX + (copy[SMALL_GHOST_PARTS * MATRIX_FLOATS + TRANSLATION_X] ?? 0);
  const copyWorldZ = STEP_FROM.z + (copy[SMALL_GHOST_PARTS * MATRIX_FLOATS + TRANSLATION_Z] ?? 0);
  backend.placeFitGhost(null);
  backend.placeGhost(STEP_TO.x, STEP_TO.y, STEP_TO.z, 0);
  const cleared = activePartCounts(backend);
  const restored = row.mesh.instanceMatrix === row.matrices;

  expect({ big, bigCleared, moves, copyWorldX, copyWorldZ, cleared, restored }).toEqual({
    big: [2 * BIG_GHOST_PARTS],
    bigCleared: [BIG_GHOST_PARTS],
    moves: Array.from({ length: FIT_MOVES }, () => [2 * SMALL_GHOST_PARTS]),
    copyWorldX: FIT_POSE.x,
    copyWorldZ: FIT_POSE.z,
    cleared: [SMALL_GHOST_PARTS],
    restored: true,
  });
});

it("moves a held ghost while its fit copy shows, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette());
  backend.setFarStuds([]);
  backend.setGhost(heldParts(SMALL_GHOST_PARTS));
  backend.placeGhost(STEP_FROM.x, STEP_FROM.y, STEP_FROM.z, 0);
  backend.placeFitGhost(FIT_POSE);

  const windows = windowsAtEveryRot((x, y, z, rot) => {
    backend.placeGhost(x, y, z, rot);
    backend.placeFitGhost(FIT_POSE);
  });

  expect({ counts: activePartCounts(backend), windows }).toEqual({
    counts: [2 * SMALL_GHOST_PARTS],
    windows: NOTHING_AT_EVERY_ROT,
  });
}, 240_000);
