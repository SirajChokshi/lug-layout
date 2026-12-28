import { INHERIT_COLOR, type MeshArrays, type PartAsset } from "@brr/catalog";
import { expect, it } from "vitest";
import { bodyCornersOf } from "./body-corners.ts";
import {
  fixedColorGeometries,
  studdedBodyGeometry,
  studlessBodyGeometry,
} from "./part-geometry.ts";

const STUD: MeshArrays = {
  positions: Float32Array.of(-6, 0, -6, 6, 0, -6, 0, 4, 6),
  normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
  indices: Uint32Array.of(0, 1, 2),
};
const FIXED_COLOR = 4;
const TURNED = [0, 0, 1, 10.3, 0, 1, 0, 8.7, -1, 0, 0, 20.1];
const MIRRORED = [-1, 0, 0, -30.9, 0, 1, 0, 8.7, 0, 0, 1, -20.1];
const FAR_AWAY = [1, 0, 0, 900, 0, 1, 0, 900, 0, 0, 1, 900];

function part(positions: Float32Array): PartAsset {
  return {
    mesh: { positions, normals: new Float32Array(positions.length), groups: [] },
    studPrimitiveIndex: Uint32Array.of(0, 0, 0),
    studColors: Int32Array.of(INHERIT_COLOR, INHERIT_COLOR, FIXED_COLOR),
    studMatrices: Float32Array.from([...TURNED, ...MIRRORED, ...FAR_AWAY]),
  } as unknown as PartAsset;
}

it.each([
  ["no mesh yet", new Float32Array(0)],
  ["a mesh of fixed colours only", Float32Array.of(-40, 0, -20, 40, 0, 20, 0, 8, 0)],
])("bounds an undrawn body with %s exactly as its studded body, and draws nothing", (_, mesh) => {
  const asset = part(mesh);
  const studded = studdedBodyGeometry(asset, [STUD]);
  const studless = studlessBodyGeometry(asset, [STUD]);

  expect(studless.boundingBox).toEqual(studded?.boundingBox);
  expect(studless.boundingSphere).toEqual(studded?.boundingSphere);
  expect(studless.index?.count).toBe(0);
});

const TWO_TRIANGLES = Float32Array.of(-40, 0, -20, 40, 0, 20, 0, 8, 0, 40, 0, 20);
const TRANSLUCENT = 128;

it("knows how many of its corners belong to the part and not to its studs, in its own colour and in fixed ones", () => {
  const asset = part(TWO_TRIANGLES);
  const groups = [
    { ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2, 1, 2, 3) },
    { ldrawColor: FIXED_COLOR, indices: Uint32Array.of(0, 1, 2) },
  ];
  const mesh = { ...asset.mesh, groups };
  const body = studdedBodyGeometry({ ...asset, mesh }, [STUD]);
  const fixed = fixedColorGeometries(
    mesh,
    () => undefined,
    () => TRANSLUCENT,
    { studs: asset, primitives: [STUD] },
  );

  const drawn = [body, ...fixed.map(({ geometry }) => geometry)];
  expect(
    drawn.map(
      (geometry) => geometry && { part: bodyCornersOf(geometry), all: geometry.index?.count },
    ),
  ).toEqual([
    { part: 6, all: 12 },
    { part: 3, all: 6 },
  ]);
});
