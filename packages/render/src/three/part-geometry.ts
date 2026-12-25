import {
  INHERIT_COLOR,
  type MeshArrays,
  type PartAsset,
  type PartMesh,
  type PartShapeAsset,
} from "@brr/catalog";
import { BufferAttribute, BufferGeometry } from "three/webgpu";
import { COLOR_CHANNELS, INSTANCE_MATRIX_FLOATS } from "../scene-backend.ts";
import { OPAQUE_ALPHA } from "./plastic-materials.ts";

export type LinearColorLookup = (ldrawColor: number, out: Float32Array) => void;

function geometry(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  colors?: Float32Array,
): BufferGeometry {
  const result = new BufferGeometry();
  result.setAttribute("position", new BufferAttribute(positions, 3));
  result.setAttribute("normal", new BufferAttribute(normals, 3));
  if (colors) result.setAttribute("color", new BufferAttribute(colors, COLOR_CHANNELS));
  result.setIndex(new BufferAttribute(indices, 1));
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

function emptyGeometryAround(positions: Float32Array): BufferGeometry {
  const bounds = new BufferGeometry();
  bounds.setAttribute("position", new BufferAttribute(positions, 3));
  bounds.computeBoundingBox();
  bounds.computeBoundingSphere();
  const empty = geometry(new Float32Array(0), new Float32Array(0), new Uint32Array(0));
  empty.boundingBox = bounds.boundingBox;
  empty.boundingSphere = bounds.boundingSphere;
  return empty;
}

export function primitiveGeometry(mesh: MeshArrays): BufferGeometry {
  return geometry(mesh.positions, mesh.normals, mesh.indices);
}

export function inheritBodyGeometry(part: PartAsset): BufferGeometry | undefined {
  const group = part.mesh.groups.find((g) => g.ldrawColor === INHERIT_COLOR);
  return group ? geometry(part.mesh.positions, part.mesh.normals, group.indices) : undefined;
}

type PartStuds = Pick<PartShapeAsset, "studPrimitiveIndex" | "studColors" | "studMatrices">;

function studMatrix(studs: PartStuds, stud: number): Float32Array {
  return studs.studMatrices.subarray(
    stud * INSTANCE_MATRIX_FLOATS,
    (stud + 1) * INSTANCE_MATRIX_FLOATS,
  );
}

function placedStud(primitive: MeshArrays, studs: PartStuds, stud: number): MeshArrays {
  const matrix = studMatrix(studs, stud);
  const [xx = 0, xy = 0, xz = 0, , yx = 0, yy = 0, yz = 0, , zx = 0, zy = 0, zz = 0] = matrix;
  const cofactors = [
    yy * zz - yz * zy,
    yz * zx - yx * zz,
    yx * zy - yy * zx,
    xz * zy - xy * zz,
    xx * zz - xz * zx,
    xy * zx - xx * zy,
    xy * yz - xz * yy,
    xz * yx - xx * yz,
    xx * yy - xy * yx,
  ];
  const determinant =
    xx * (cofactors[0] ?? 0) + xy * (cofactors[1] ?? 0) + xz * (cofactors[2] ?? 0);
  const vertices = primitive.positions.length / 3;
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  placeStudPositions(primitive, matrix, positions, 0);
  for (let v = 0; v < vertices; v++) {
    const a = primitive.normals[v * 3] ?? 0;
    const b = primitive.normals[v * 3 + 1] ?? 0;
    const c = primitive.normals[v * 3 + 2] ?? 0;
    const nx = (cofactors[0] ?? 0) * a + (cofactors[1] ?? 0) * b + (cofactors[2] ?? 0) * c;
    const ny = (cofactors[3] ?? 0) * a + (cofactors[4] ?? 0) * b + (cofactors[5] ?? 0) * c;
    const nz = (cofactors[6] ?? 0) * a + (cofactors[7] ?? 0) * b + (cofactors[8] ?? 0) * c;
    const scale = Math.sign(determinant) / (Math.hypot(nx, ny, nz) || 1);
    normals[v * 3] = nx * scale;
    normals[v * 3 + 1] = ny * scale;
    normals[v * 3 + 2] = nz * scale;
  }
  const indices = Uint32Array.from(primitive.indices);
  if (determinant < 0) {
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const second = indices[t + 1] ?? 0;
      indices[t + 1] = indices[t + 2] ?? 0;
      indices[t + 2] = second;
    }
  }
  return { positions, normals, indices };
}

function placedStuds(
  studs: PartStuds,
  primitives: ReadonlyArray<MeshArrays>,
  drawsStud: (color: number) => boolean,
): MeshArrays[] {
  const placed: MeshArrays[] = [];
  for (let s = 0; s < studs.studPrimitiveIndex.length; s++) {
    const primitive = primitives[studs.studPrimitiveIndex[s] ?? 0];
    if (primitive && drawsStud(studs.studColors[s] ?? INHERIT_COLOR)) {
      placed.push(placedStud(primitive, studs, s));
    }
  }
  return placed;
}

function placeStudPositions(
  primitive: MeshArrays,
  matrix: Float32Array,
  out: Float32Array,
  offset: number,
): void {
  const [
    xx = 0,
    xy = 0,
    xz = 0,
    tx = 0,
    yx = 0,
    yy = 0,
    yz = 0,
    ty = 0,
    zx = 0,
    zy = 0,
    zz = 0,
    tz = 0,
  ] = matrix;
  for (let v = 0; v < primitive.positions.length; v += 3) {
    const x = primitive.positions[v] ?? 0;
    const y = primitive.positions[v + 1] ?? 0;
    const z = primitive.positions[v + 2] ?? 0;
    out[offset + v] = xx * x + xy * y + xz * z + tx;
    out[offset + v + 1] = yx * x + yy * y + yz * z + ty;
    out[offset + v + 2] = zx * x + zy * y + zz * z + tz;
  }
}

export function studlessBodyGeometry(
  part: PartAsset,
  studPrimitives: ReadonlyArray<MeshArrays>,
): BufferGeometry {
  const studs = Array.from(part.studPrimitiveIndex, (primitive, stud) => ({
    primitive: studPrimitives[primitive],
    stud,
  })).flatMap(({ primitive, stud }) =>
    primitive && (part.studColors[stud] ?? INHERIT_COLOR) === INHERIT_COLOR
      ? [{ primitive, stud }]
      : [],
  );
  const floats = studs.reduce(
    (total, { primitive }) => total + primitive.positions.length,
    part.mesh.positions.length,
  );
  const positions = new Float32Array(floats);
  positions.set(part.mesh.positions);
  let offset = part.mesh.positions.length;
  for (const { primitive, stud } of studs) {
    placeStudPositions(primitive, studMatrix(part, stud), positions, offset);
    offset += primitive.positions.length;
  }
  return emptyGeometryAround(positions);
}

export function hasStuddedBody(
  part: PartAsset,
  studPrimitives: ReadonlyArray<MeshArrays>,
): boolean {
  if (part.mesh.groups.some((g) => g.ldrawColor === INHERIT_COLOR)) return true;
  for (let s = 0; s < part.studPrimitiveIndex.length; s++) {
    if (
      studPrimitives[part.studPrimitiveIndex[s] ?? 0] &&
      (part.studColors[s] ?? INHERIT_COLOR) === INHERIT_COLOR
    ) {
      return true;
    }
  }
  return false;
}

export function studdedBodyGeometry(
  part: PartAsset,
  studPrimitives: ReadonlyArray<MeshArrays>,
): BufferGeometry | undefined {
  const body = part.mesh.groups.find((g) => g.ldrawColor === INHERIT_COLOR);
  const studs = placedStuds(part, studPrimitives, (color) => color === INHERIT_COLOR);
  if (!body && studs.length === 0) return undefined;
  const pieces: MeshArrays[] = [
    {
      positions: part.mesh.positions,
      normals: part.mesh.normals,
      indices: body?.indices ?? new Uint32Array(0),
    },
    ...studs,
  ];
  let vertices = 0;
  let indexCount = 0;
  for (const piece of pieces) {
    vertices += piece.positions.length / 3;
    indexCount += piece.indices.length;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  let vertex = 0;
  let index = 0;
  for (const piece of pieces) {
    positions.set(piece.positions, vertex * 3);
    normals.set(piece.normals, vertex * 3);
    for (let i = 0; i < piece.indices.length; i++) {
      indices[index++] = (piece.indices[i] ?? 0) + vertex;
    }
    vertex += piece.positions.length / 3;
  }
  return geometry(positions, normals, indices);
}

class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  addIndexed(
    positions: Float32Array,
    normals: Float32Array,
    indices: Uint32Array,
    color: Float32Array,
  ): void {
    const remap = new Map<number, number>();
    for (let i = 0; i < indices.length; i++) {
      const source = indices[i] ?? 0;
      let target = remap.get(source);
      if (target === undefined) {
        target = this.positions.length / 3;
        remap.set(source, target);
        this.positions.push(
          positions[source * 3] ?? 0,
          positions[source * 3 + 1] ?? 0,
          positions[source * 3 + 2] ?? 0,
        );
        this.normals.push(
          normals[source * 3] ?? 0,
          normals[source * 3 + 1] ?? 0,
          normals[source * 3 + 2] ?? 0,
        );
        this.colors.push(color[0] ?? 0, color[1] ?? 0, color[2] ?? 0);
      }
      this.indices.push(target);
    }
  }

  build(): BufferGeometry | undefined {
    if (this.indices.length === 0) return undefined;
    return geometry(
      Float32Array.from(this.positions),
      Float32Array.from(this.normals),
      Uint32Array.from(this.indices),
      Float32Array.from(this.colors),
    );
  }
}

export interface FixedColorGeometry {
  readonly alpha: number;
  readonly geometry: BufferGeometry;
}

export interface TranslucentStuds {
  readonly studs: PartStuds;
  readonly primitives: ReadonlyArray<MeshArrays>;
}

export function fixedColorGeometries(
  mesh: PartMesh,
  linearColor: LinearColorLookup,
  alphaOf: (ldrawColor: number) => number,
  translucentStuds?: TranslucentStuds,
): ReadonlyArray<FixedColorGeometry> {
  const builders = new Map<number, MeshBuilder>();
  const color = new Float32Array(COLOR_CHANNELS);
  const builderFor = (ldrawColor: number): MeshBuilder => {
    const alpha = alphaOf(ldrawColor);
    let builder = builders.get(alpha);
    if (!builder) {
      builder = new MeshBuilder();
      builders.set(alpha, builder);
    }
    linearColor(ldrawColor, color);
    return builder;
  };
  for (const group of mesh.groups) {
    if (group.ldrawColor === INHERIT_COLOR) continue;
    builderFor(group.ldrawColor).addIndexed(mesh.positions, mesh.normals, group.indices, color);
  }
  if (translucentStuds) {
    const { studs, primitives } = translucentStuds;
    for (let s = 0; s < studs.studPrimitiveIndex.length; s++) {
      const stud = studs.studColors[s] ?? INHERIT_COLOR;
      const primitive = primitives[studs.studPrimitiveIndex[s] ?? 0];
      if (stud === INHERIT_COLOR || !primitive || alphaOf(stud) === OPAQUE_ALPHA) continue;
      const placed = placedStud(primitive, studs, s);
      builderFor(stud).addIndexed(placed.positions, placed.normals, placed.indices, color);
    }
  }
  const result: FixedColorGeometry[] = [];
  for (const [alpha, builder] of builders) {
    const built = builder.build();
    if (built) result.push({ alpha, geometry: built });
  }
  return result;
}
