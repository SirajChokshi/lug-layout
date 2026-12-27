import { BufferAttribute, BufferGeometry } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { boxAround, sphereAround } from "./drawn-bounds.ts";

const LOPSIDED = Float32Array.of(-30.1, 4, 7, 10, -24.7, 0, 3, 8, 95.3, 0.1, 0.2, 0.3);

describe("the bounds a drawn mesh is culled by", () => {
  it.each([
    ["a lopsided mesh", LOPSIDED],
    ["one vertex", Float32Array.of(5, -6, 7)],
    ["a mesh with no vertices", new Float32Array(0)],
  ])("are the ones three.js computes for %s", (_, positions) => {
    const expected = new BufferGeometry();
    expected.setAttribute("position", new BufferAttribute(positions, 3));
    expected.computeBoundingBox();
    expected.computeBoundingSphere();

    const box = boxAround(positions);
    const sphere = sphereAround(positions, box);

    expect(box).toEqual(expected.boundingBox);
    expect(sphere).toEqual(expected.boundingSphere);
  });
});
