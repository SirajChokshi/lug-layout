import { describe, expect, it } from "vitest";
import { ColoredMeshBuilder } from "./colored-mesh-builder.ts";

const SQUARE = {
  positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
  normals: Float32Array.of(0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, -1),
};
const RED = Float32Array.of(1, 0, 0);
const BLUE = Float32Array.of(0, 0, 1);

describe("ColoredMeshBuilder", () => {
  it("joins pieces that share a vertex buffer, keeping only the vertices each one draws, in its colour", () => {
    const builder = new ColoredMeshBuilder();
    builder.add({ ...SQUARE, indices: Uint32Array.of(3, 1, 2, 2, 1, 3) }, RED);
    builder.add({ ...SQUARE, indices: Uint32Array.of(0, 1, 2) }, BLUE);

    expect(builder.build()).toEqual({
      positions: Float32Array.of(0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0),
      normals: Float32Array.of(0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0),
      indices: Uint32Array.of(0, 1, 2, 2, 1, 0, 3, 4, 5),
      colors: Float32Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1),
    });
  });

  it("keeps each piece's colour when the caller reuses its colour array", () => {
    const builder = new ColoredMeshBuilder();
    const color = RED.slice();
    builder.add({ ...SQUARE, indices: Uint32Array.of(0) }, color);
    color.set(BLUE);
    builder.add({ ...SQUARE, indices: Uint32Array.of(0) }, color);

    expect(builder.build()?.colors).toEqual(Float32Array.of(1, 0, 0, 0, 0, 1));
  });

  it("builds nothing when no piece has a triangle", () => {
    const builder = new ColoredMeshBuilder();
    builder.add({ ...SQUARE, indices: new Uint32Array(0) }, RED);
    expect(builder.build()).toBeUndefined();
  });
});
