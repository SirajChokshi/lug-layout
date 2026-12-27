import type { BufferGeometry, InstancedBufferGeometry, Mesh } from "three/webgpu";
import { expect, it } from "vitest";
import type { WorldBox } from "../scene-backend.ts";
import { PLAN_SELECTION_STYLE, PlanSelection } from "./plan-selection.ts";

const GROWN_SELECTION = 40;
const BOX_LDU = 40;
const EDGES_PER_BOX = 4;

function box(index: number): WorldBox {
  const minX = index * BOX_LDU * 2;
  return { minX, minY: 0, minZ: 0, maxX: minX + BOX_LDU, maxY: 24, maxZ: BOX_LDU };
}

function geometriesOf(selection: PlanSelection): ReadonlyArray<InstancedBufferGeometry> {
  return selection.group.children.map((child) => (child as Mesh<InstancedBufferGeometry>).geometry);
}

it("disposes the instanced buffers a growing selection outgrows, and draws every box's footprint and one outline from the new ones", () => {
  const selection = new PlanSelection(PLAN_SELECTION_STYLE);
  selection.show(true);
  const outgrown = new Set(geometriesOf(selection));
  const disposed = new Set<BufferGeometry>();
  for (const geometry of outgrown) {
    geometry.addEventListener("dispose", () => disposed.add(geometry));
  }
  selection.set(Array.from({ length: GROWN_SELECTION }, (_, index) => box(index)));
  const [fill, halo, core] = geometriesOf(selection);

  expect({
    outgrown: outgrown.size,
    outgrownDisposed: [...outgrown].every((geometry) => disposed.has(geometry)),
    grownKept:
      fill !== undefined && halo !== undefined && !disposed.has(fill) && !disposed.has(halo),
    haloAndCoreShareStrokes: halo === core,
    filledBoxes: fill?.instanceCount,
    strokedEdges: halo?.instanceCount,
  }).toEqual({
    outgrown: 2,
    outgrownDisposed: true,
    grownKept: true,
    haloAndCoreShareStrokes: true,
    filledBoxes: GROWN_SELECTION,
    strokedEdges: EDGES_PER_BOX,
  });
});
