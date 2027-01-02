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
import { bodyCornersOf } from "./body-corners.ts";
import { ChunkGroup } from "./chunk-culling.ts";
import { edgeIdOfInstance } from "./edge-ids.ts";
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
const CORNER_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const UNUSED = -1;

export interface RowShape {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly vertices: Uint32Array;
  readonly corners: Uint32Array;
  readonly bodyVertices: number;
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
  const bodyCorners = bodyCornersOf(geometry);
  let used = 0;
  let bodyVertices = 0;
  for (let c = 0; c < corners.length; c++) {
    if (c === bodyCorners) bodyVertices = used;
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
    bodyVertices: bodyVertices || used,
    fixedColors: fixedColorsOf(geometry, drawn),
  };
}

export interface LevelRow {
  readonly mesh: ColorIndexedMesh;
  readonly geometry: BufferGeometry;
  readonly start: number;
  readonly count: number;
  readonly edgeId: number;
}

function rowsMatch(a: LevelRow, b: LevelRow): boolean {
  return (
    a.geometry === b.geometry &&
    a.start === b.start &&
    a.count === b.count &&
    a.edgeId === b.edgeId &&
    (a.mesh.transparentOrder === null) === (b.mesh.transparentOrder === null)
  );
}

export function drawTheSame(
  rows: ReadonlyArray<LevelRow>,
  others: ReadonlyArray<LevelRow>,
): boolean {
  if (rows.length !== others.length) return false;
  for (const [i, row] of rows.entries()) {
    const other = others[i];
    if (!other || !rowsMatch(row, other)) return false;
  }
  return true;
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

  mergedBytes(row: Pick<LevelRow, "geometry" | "count">): number {
    const { vertices, corners } = this.of(row.geometry);
    return row.count * (vertices.length * VERTEX_BYTES + corners.length * CORNER_BYTES);
  }
}

export class MergedVertices {
  readonly positions: Float32Array<ArrayBuffer>;
  readonly normals: Float32Array<ArrayBuffer>;
  readonly colorAndEdge: Uint32Array<ArrayBuffer>;
  readonly indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
  readonly box = new Box3();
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
    const { min, max } = this.box;
    for (let v = 0; v < vertices.length; v++) {
      const s = (vertices[v] ?? 0) * VECTOR_FLOATS;
      const x = from[s] ?? 0;
      const y = from[s + 1] ?? 0;
      const z = from[s + 2] ?? 0;
      const p = (first + v) * VECTOR_FLOATS;
      const px = xx * x + yx * y + zx * z + tx;
      const py = xy * x + yy * y + zy * z + ty;
      const pz = xz * x + yz * y + zz * z + tz;
      positions[p] = px;
      positions[p + 1] = py;
      positions[p + 2] = pz;
      min.x = Math.min(min.x, px);
      min.y = Math.min(min.y, py);
      min.z = Math.min(min.z, pz);
      max.x = Math.max(max.x, px);
      max.y = Math.max(max.y, py);
      max.z = Math.max(max.z, pz);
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

  get vertices(): number {
    return this.vertex;
  }

  get bytes(): number {
    const { positions, normals, colorAndEdge, indices } = this;
    return positions.byteLength + normals.byteLength + colorAndEdge.byteLength + indices.byteLength;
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

export function dropUploadedArraysAfterDrawing(mesh: Mesh, keepsIndex: boolean): void {
  mesh.frustumCulled = false;
  mesh.onAfterRender = (_renderer, scene: Scene): void => {
    if (scene.overrideMaterial !== null) return;
    const { geometry } = mesh;
    for (const attribute of Object.values(geometry.attributes)) {
      if (attribute instanceof BufferAttribute) attribute.array = attribute.array.slice(0, 0);
    }
    if (!keepsIndex && geometry.index) geometry.index.array = geometry.index.array.slice(0, 0);
    mesh.frustumCulled = true;
    mesh.onAfterRender = Mesh.prototype.onAfterRender;
    if (mesh.parent instanceof ChunkGroup) mesh.parent.drawUndrawnWhereverItIs();
  };
}

function sphereRowsSortBy(rows: ReadonlyArray<LevelRow>): Sphere {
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
  readonly rows: ReadonlyArray<LevelRow>;
  readonly corners: number;
  readonly sortsBy: Sphere;
}

function spanOf(rows: ReadonlyArray<LevelRow>, shapes: RowShapes): MergedSpan {
  let corners = 0;
  for (const row of rows) corners += row.count * shapes.of(row.geometry).corners.length;
  return { rows, corners, sortsBy: sphereRowsSortBy(rows) };
}

class RowToMerge {
  readonly count: number;
  readonly matrices: ArrayLike<number>;
  private readonly colors: ArrayLike<number>;
  private readonly edgeId: number;

  constructor(
    { mesh, count, edgeId }: LevelRow,
    readonly shape: RowShape,
  ) {
    this.count = count;
    this.matrices = mesh.instanceMatrix.array;
    this.colors = mesh.instanceColorIndex.array;
    this.edgeId = edgeId;
  }

  addTo(merged: MergedVertices, instance: number): void {
    const edgeId = edgeIdOfInstance(this.edgeId, instance);
    merged.add(this.shape, this.matrices, instance, this.colors[instance] ?? 0, edgeId);
  }
}

export interface LeftOutRows {
  readonly tier: number;
  readonly bytes: number;
  readonly biggestRowBytes: number;
}

export class RowMerge {
  readonly bytes: number;
  private readonly far: MergedSpan;
  private readonly whole: MergedSpan;
  private readonly rows: ReadonlyArray<RowToMerge>;
  private readonly merged: MergedVertices;
  private row = 0;
  private instance = 0;

  constructor(
    readonly tier: number,
    farRows: ReadonlyArray<LevelRow>,
    nearerRows: ReadonlyArray<LevelRow>,
    readonly leftOut: LeftOutRows | null,
    shapes: RowShapes,
  ) {
    const rows = [...farRows, ...nearerRows];
    this.far = spanOf(farRows, shapes);
    this.whole = spanOf(rows, shapes);
    this.rows = rows.map((row) => new RowToMerge(row, shapes.of(row.geometry)));
    let vertices = 0;
    for (const { count, shape } of this.rows) vertices += count * shape.vertices.length;
    this.merged = new MergedVertices(vertices, this.whole.corners);
    this.bytes = this.merged.bytes;
  }

  advance(until: number): boolean {
    for (let row = this.rows[this.row]; row; row = this.rows[this.row]) {
      while (this.instance < row.count) {
        row.addTo(this.merged, this.instance++);
        if (performance.now() >= until) return false;
      }
      this.instance = 0;
      this.row++;
    }
    return true;
  }

  finish(material: Material, spare: MergedRows[]): MergedRows {
    for (let i = spare.length - 1; i >= 0; i--) {
      const kept = spare[i];
      if (kept?.fits(this.merged, material)) {
        spare.splice(i, 1);
        kept.reuse(this.tier, this.far, this.whole, this.merged);
        return kept;
      }
    }
    return new MergedRows(this.tier, this.far, this.whole, this.merged, material);
  }
}

function refill(
  attribute: BufferAttribute | InterleavedBufferAttribute | null | undefined,
  array: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
): void {
  if (!(attribute instanceof BufferAttribute))
    throw new Error("merged geometry has no such attribute");
  attribute.array = array;
  attribute.needsUpdate = true;
}

function sameLayout(
  attribute: BufferAttribute | InterleavedBufferAttribute | null | undefined,
  array: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
): boolean {
  return (
    attribute instanceof BufferAttribute &&
    attribute.count * attribute.itemSize === array.length &&
    attribute.array.constructor === array.constructor
  );
}

export class MergedRows {
  readonly mesh: MergedMesh;
  readonly bytes: number;
  private shown: MergedSpan | null = null;

  constructor(
    public tier: number,
    private far: MergedSpan,
    private whole: MergedSpan,
    merged: MergedVertices,
    material: Material,
  ) {
    const geometry = merged.geometry();
    this.bytes = merged.bytes;
    this.mesh = new MergedMesh(geometry, material, merged.box.getBoundingSphere(new Sphere()));
    this.mesh.renderOrder = whole.rows[0]?.mesh.renderOrder ?? PART_RENDER_ORDER;
    dropUploadedArraysAfterDrawing(this.mesh, false);
  }

  fits(merged: MergedVertices, material: Material): boolean {
    const { geometry } = this.mesh;
    return (
      this.mesh.material === material &&
      this.bytes === merged.bytes &&
      sameLayout(geometry.getAttribute("position"), merged.positions) &&
      sameLayout(geometry.getAttribute("normal"), merged.normals) &&
      sameLayout(geometry.getAttribute(MERGED_COLOR_AND_EDGE), merged.colorAndEdge) &&
      sameLayout(geometry.index, merged.indices)
    );
  }

  reuse(tier: number, far: MergedSpan, whole: MergedSpan, merged: MergedVertices): void {
    this.tier = tier;
    this.far = far;
    this.whole = whole;
    const { geometry } = this.mesh;
    refill(geometry.getAttribute("position"), merged.positions);
    refill(geometry.getAttribute("normal"), merged.normals);
    refill(geometry.getAttribute(MERGED_COLOR_AND_EDGE), merged.colorAndEdge);
    refill(geometry.index, merged.indices);
    merged.box.getBoundingSphere(this.mesh.boundingSphere);
    this.mesh.renderOrder = whole.rows[0]?.mesh.renderOrder ?? PART_RENDER_ORDER;
    dropUploadedArraysAfterDrawing(this.mesh, false);
  }

  show(onlyFarRows: boolean): void {
    const span = onlyFarRows ? this.far : this.whole;
    this.shown = span;
    this.mesh.geometry.setDrawRange(0, span.corners);
    this.mesh.geometry.boundingSphere = span.sortsBy;
    this.mesh.visible = span.corners > 0;
    for (const { mesh } of span.rows) mesh.visible = false;
  }

  hide(): void {
    this.shown = null;
    this.mesh.visible = false;
  }

  drawFor(rebuilt: ReadonlyArray<LevelRow>): void {
    const rows = this.whole.rows.map((row) => {
      const same = rebuilt.find((candidate) => rowsMatch(candidate, row));
      if (!same) throw new Error("a merged row is missing from its rebuilt chunk");
      return same;
    });
    this.far = { ...this.far, rows: rows.slice(0, this.far.rows.length) };
    this.whole = { ...this.whole, rows };
  }

  restoreRows(): void {
    if (this.shown) for (const { mesh } of this.shown.rows) mesh.visible = true;
    this.hide();
  }

  giveBack(): void {
    this.restoreRows();
    this.dispose();
  }

  dispose(): void {
    this.hide();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
