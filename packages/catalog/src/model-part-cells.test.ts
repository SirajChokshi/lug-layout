import { expect, it } from "vitest";
import { type BakedSurfaces, type ModelPartCells, modelPartCells } from "./model-part-cells.ts";

const INSTANCES = 400;
const TRIANGLES = 120;

function heldBytes(cells: ModelPartCells): number {
  const buffers = new Set<ArrayBufferLike>();
  const surfaces = cells.surfaces;
  for (const view of [
    cells.start,
    cells.instance,
    cells.cellBox,
    cells.heightBox,
    cells.aims,
    surfaces?.vertices,
    surfaces?.indices,
    surfaces?.meshes,
    surfaces?.instanceMesh,
    surfaces?.instanceMatrix,
  ]) {
    if (view) buffers.add(view.buffer);
  }
  let total = 0;
  for (const buffer of buffers) total += buffer.byteLength;
  return total;
}

function sharedMesh(instances: number): BakedSurfaces {
  const vertices = new Float32Array(TRIANGLES * 9);
  const indices = new Uint32Array(TRIANGLES * 3);
  for (let k = 0; k < indices.length; k++) indices[k] = k;
  for (let k = 0; k < vertices.length; k++) vertices[k] = (k % 7) * 1.5;
  const instanceMesh = new Uint32Array(instances);
  const instanceMatrix = new Float32Array(instances * 12);
  for (let i = 0; i < instances; i++) {
    instanceMatrix.set([1, 0, 0, i * 20, 0, 1, 0, 0, 0, 0, 1, 0], i * 12);
  }
  return {
    vertices,
    indices,
    meshes: new Uint32Array([0, TRIANGLES * 3, 0, TRIANGLES * 3]),
    instanceMesh,
    instanceMatrix,
    width: instances,
  };
}

function loaded(instances: number): ModelPartCells {
  const cell = Uint32Array.from({ length: instances }, (_, k) => k);
  const instance = Uint32Array.from({ length: instances }, (_, k) => k);
  const boxes = new Int32Array(instances * 6).fill(1);
  return modelPartCells(
    cell,
    instance,
    boxes,
    instances,
    "shared",
    sharedMesh(instances),
    new Int32Array(0),
  );
}

it("keeps one shared surface mesh for every instance that places it", () => {
  const few = heldBytes(loaded(1));
  const many = heldBytes(loaded(INSTANCES));
  const perInstance = (many - few) / (INSTANCES - 1);
  const cellBytes = 4 + 4 + 8 + 8;
  const instanceBytes = 4 + 48;
  expect(perInstance).toBeLessThanOrEqual(cellBytes + instanceBytes + 4);
  expect(loaded(INSTANCES).surfaces?.vertices.length).toBe(TRIANGLES * 9);
});
