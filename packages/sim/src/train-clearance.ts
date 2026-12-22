import {
  PROBE_RAYS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SOLID_TRIANGLE_FLOATS,
} from "@brr/domain";
import type { SimObstacleWords } from "./sim-engine.ts";

export interface SimSolids {
  readonly boxes: Float64Array;
  readonly triangleStart: Int32Array;
  readonly bodyTriangles: Int32Array;
  readonly triangles: Float64Array;
  readonly studStart: Int32Array;
  readonly studFrames: Float64Array;
  readonly studPrimitive: Uint8Array;
  readonly primitiveStart: Int32Array;
  readonly primitiveBoxes: Float64Array;
  readonly primitiveTriangles: Float64Array;
}

export interface SimObstacles {
  readonly solids: SimSolids;
  readonly modelMatrices: Float64Array;
  readonly modelBoxes: Float64Array;
  readonly modelSolid: Int32Array;
  readonly modelOwner: Int32Array;
  readonly vehiclePartStart: Int32Array;
  readonly vehicleLocal: Float64Array;
  readonly vehicleSolid: Int32Array;
  readonly vehicleRigid: Uint8Array;
  readonly vehicleLift: Float64Array;
}

const HEADER_INTS = 5;

export function obstacleWords(obstacles: SimObstacles): SimObstacleWords {
  const { solids } = obstacles;
  const primitives = Math.max(0, solids.primitiveStart.length - 1);
  const solidCount = Math.max(0, solids.triangleStart.length - 1);
  const models = obstacles.modelOwner.length;
  const parts = obstacles.vehicleSolid.length;
  const vehicles = Math.max(0, obstacles.vehiclePartStart.length - 1);
  const studs = solids.studStart[solidCount] ?? 0;
  const primitiveTriangles = solids.primitiveStart[primitives] ?? 0;
  const triangles = solids.triangleStart[solidCount] ?? 0;
  const ints = new Int32Array(
    HEADER_INTS +
      (primitives + 1) +
      (solidCount + 1) * 2 +
      solidCount +
      studs +
      models * 2 +
      (vehicles + 1) +
      parts * 2,
  );
  let at = 0;
  ints[at++] = primitives;
  ints[at++] = solidCount;
  ints[at++] = models;
  ints[at++] = parts;
  ints[at++] = vehicles;
  for (const column of [
    solids.primitiveStart.subarray(0, primitives + 1),
    solids.triangleStart.subarray(0, solidCount + 1),
    solids.bodyTriangles.subarray(0, solidCount),
    solids.studStart.subarray(0, solidCount + 1),
    solids.studPrimitive.subarray(0, studs),
    obstacles.modelSolid.subarray(0, models),
    obstacles.modelOwner,
    obstacles.vehiclePartStart.subarray(0, vehicles + 1),
    obstacles.vehicleSolid,
    obstacles.vehicleRigid.subarray(0, parts),
  ]) {
    ints.set(column, at);
    at += column.length;
  }
  const floats = new Float64Array(
    PROBE_RAYS.length +
      (primitives + solidCount) * SOLID_BOX_FLOATS +
      (primitiveTriangles + triangles) * SOLID_TRIANGLE_FLOATS +
      (studs + models + parts) * SOLID_MATRIX_FLOATS +
      models * SOLID_BOX_FLOATS +
      parts,
  );
  let ft = 0;
  for (const column of [
    PROBE_RAYS,
    solids.primitiveBoxes.subarray(0, primitives * SOLID_BOX_FLOATS),
    solids.primitiveTriangles.subarray(0, primitiveTriangles * SOLID_TRIANGLE_FLOATS),
    solids.boxes.subarray(0, solidCount * SOLID_BOX_FLOATS),
    solids.triangles.subarray(0, triangles * SOLID_TRIANGLE_FLOATS),
    solids.studFrames.subarray(0, studs * SOLID_MATRIX_FLOATS),
    obstacles.modelMatrices.subarray(0, models * SOLID_MATRIX_FLOATS),
    obstacles.modelBoxes.subarray(0, models * SOLID_BOX_FLOATS),
    obstacles.vehicleLocal.subarray(0, parts * SOLID_MATRIX_FLOATS),
    obstacles.vehicleLift.subarray(0, parts),
  ]) {
    floats.set(column, ft);
    ft += column.length;
  }
  return { ints, floats };
}
