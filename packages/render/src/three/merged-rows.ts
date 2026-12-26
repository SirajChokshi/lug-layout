import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Mesh,
  type InterleavedBufferAttribute,
  Sphere,
  type Material,
  type Scene,
} from "three/webgpu";
import { edgeIdOf, edgeIdOfInstance } from "./edge-ids.ts";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import {
  MERGED_COLOR_AND_EDGE,
  packedFixedColor,
  type ColorIndexedMesh,
} from "./plastic-materials.ts";
import { PART_RENDER_ORDER } from "./render-orders.ts";

const VECTOR_FLOATS = 3;
const COLOR_AND_EDGE_UINTS = 2;
const MOST_SHORT_INDEXED_VERTICES = 65_535;
const VERTEX_BYTES =
  2 * VECTOR_FLOATS * Float32Array.BYTES_PER_ELEMENT +
  COLOR_AND_EDGE_UINTS * Uint32Array.BYTES_PER_ELEMENT;
const UNUSED = -1;

interface RowShape {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly vertices: Uint32Array;
  readonly corners: Uint32Array;
  readonly fixedColors: Uint32Array | null;
}

function fixedColorsOf(geometry: BufferGeometry, vertices: Uint32Array): Uint32Array | null {
  if (!geometry.hasAttribute("color")) return null;
  const linear = geometry.getAttribute("color");
  const color = new Color();
  return vertices.map((vertex) => packedFixedColor(color.fromBufferAttribute(linear, vertex)));
}

function drawnShapeOf(geometry: BufferGeometry): RowShape {
  const index = geometry.index;
  if (!index) throw new Error("only an indexed geometry can be merged");
  const position = geometry.getAttribute("position");
  const vertexOf = new Int32Array(position.count).fill(UNUSED);
  const vertices = new Uint32Array(Math.min(index.count, position.count));
  const corners = new Uint32Array(index.count);
  let used = 0;
  for (let c = 0; c < corners.length; c++) {
    const source = index.getX(c);
    if (vertexOf[source] === UNUSED) {
      vertexOf[source] = used;
      vertices[used++] = source;
    }
    corners[c] = vertexOf[source] ?? 0;
  }
  const drawn = vertices.slice(0, used);
  return {
    positions: position.array,
    normals: geometry.getAttribute("normal").array,
    vertices: drawn,
    corners,
    fixedColors: fixedColorsOf(geometry, drawn),
  };
}

export class RowShapes {
  private readonly shapes = new WeakMap<BufferGeometry, RowShape>();

  of(geometry: BufferGeometry): RowShape {
    let shape = this.shapes.get(geometry);
    if (!shape) {
      shape = drawnShapeOf(geometry);
      this.shapes.set(geometry, shape);
    }
    return shape;
  }

  mergedBytes(row: ColorIndexedMesh): number {
    const { vertices, corners } = this.of(row.geometry);
    const cornerBytes = corners.length * Uint32Array.BYTES_PER_ELEMENT;
    return row.count * (vertices.length * VERTEX_BYTES + cornerBytes);
  }
}

class MergedVertices {
  readonly positions: Float32Array<ArrayBuffer>;
  readonly normals: Float32Array<ArrayBuffer>;
  readonly colorAndEdge: Uint32Array<ArrayBuffer>;
  readonly indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
  private vertex = 0;
  private corner = 0;

  constructor(vertices: number, corners: number) {
    this.positions = new Float32Array(vertices * VECTOR_FLOATS);
    this.normals = new Float32Array(vertices * VECTOR_FLOATS);
    this.colorAndEdge = new Uint32Array(vertices * COLOR_AND_EDGE_UINTS);
    this.indices =
      vertices > MOST_SHORT_INDEXED_VERTICES ? new Uint32Array(corners) : new Uint16Array(corners);
  }

  add(
    shape: RowShape,
    matrices: ArrayLike<number>,
    instance: number,
    color: number,
    edgeId: number,
  ): void {
    const o = instance * MATRIX4_FLOATS;
    const xx = matrices[o] ?? 0;
    const xy = matrices[o + 1] ?? 0;
    const xz = matrices[o + 2] ?? 0;
    const yx = matrices[o + 4] ?? 0;
    const yy = matrices[o + 5] ?? 0;
    const yz = matrices[o + 6] ?? 0;
    const zx = matrices[o + 8] ?? 0;
    const zy = matrices[o + 9] ?? 0;
    const zz = matrices[o + 10] ?? 0;
    const tx = matrices[o + 12] ?? 0;
    const ty = matrices[o + 13] ?? 0;
    const tz = matrices[o + 14] ?? 0;
    const nxx = yy * zz - yz * zy;
    const nxy = yz * zx - yx * zz;
    const nxz = yx * zy - yy * zx;
    const facing = Math.sign(xx * nxx + xy * nxy + xz * nxz);
    const nyx = zy * xz - zz * xy;
    const nyy = zz * xx - zx * xz;
    const nyz = zx * xy - zy * xx;
    const nzx = xy * yz - xz * yy;
    const nzy = xz * yx - xx * yz;
    const nzz = xx * yy - xy * yx;
    const { positions, normals, colorAndEdge, indices } = this;
    const from = shape.positions;
    const fromNormals = shape.normals;
    const { vertices, corners, fixedColors } = shape;
    const first = this.vertex;
    for (let v = 0; v < vertices.length; v++) {
      const s = (vertices[v] ?? 0) * VECTOR_FLOATS;
      const x = from[s] ?? 0;
      const y = from[s + 1] ?? 0;
      const z = from[s + 2] ?? 0;
      const p = (first + v) * VECTOR_FLOATS;
      positions[p] = xx * x + yx * y + zx * z + tx;
      positions[p + 1] = xy * x + yy * y + zy * z + ty;
      positions[p + 2] = xz * x + yz * y + zz * z + tz;
      const a = fromNormals[s] ?? 0;
      const b = fromNormals[s + 1] ?? 0;
      const c = fromNormals[s + 2] ?? 0;
      const nx = nxx * a + nyx * b + nzx * c;
      const ny = nxy * a + nyy * b + nzy * c;
      const nz = nxz * a + nyz * b + nzz * c;
      const scale = facing / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      normals[p] = nx * scale;
      normals[p + 1] = ny * scale;
      normals[p + 2] = nz * scale;
      const e = (first + v) * COLOR_AND_EDGE_UINTS;
      colorAndEdge[e] = fixedColors ? (fixedColors[v] ?? 0) : color;
      colorAndEdge[e + 1] = edgeId;
    }
    const firstCorner = this.corner;
    for (let c = 0; c < corners.length; c++) {
      indices[firstCorner + c] = first + (corners[c] ?? 0);
    }
    this.vertex = first + vertices.length;
    this.corner = firstCorner + corners.length;
  }

  geometry(): BufferGeometry {
    const result = new BufferGeometry();
    result.setAttribute("position", new BufferAttribute(this.positions, VECTOR_FLOATS));
    result.setAttribute("normal", new BufferAttribute(this.normals, VECTOR_FLOATS));
    result.setAttribute(
      MERGED_COLOR_AND_EDGE,
      new BufferAttribute(this.colorAndEdge, COLOR_AND_EDGE_UINTS),
    );
    result.setIndex(new BufferAttribute(this.indices, 1));
    return result;
  }
}

function bytesIn(geometry: BufferGeometry): number {
  let bytes = geometry.index?.array.byteLength ?? 0;
  for (const attribute of Object.values(geometry.attributes)) bytes += attribute.array.byteLength;
  return bytes;
}

function dropUploadedArrays(geometry: BufferGeometry): void {
  for (const attribute of [geometry.index, ...Object.values(geometry.attributes)]) {
    if (attribute instanceof BufferAttribute) attribute.array = attribute.array.slice(0, 0);
  }
}

function sphereRowsSortBy(rows: ReadonlyArray<ColorIndexedMesh>): Sphere {
  const sphere = new Sphere();
  for (const { geometry } of rows) {
    if (geometry.boundingSphere) sphere.center.add(geometry.boundingSphere.center);
  }
  sphere.center.divideScalar(rows.length);
  return sphere;
}

class MergedMesh extends Mesh {
  override castShadow = true;
  override receiveShadow = true;

  constructor(
    geometry: BufferGeometry,
    material: Material,
    readonly boundingSphere: Sphere,
  ) {
    super(geometry, material);
  }
}

interface MergedSpan {
  readonly rows: ReadonlyArray<ColorIndexedMesh>;
  readonly corners: number;
  readonly sortsBy: Sphere;
}

function spanOf(rows: ReadonlyArray<ColorIndexedMesh>, shapes: RowShapes): MergedSpan {
  let corners = 0;
  for (const row of rows) corners += row.count * shapes.of(row.geometry).corners.length;
  return { rows, corners, sortsBy: sphereRowsSortBy(rows) };
}

function refill(
  target: BufferAttribute | InterleavedBufferAttribute | null | undefined,
  source: BufferAttribute | InterleavedBufferAttribute | null | undefined,
): void {
  if (!(target instanceof BufferAttribute) || !(source instanceof BufferAttribute))
    throw new Error("merged geometry has no such attribute");
  target.array = source.array;
  target.needsUpdate = true;
}

function sameLayout(
  a: BufferAttribute | InterleavedBufferAttribute | null | undefined,
  b: BufferAttribute | InterleavedBufferAttribute | null | undefined,
): boolean {
  return (
    a instanceof BufferAttribute &&
    b instanceof BufferAttribute &&
    a.count === b.count &&
    a.itemSize === b.itemSize &&
    a.array.constructor === b.array.constructor
  );
}

export class MergedRows {
  readonly mesh: MergedMesh;
  readonly bytes: number;
  private far: MergedSpan;
  private whole: MergedSpan;
  private shown: MergedSpan | null = null;

  constructor(
    public tier: number,
    farRows: ReadonlyArray<ColorIndexedMesh>,
    nearerRows: ReadonlyArray<ColorIndexedMesh>,
    shapes: RowShapes,
    material: Material,
  ) {
    const rows = [...farRows, ...nearerRows];
    this.far = spanOf(farRows, shapes);
    this.whole = spanOf(rows, shapes);
    let vertices = 0;
    for (const row of rows) vertices += row.count * shapes.of(row.geometry).vertices.length;
    const merged = new MergedVertices(vertices, this.whole.corners);
    for (const row of rows) {
      const shape = shapes.of(row.geometry);
      const matrices = row.instanceMatrix.array;
      const colors = row.instanceColorIndex.array;
      const edgeId = edgeIdOf(row);
      for (let i = 0; i < row.count; i++) {
        merged.add(shape, matrices, i, colors[i] ?? 0, edgeIdOfInstance(edgeId, i));
      }
    }
    const geometry = merged.geometry();
    this.bytes = bytesIn(geometry);
    const around = new Box3().setFromArray(merged.positions).getBoundingSphere(new Sphere());
    this.mesh = new MergedMesh(geometry, material, around);
    this.mesh.renderOrder = rows[0]?.renderOrder ?? PART_RENDER_ORDER;
    this.dropArraysAfterDrawing();
  }

  private dropArraysAfterDrawing(): void {
    const geometry = this.mesh.geometry;
    this.mesh.onAfterRender = (_renderer, scene: Scene): void => {
      if (scene.overrideMaterial !== null) return;
      dropUploadedArrays(geometry);
      this.mesh.onAfterRender = Mesh.prototype.onAfterRender;
    };
  }

  reuseFrom(spare: MergedRows[]): MergedRows {
    const source = this.mesh.geometry;
    for (let i = spare.length - 1; i >= 0; i--) {
      const kept = spare[i];
      if (!kept) continue;
      const target = kept.mesh.geometry;
      if (
        kept.mesh.material !== this.mesh.material ||
        kept.bytes !== this.bytes ||
        !sameLayout(target.getAttribute("position"), source.getAttribute("position")) ||
        !sameLayout(target.getAttribute("normal"), source.getAttribute("normal")) ||
        !sameLayout(
          target.getAttribute(MERGED_COLOR_AND_EDGE),
          source.getAttribute(MERGED_COLOR_AND_EDGE),
        ) ||
        !sameLayout(target.index, source.index)
      )
        continue;
      spare.splice(i, 1);
      kept.tier = this.tier;
      kept.far = this.far;
      kept.whole = this.whole;
      for (const name of ["position", "normal", MERGED_COLOR_AND_EDGE]) {
        refill(target.getAttribute(name), source.getAttribute(name));
      }
      refill(target.index, source.index);
      kept.mesh.boundingSphere.copy(this.mesh.boundingSphere);
      kept.mesh.renderOrder = this.mesh.renderOrder;
      kept.dropArraysAfterDrawing();
      return kept;
    }
    return this;
  }

  show(onlyFarRows: boolean): void {
    const span = onlyFarRows ? this.far : this.whole;
    this.shown = span;
    this.mesh.geometry.setDrawRange(0, span.corners);
    this.mesh.geometry.boundingSphere = span.sortsBy;
    this.mesh.visible = span.corners > 0;
    for (const row of span.rows) row.visible = false;
  }

  hide(): void {
    this.shown = null;
    this.mesh.visible = false;
  }

  restoreRows(): void {
    if (this.shown) for (const row of this.shown.rows) row.visible = true;
    this.hide();
  }

  giveBack(): void {
    this.restoreRows();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
