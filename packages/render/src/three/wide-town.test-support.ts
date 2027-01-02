import { INHERIT_COLOR, type PartAsset, type StudPrimitiveAsset } from "@brr/catalog";
import { CHUNK_LDU, STUD_LDU } from "@brr/math";
import { OrthographicCamera, type StandardDrawingPipeline } from "three/webgpu";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { ChunkInstances } from "../scene-backend.ts";
import { part } from "./part-asset.test-support.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

export const NO_CLIPPING = null as unknown as Parameters<StandardDrawingPipeline["project"]>[4];
export const NO_FRUSTUM_ARRAY = { frustumArray: null };
const PART_LDU = 20;
export const APART_LDU = 40;
const PARTS_ACROSS = Math.floor(CHUNK_LDU / APART_LDU);
const PARTS_DEEP = 12;
const STUD_HEIGHT_LDU = 8;
const DETAILED_TRIANGLES = 60;
export const HALF_VIEW_LDU = 150;
const EYE_HEIGHT_LDU = 5_000;
const VIEW_DEPTH_LDU = 20_000;
const COLORS = 4;
const OPAQUE = 255;

function heavyMesh(triangles: number, size: number) {
  const corners = Array.from({ length: triangles * 3 }, (_, corner) => corner);
  return {
    positions: Float32Array.from(
      corners.flatMap((corner) => {
        const up = Math.floor(corner / 3) / triangles;
        return [corner % 3 === 1 ? size : 0, up, corner % 3 === 2 ? size : 0];
      }),
    ),
    normals: Float32Array.from(corners.flatMap(() => [0, 1, 0])),
    indices: Uint32Array.from(corners),
  };
}

export function heavyPart(id: string, triangles = DETAILED_TRIANGLES): PartAsset {
  const { positions, normals, indices } = heavyMesh(triangles, PART_LDU);
  return {
    ...part(id, PART_LDU),
    boundsMax: [PART_LDU, 1, PART_LDU],
    mesh: { positions, normals, groups: [{ ldrawColor: INHERIT_COLOR, indices }] },
  };
}

function heavyStud(): StudPrimitiveAsset {
  return { mesh: heavyMesh(DETAILED_TRIANGLES, STUD_LDU / 2) };
}

export const LOOK = {
  detailed: { parts: [heavyPart("a")], studPrimitives: [heavyStud()] },
  colors: plasticColors(
    Uint8Array.of(200, 0, 0, 0, 0, 200, 0, 200, 0, 200, 200, 0),
    new Uint8Array(COLORS).fill(OPAQUE),
  ),
  ldrawColors: new Map(),
};

export interface Spot {
  readonly x: number;
  readonly z: number;
  readonly color: number;
}

export function field(
  firstColor = 0,
  across = PARTS_ACROSS,
  deep = PARTS_DEEP,
): ReadonlyArray<Spot> {
  return Array.from({ length: across * deep }, (_, i) => ({
    x: (i % across) * APART_LDU,
    z: Math.floor(i / across) * APART_LDU,
    color: (firstColor + i) % COLORS,
  }));
}

export function chunkAt(originX: number, spots: ReadonlyArray<Spot>): ChunkInstances {
  const matrices = (y: number) =>
    Float32Array.from(spots.flatMap(({ x, z }) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z]));
  const colorIndex = Uint16Array.from(spots, ({ color }) => color);
  return {
    originX,
    originZ: 0,
    count: spots.length,
    partIndex: new Uint16Array(spots.length),
    colorIndex,
    matrices: matrices(0),
    studs: {
      count: spots.length,
      primitiveIndex: new Uint8Array(spots.length),
      colorIndex,
      matrices: matrices(STUD_HEIGHT_LDU),
    },
  };
}

export function town(chunks: ReadonlyArray<ChunkInstances>): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.setPalette(LOOK);
  chunks.forEach((chunk, i) => backend.setChunk(i + 1, chunk));
  return backend;
}

export function overhead(): OrthographicCamera {
  const half = HALF_VIEW_LDU;
  const camera = new OrthographicCamera(-half, half, half, -half, 1, VIEW_DEPTH_LDU);
  camera.up.set(0, 0, -1);
  return camera;
}

export function lookDownAt(camera: OrthographicCamera, x: number, z: number): void {
  camera.position.set(x, EYE_HEIGHT_LDU, z);
  camera.lookAt(x, 0, z);
  camera.updateMatrixWorld();
}

export const PATH = Array.from({ length: 90 }, (_, step) => ({
  x: CHUNK_LDU * (0.9 + 0.8 * Math.sin(step / 9)),
  z: 260 + 200 * Math.cos(step / 7),
}));
