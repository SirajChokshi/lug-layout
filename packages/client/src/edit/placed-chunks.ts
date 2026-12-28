import { AIM_X, AIM_Z, bakedAim, EMPTY_COLUMN, NO_BAKED_AIM } from "@brr/catalog";
import {
  BOX_MAX_X,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Z,
  BOX_STRIDE,
  FACT_STRIDE,
  NO_MEETINGS,
  NOTHING_BESIDE,
  LayerTable,
  NO_STUD,
  cellChunkKey,
  clearFacts,
  type AppliedEdit,
  type CarriedTrack,
  type PlacementHandle,
  type PlacementRef,
  type PlanShape,
  type TrackOutline,
} from "@brr/domain";
import {
  CHUNK_LDU,
  CHUNK_STUDS,
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  assertChunkInRange,
  chunkKey,
  chunkOf,
  chunkOfAt,
  chunkXOfKey,
  chunkZOfKey,
  isRot90,
  rot90Cos,
  rot90Sin,
} from "@brr/math";
import { studPartsOf } from "../scene/stud-stream.ts";
import {
  INSTANCE_MATRIX_FLOATS,
  STUD_OF_UNOWNED_PART,
  type ChunkInstances,
  type FarModelPlacement,
  type IPlanSceneBackend,
  type ISceneBackend,
  type StudInstances,
  type WorldBox,
} from "@brr/render";
import { CellWindowIndex } from "./cell-window-index.ts";
import { BOX_FLOATS, writeLocalBox, type LocalBox } from "./local-box.ts";
import { partBoxGridOf } from "./part-box-grid.ts";
import { PlanChunks } from "./plan-chunks.ts";
import { BuilderPaint, UNPAINTED_INDEX } from "../contributors/builder-paint.ts";
import { PlanShapes, type LayoutVolumes } from "./plan-shapes.ts";
import { NO_PREBUILT_TABLES, type PrebuiltSource } from "../layout/model-tables.ts";
import { PlaceableCopies } from "./placeable-copies.ts";
import type { TopsListener } from "../layout/road-index.ts";
import {
  FOOTPRINT_ANTI_STUD,
  FOOTPRINT_FLAT,
  FOOTPRINT_NONE,
  restPlaneLdu,
  type Placeable,
} from "./placeable.ts";

const IDENTIFIED_SIXTEENTHS = IDENTIFICATION_ACCEPTED_DEVIATION_LDU * SIXTEENTHS_PER_LDU;

function identifiedEdge(ldu: number): number {
  const sixteenths = ldu * SIXTEENTHS_PER_LDU;
  const whole = Math.round(sixteenths);
  return Math.abs(sixteenths - whole) <= IDENTIFIED_SIXTEENTHS ? whole / SIXTEENTHS_PER_LDU : ldu;
}

export type LevelHold = (bottomLdu: number) => boolean;

export interface PlacedModel {
  readonly viewHidden?: Uint8Array | null;
  readonly id: number;
  readonly order: number;
  readonly placement: PlacementRef;
  readonly handle: PlacementHandle;
  readonly placeable: Placeable;
  readonly box: WorldBox;
  studCellX(stud: number): number;
  studCellZ(stud: number): number;
  studBaseLdu(stud: number): number;
  seatsStudAt(cellX: number, cellZ: number, baseLdu: number): boolean;
  studAt(cellX: number, cellZ: number, baseLdu: number, studs: StudSet): boolean;
  flatTopsAt(baseLdu: number, out: number[]): void;
  readonly shape: PlanShape | null;
  readonly carried: CarriedTrack | null;
  readonly facts: Int32Array;
  meetings: Float64Array;
  beside: Float64Array;
  rayHit(ray: Float64Array, holds?: LevelHold | null): number;
  onLevel(holds: LevelHold): boolean;
  supports(floorLdu: number): boolean;
  bearsOnLevel(topLdu: number, holds: LevelHold, floorLdu: number): boolean;
  seatsOnLevel(
    xLdu: number,
    yLdu: number,
    zLdu: number,
    holds: LevelHold,
    floorLdu: number,
  ): boolean;
  rayHitPart(ray: Float64Array, holds?: LevelHold | null): number;
  rayHitRange(ray: Float64Array, out: Float64Array, holds?: LevelHold | null): void;
  aimedTop(
    ray: Float64Array,
    ground: Float64Array,
    out: Float64Array,
    without?: ReadonlySet<number>,
    holds?: LevelHold | null,
    floorLdu?: number,
  ): boolean;
  worldPartBoxes(): Float64Array;
  meetsInPlan(box: WorldBox): boolean;
}

export interface CarriedTrackParts {
  readonly instances: ReadonlySet<number>;
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly runs?: CarriedTrack["runs"];
}

export type PlanPose = Pick<PlacementHandle, "x" | "z" | "yPlates" | "rot">;

export type CarriedTrackSource = (placeable: Placeable, at: PlanPose) => CarriedTrackParts | null;

export interface PlanFootprint {
  readonly shape: PlanShape | null;
  readonly carried: CarriedTrack | null;
}

export type LayerVisibility = Pick<LayerTable, "isHidden">;

const UNLAYERED = 0;

const NO_CARRIED_TRACK: CarriedTrackSource = () => null;
export const NO_INSTANCES: ReadonlySet<number> = new Set();
const AXES = 3;

const HALF_STUD_LDU = STUD_LDU / 2;
export const NO_PART_HIT = -1;
const THROUGH_SIDE = 0;
export const ON_TOP_FACE = 1;

const rayRange = new Float64Array(2);
const firstBoxHit = new Float64Array(2);
const rayBounds = new Float64Array(BOX_FLOATS);
const PART_MIN_X = 0;
const PART_MIN_Z = 2;
const PART_MAX_X = 3;
const PART_MAX_Y = 4;
const PART_MAX_Z = 5;
const TOP_BOX_FLOATS = 5;

export function topBoxesOf(placeable: Pick<Placeable, "partBoxes" | "restDipLdu">): Float64Array {
  const boxes = placeable.partBoxes;
  const count = boxes.length / BOX_FLOATS;
  const tops = new Float64Array(count * TOP_BOX_FLOATS);
  for (let b = 0, t = 0; b < boxes.length; b += BOX_FLOATS, t += TOP_BOX_FLOATS) {
    tops[t] = boxes[b + PART_MIN_X] ?? 0;
    tops[t + 1] = boxes[b + PART_MIN_Z] ?? 0;
    tops[t + 2] = boxes[b + PART_MAX_X] ?? 0;
    tops[t + 3] = boxes[b + PART_MAX_Z] ?? 0;
    tops[t + 4] = restPlaneLdu(placeable.restDipLdu, boxes[b + PART_MAX_Y] ?? 0);
  }
  return tops;
}

function rayEntersBounds(ray: Float64Array, bounds: Float64Array, range: Float64Array): boolean {
  range[0] = 0;
  range[1] = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < AXES; axis++) {
    const origin = ray[axis] ?? 0;
    const direction = ray[axis + AXES] ?? 0;
    const lo = bounds[axis] ?? 0;
    const hi = bounds[axis + AXES] ?? 0;
    if (direction === 0) {
      if (!(origin >= lo && origin <= hi)) return false;
      continue;
    }
    const t1 = (lo - origin) / direction;
    const t2 = (hi - origin) / direction;
    range[0] = Math.max(range[0] ?? 0, Math.min(t1, t2));
    range[1] = Math.min(range[1] ?? 0, Math.max(t1, t2));
    if (!((range[0] ?? 0) <= (range[1] ?? 0))) return false;
  }
  return true;
}

function rayEntersTopFace(ray: Float64Array, bounds: Float64Array, range: Float64Array): boolean {
  const down = ray[4] ?? 0;
  if (down >= 0) return false;
  const t = ((bounds[4] ?? 0) - (ray[1] ?? 0)) / down;
  if (t < 0) return false;
  const x = (ray[0] ?? 0) + (ray[3] ?? 0) * t;
  const z = (ray[2] ?? 0) + (ray[5] ?? 0) * t;
  if (!(x >= (bounds[0] ?? 0) && x <= (bounds[3] ?? 0))) return false;
  if (!(z >= (bounds[2] ?? 0) && z <= (bounds[5] ?? 0))) return false;
  range[0] = t;
  return true;
}

export function rayBoxDistance(
  ray: Float64Array,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): number {
  rayBounds[0] = minX;
  rayBounds[1] = minY;
  rayBounds[2] = minZ;
  rayBounds[3] = maxX;
  rayBounds[4] = maxY;
  rayBounds[5] = maxZ;
  return rayEntersBounds(ray, rayBounds, rayRange) ? (rayRange[0] ?? 0) : Number.POSITIVE_INFINITY;
}

export function insideRingsAt(rings: ReadonlyArray<Float64Array>, x: number, z: number): boolean {
  let inside = false;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (!ring) continue;
    const points = ring.length / 2;
    for (let i = 0, j = points - 1; i < points; j = i++) {
      const xi = ring[2 * i] ?? 0;
      const zi = ring[2 * i + 1] ?? 0;
      const xj = ring[2 * j] ?? 0;
      const zj = ring[2 * j + 1] ?? 0;
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}

function rayPlaneDistance(ray: Float64Array, y: number): number {
  const down = ray[4] ?? 0;
  if (down >= 0) return Number.POSITIVE_INFINITY;
  const t = (y - (ray[1] ?? 0)) / down;
  return t < 0 ? Number.POSITIVE_INFINITY : t;
}

function raySideDistance(
  ray: Float64Array,
  rings: ReadonlyArray<Float64Array>,
  bottomLdu: number,
  topLdu: number,
): number {
  const ox = ray[0] ?? 0;
  const oy = ray[1] ?? 0;
  const oz = ray[2] ?? 0;
  const dx = ray[3] ?? 0;
  const dy = ray[4] ?? 0;
  const dz = ray[5] ?? 0;
  let nearest = Number.POSITIVE_INFINITY;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (!ring) continue;
    const points = ring.length / 2;
    for (let i = 0, j = points - 1; i < points; j = i++) {
      const xj = ring[2 * j] ?? 0;
      const zj = ring[2 * j + 1] ?? 0;
      const ex = (ring[2 * i] ?? 0) - xj;
      const ez = (ring[2 * i + 1] ?? 0) - zj;
      const denominator = dx * ez - dz * ex;
      if (denominator === 0) continue;
      const t = ((xj - ox) * ez - (zj - oz) * ex) / denominator;
      const along = ((xj - ox) * dz - (zj - oz) * dx) / denominator;
      if (t < 0 || t >= nearest || along < 0 || along > 1) continue;
      const y = oy + dy * t;
      if (y >= bottomLdu && y <= topLdu) nearest = t;
    }
  }
  return nearest;
}

export function rayRingLayerHit(
  ray: Float64Array,
  groundX: number,
  groundZ: number,
  rings: ReadonlyArray<Float64Array>,
  bottomLdu: number,
  topLdu: number,
  out: Float64Array,
  found: boolean,
): boolean {
  if (rings.length === 0 || !(topLdu > bottomLdu)) return false;
  const topT = rayPlaneDistance(ray, topLdu);
  const throughTop =
    topT !== Number.POSITIVE_INFINITY &&
    insideRingsAt(
      rings,
      (ray[0] ?? 0) + (ray[3] ?? 0) * topT,
      (ray[2] ?? 0) + (ray[5] ?? 0) * topT,
    );
  const sideT = insideRingsAt(rings, groundX, groundZ)
    ? raySideDistance(ray, rings, bottomLdu, topLdu)
    : Number.POSITIVE_INFINITY;
  const t = Math.min(throughTop ? topT : Number.POSITIVE_INFINITY, sideT);
  if (t === Number.POSITIVE_INFINITY || (found && t >= (out[0] ?? 0))) return false;
  out[0] = t;
  out[1] = topLdu;
  out[2] = throughTop && t === topT ? ON_TOP_FACE : THROUGH_SIDE;
  return true;
}

const WHOLE_MODEL_CHUNKS = 3;
const FOOTPRINT_FLAG = 1;
const COLUMNS_FLAG = 2;
const BORDER_FLAG = 4;
const ANTI_STUD_FLAG = 8;
const INITIAL_TOUCHED_CAPACITY = 4;
const NOT_TOUCHED = -1;

class TouchedChunks {
  private keys = new Float64Array(INITIAL_TOUCHED_CAPACITY);
  private parts = new Uint32Array(INITIAL_TOUCHED_CAPACITY);
  private studs = new Uint32Array(INITIAL_TOUCHED_CAPACITY);
  private flags = new Uint8Array(INITIAL_TOUCHED_CAPACITY);
  private rows = 0;

  get length(): number {
    return this.rows;
  }

  rowOf(key: number): number {
    for (let row = 0; row < this.rows; row++) {
      if (this.keys[row] === key) return row;
    }
    return NOT_TOUCHED;
  }

  keyAt(row: number): number {
    return this.keys[row] ?? 0;
  }

  partCountAt(row: number): number {
    return this.parts[row] ?? 0;
  }

  studCountAt(row: number): number {
    return this.studs[row] ?? 0;
  }

  contributes(row: number): boolean {
    return this.partCountAt(row) + this.studCountAt(row) > 0;
  }

  hasFootprint(row: number): boolean {
    return ((this.flags[row] ?? 0) & FOOTPRINT_FLAG) !== 0;
  }

  hasColumns(row: number): boolean {
    return ((this.flags[row] ?? 0) & COLUMNS_FLAG) !== 0;
  }

  borders(row: number): boolean {
    return ((this.flags[row] ?? 0) & BORDER_FLAG) !== 0;
  }

  hasAntiStudFootprint(row: number): boolean {
    return ((this.flags[row] ?? 0) & ANTI_STUD_FLAG) !== 0;
  }

  partKeys(): number[] {
    const keys: number[] = [];
    for (let row = 0; row < this.rows; row++) {
      if (this.partCountAt(row) > 0) keys.push(this.keyAt(row));
    }
    return keys;
  }

  addPart(key: number): number {
    const row = this.findOrAddRow(key);
    this.parts[row] = this.partCountAt(row) + 1;
    return row;
  }

  addStud(key: number): number {
    const row = this.findOrAddRow(key);
    this.studs[row] = this.studCountAt(row) + 1;
    return row;
  }

  markFootprint(key: number): void {
    this.setFlag(key, FOOTPRINT_FLAG);
  }

  markColumns(key: number): void {
    this.setFlag(key, COLUMNS_FLAG);
  }

  markBorder(key: number): void {
    this.setFlag(key, BORDER_FLAG);
  }

  markAntiStudFootprint(key: number): void {
    this.setFlag(key, ANTI_STUD_FLAG);
  }

  private setFlag(key: number, flag: number): void {
    const row = this.findOrAddRow(key);
    this.flags[row] = (this.flags[row] ?? 0) | flag;
  }

  private findOrAddRow(key: number): number {
    const row = this.rowOf(key);
    if (row !== NOT_TOUCHED) return row;
    if (this.rows === this.keys.length) this.grow();
    this.keys[this.rows] = key;
    return this.rows++;
  }

  private grow(): void {
    const capacity = this.keys.length * 2;
    const keys = new Float64Array(capacity);
    const parts = new Uint32Array(capacity);
    const studs = new Uint32Array(capacity);
    const flags = new Uint8Array(capacity);
    keys.set(this.keys);
    parts.set(this.parts);
    studs.set(this.studs);
    flags.set(this.flags);
    this.keys = keys;
    this.parts = parts;
    this.studs = studs;
    this.flags = flags;
  }
}

const UINT16_INDICES = 65_536;

class ChunkBucket {
  constructor(
    private readonly order: Uint16Array | Uint32Array | null,
    private readonly start: Uint32Array,
  ) {}

  static of(rowOf: Uint32Array, rows: number): ChunkBucket {
    const start = new Uint32Array(rows + 1);
    for (let i = 0; i < rowOf.length; i++) {
      const row = rowOf[i] ?? 0;
      start[row + 1] = (start[row + 1] ?? 0) + 1;
    }
    let occupied = 0;
    for (let row = 0; row < rows; row++) {
      if ((start[row + 1] ?? 0) > 0) occupied++;
      start[row + 1] = (start[row + 1] ?? 0) + (start[row] ?? 0);
    }
    if (occupied <= 1) return new ChunkBucket(null, start);
    const cursor = start.slice(0, rows);
    const order =
      rowOf.length <= UINT16_INDICES
        ? new Uint16Array(rowOf.length)
        : new Uint32Array(rowOf.length);
    for (let i = 0; i < rowOf.length; i++) {
      const row = rowOf[i] ?? 0;
      const at = cursor[row] ?? 0;
      order[at] = i;
      cursor[row] = at + 1;
    }
    return new ChunkBucket(order, start);
  }

  firstAt(row: number): number {
    return row >= 0 && row + 1 < this.start.length ? (this.start[row] ?? 0) : 0;
  }

  endAt(row: number): number {
    return row >= 0 && row + 1 < this.start.length ? (this.start[row + 1] ?? 0) : 0;
  }

  instanceAt(n: number): number {
    return this.order ? (this.order[n] ?? 0) : n;
  }
}

class LatticePose {
  x = 0;
  z = 0;
  cos = 1;
  sin = 0;

  constructor(x: number, z: number, rot: number) {
    this.at(x, z, rot);
  }

  at(x: number, z: number, rot: number): this {
    if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
    this.x = x;
    this.z = z;
    this.cos = rot90Cos(rot);
    this.sin = rot90Sin(rot);
    return this;
  }

  worldBox(
    local: ArrayLike<number>,
    from: number,
    yLdu: number,
    out: Float64Array,
    to: number,
  ): void {
    const loX = local[from] ?? 0;
    const loY = local[from + 1] ?? 0;
    const loZ = local[from + 2] ?? 0;
    const hiX = local[from + 3] ?? 0;
    const hiY = local[from + 4] ?? 0;
    const hiZ = local[from + 5] ?? 0;
    const ax = this.x + this.cos * loX + this.sin * loZ;
    const az = this.z - this.sin * loX + this.cos * loZ;
    const bx = this.x + this.cos * hiX + this.sin * hiZ;
    const bz = this.z - this.sin * hiX + this.cos * hiZ;
    out[to] = Math.min(ax, bx);
    out[to + 1] = yLdu + loY;
    out[to + 2] = Math.min(az, bz);
    out[to + 3] = Math.max(ax, bx);
    out[to + 4] = yLdu + hiY;
    out[to + 5] = Math.max(az, bz);
  }

  boxOf(box: LocalBox, yLdu: number): WorldBox {
    const local = localBoxScratch;
    writeLocalBox(box, local);
    const out = posedBoxScratch;
    this.worldBox(local, 0, yLdu, out, 0);
    const [minX = 0, minY = 0, minZ = 0, maxX = 0, maxY = 0, maxZ = 0] = out;
    return { minX, minY, minZ, maxX, maxY, maxZ };
  }

  worldCellX(localCellX: number, localCellZ: number): number {
    const lx = localCellX * STUD_LDU + HALF_STUD_LDU;
    const lz = localCellZ * STUD_LDU + HALF_STUD_LDU;
    return Math.floor((this.x + this.cos * lx + this.sin * lz) / STUD_LDU);
  }

  worldCellZ(localCellX: number, localCellZ: number): number {
    const lx = localCellX * STUD_LDU + HALF_STUD_LDU;
    const lz = localCellZ * STUD_LDU + HALF_STUD_LDU;
    return Math.floor((this.z - this.sin * lx + this.cos * lz) / STUD_LDU);
  }

  localCellX(worldCellX: number, worldCellZ: number): number {
    const dx = worldCellX * STUD_LDU + HALF_STUD_LDU - this.x;
    const dz = worldCellZ * STUD_LDU + HALF_STUD_LDU - this.z;
    return Math.floor((this.cos * dx - this.sin * dz) / STUD_LDU);
  }

  localCellZ(worldCellX: number, worldCellZ: number): number {
    const dx = worldCellX * STUD_LDU + HALF_STUD_LDU - this.x;
    const dz = worldCellZ * STUD_LDU + HALF_STUD_LDU - this.z;
    return Math.floor((this.sin * dx + this.cos * dz) / STUD_LDU);
  }
}

const NEIGHBOUR_DX = Int8Array.of(-1, 0, 1, -1, 1, -1, 0, 1);
const NEIGHBOUR_DZ = Int8Array.of(-1, -1, -1, 0, 0, 1, 1, 1);

const CULLING_BORDER_CELLS = 1;
const CULLING_WINDOW_CELLS = CHUNK_STUDS + 2 * CULLING_BORDER_CELLS;
const localRange = new Int32Array(4);

const localBoxScratch = new Float64Array(BOX_FLOATS);
const posedBoxScratch = new Float64Array(BOX_FLOATS);
const posingScratch = new LatticePose(0, 0, 0);

export function posedBox(box: LocalBox, x: number, z: number, yLdu: number, rot: number): WorldBox {
  return new LatticePose(x, z, rot).boxOf(box, yLdu);
}

export function localBodyBox(
  partBoxes: Float32Array,
  without: ReadonlySet<number>,
): Float64Array | null {
  const body = new Float64Array(BOX_STRIDE);
  let found = false;
  for (let b = 0, instance = 0; b < partBoxes.length; b += BOX_FLOATS, instance++) {
    if (without.has(instance)) continue;
    for (let axis = 0; axis < AXES; axis++) {
      const lo = partBoxes[b + BOX_MIN_X + axis] ?? 0;
      const hi = partBoxes[b + BOX_MAX_X + axis] ?? 0;
      body[BOX_MIN_X + axis] = found ? Math.min(body[BOX_MIN_X + axis] ?? 0, lo) : lo;
      body[BOX_MAX_X + axis] = found ? Math.max(body[BOX_MAX_X + axis] ?? 0, hi) : hi;
    }
    found = true;
  }
  return found ? body : null;
}

export function writePosedBox(
  local: ArrayLike<number>,
  x: number,
  z: number,
  yLdu: number,
  rot: number,
  out: Float64Array,
): void {
  posingScratch.at(x, z, rot).worldBox(local, 0, yLdu, out, 0);
}

function bodyBoxWithout(
  partBoxes: Float32Array,
  pose: LatticePose,
  yLdu: number,
  without: ReadonlySet<number>,
): Float64Array | null {
  const local = localBodyBox(partBoxes, without);
  if (local === null) return null;
  const body = new Float64Array(BOX_STRIDE);
  pose.worldBox(local, 0, yLdu, body, 0);
  return body;
}

export function planFootprint(
  placeable: Placeable,
  at: PlanPose,
  carriedTrack: CarriedTrackSource,
  planShapes: PlanShapes,
): PlanFootprint {
  const carried = carriedTrack(placeable, at);
  const shape = planShapes.of(placeable, at.rot, carried?.instances ?? NO_INSTANCES);
  if (carried === null) return { shape, carried: null };
  const pose = new LatticePose(at.x, at.z, at.rot);
  const bodyBox = bodyBoxWithout(
    placeable.partBoxes,
    pose,
    at.yPlates * PLATE_LDU,
    carried.instances,
  );
  return { shape, carried: { outlines: carried.outlines, bodyBox, runs: carried.runs ?? null } };
}

export function posedBoxInto(
  box: LocalBox,
  x: number,
  z: number,
  yLdu: number,
  rot: number,
  out: Float64Array,
): void {
  const local = localBoxScratch;
  writeLocalBox(box, local);
  posingScratch.at(x, z, rot).worldBox(local, 0, yLdu, out, 0);
}

export type MutableWorldBox = { -readonly [K in keyof WorldBox]: WorldBox[K] };

export function writePosedWorldBox(
  box: LocalBox,
  x: number,
  z: number,
  yLdu: number,
  rot: number,
  out: MutableWorldBox,
): MutableWorldBox {
  const posed = posedBoxScratch;
  posedBoxInto(box, x, z, yLdu, rot, posed);
  out.minX = posed[0] ?? 0;
  out.minY = posed[1] ?? 0;
  out.minZ = posed[2] ?? 0;
  out.maxX = posed[3] ?? 0;
  out.maxY = posed[4] ?? 0;
  out.maxZ = posed[5] ?? 0;
  return out;
}

export function posedCell(
  x: number,
  z: number,
  rot: number,
  localCellX: number,
  localCellZ: number,
  out: Int32Array,
): void {
  const pose = posingScratch.at(x, z, rot);
  out[0] = pose.worldCellX(localCellX, localCellZ);
  out[1] = pose.worldCellZ(localCellX, localCellZ);
}

export type StudSet = "seats" | "tops";

export function posedStudAt(
  placeable: Placeable,
  x: number,
  z: number,
  rot: number,
  yLdu: number,
  cellX: number,
  cellZ: number,
  baseLdu: number,
  studs: StudSet,
): boolean {
  const pose = posingScratch.at(x, z, rot);
  return placeable.studLattice[studs].has(
    pose.localCellX(cellX, cellZ),
    pose.localCellZ(cellX, cellZ),
    baseLdu - yLdu,
  );
}

const FLAT_ROAD_CELL = 1;

export function writeFlatTopsAt(
  placeable: Placeable,
  x: number,
  z: number,
  rot: number,
  yLdu: number,
  baseLdu: number,
  out: number[],
): void {
  const surface = placeable.road;
  if (!surface) return;
  const pose = posingScratch.at(x, z, rot);
  const top = (baseLdu - yLdu) * SIXTEENTHS_PER_LDU;
  const cellX0 = surface.minX / STUD_LDU;
  const cellZ0 = surface.minZ / STUD_LDU;
  for (let row = 0; row < surface.rows; row++) {
    for (let column = 0; column < surface.columns; column++) {
      const cell = row * surface.columns + column;
      if (surface.road[cell] !== FLAT_ROAD_CELL || surface.topSixteenths[cell] !== top) continue;
      if (surface.studSixteenths[cell] !== NO_STUD) continue;
      const cellX = pose.worldCellX(cellX0 + column, cellZ0 + row);
      const cellZ = pose.worldCellZ(cellX0 + column, cellZ0 + row);
      out.push(cellX * STUD_LDU, cellZ * STUD_LDU, (cellX + 1) * STUD_LDU, (cellZ + 1) * STUD_LDU);
    }
  }
}

export function posedPartBoxes(
  partBoxes: Float32Array,
  x: number,
  z: number,
  yLdu: number,
  rot: number,
): Float64Array {
  return writePosedPartBoxes(partBoxes, x, z, yLdu, rot, new Float64Array(partBoxes.length));
}

export function writePosedPartBoxes(
  partBoxes: Float32Array,
  x: number,
  z: number,
  yLdu: number,
  rot: number,
  out: Float64Array,
): Float64Array {
  const pose = posingScratch.at(x, z, rot);
  for (let b = 0; b < partBoxes.length; b += BOX_FLOATS) pose.worldBox(partBoxes, b, yLdu, out, b);
  return out;
}

function closedAround(
  cellX: number,
  cellZ: number,
  baseLdu: number,
  cover: number,
  columns: CellWindowIndex,
): boolean {
  for (let n = 0; n < NEIGHBOUR_DX.length; n++) {
    const x = cellX + (NEIGHBOUR_DX[n] ?? 0);
    const z = cellZ + (NEIGHBOUR_DZ[n] ?? 0);
    if (!columns.spannedByAnotherOwner(x, z, baseLdu, cover)) return false;
  }
  return true;
}

const AIM_SCRATCH = new Float64Array(2);

class PlacedEntry implements PlacedModel {
  readonly chunks = new TouchedChunks();
  columnsIndexedIn = -1;
  touchedIn = -1;
  drawn = true;
  readonly shape: PlanShape | null;
  readonly carried: CarriedTrack | null;
  readonly facts = new Int32Array(FACT_STRIDE);
  meetings = NO_MEETINGS;
  beside: Float64Array = NOTHING_BESIDE;
  awayParts: Uint8Array | null = null;
  awayStuds: Uint8Array | null = null;
  viewHidden: Uint8Array | null = null;
  viewHiddenStuds: Uint8Array | null = null;

  get partlyHidden(): boolean {
    return this.awayParts !== null || this.viewHidden !== null;
  }

  hideView(hidden: Uint8Array | null): void {
    this.viewHidden = hidden;
    this.viewHiddenStuds = null;
    if (hidden === null) return;
    const owners = this.placeable.studs.part;
    const studs = new Uint8Array(this.placeable.studs.count);
    if (owners) {
      for (let s = 0; s < studs.length; s++) studs[s] = hidden[owners[s] ?? hidden.length] ?? 0;
    }
    this.viewHiddenStuds = studs;
  }
  readonly box: WorldBox;
  readonly pose: LatticePose;
  readonly x: number;
  readonly yLdu: number;
  readonly z: number;
  readonly rot: number;
  readonly cos: number;
  readonly sin: number;
  private readonly partsChunkX: number;
  private readonly partsChunkZ: number;
  private readonly partsInOneChunk: boolean;
  private readonly partBucket: ChunkBucket;
  private readonly studBucket: ChunkBucket;

  constructor(
    readonly id: number,
    readonly order: number,
    readonly placement: PlacementRef,
    readonly handle: PlacementHandle,
    readonly placeable: Placeable,
    chunkOrigins: Map<number, readonly [number, number]>,
    carriedTrack: CarriedTrackSource,
    planShapes: PlanShapes,
  ) {
    this.pose = new LatticePose(handle.x, handle.z, handle.rot);
    this.x = handle.x;
    this.z = handle.z;
    this.rot = handle.rot;
    this.yLdu = handle.yPlates * PLATE_LDU;
    this.cos = this.pose.cos;
    this.sin = this.pose.sin;
    this.box = this.worldBox();
    const { box } = this;
    this.partsInOneChunk =
      box.maxX - box.minX <= WHOLE_MODEL_CHUNKS * CHUNK_LDU &&
      box.maxZ - box.minZ <= WHOLE_MODEL_CHUNKS * CHUNK_LDU;
    this.partsChunkX = chunkOf((box.minX + box.maxX) / 2);
    this.partsChunkZ = chunkOf((box.minZ + box.maxZ) / 2);
    const partRows = this.tallyParts(chunkOrigins);
    const studRows = this.tallyStuds(chunkOrigins);
    this.partBucket = ChunkBucket.of(partRows, this.chunks.length);
    this.studBucket = ChunkBucket.of(studRows, this.chunks.length);
    this.markCells(chunkOrigins);
    const { shape, carried } = planFootprint(placeable, handle, carriedTrack, planShapes);
    this.shape = shape;
    this.carried = carried;
    clearFacts(this.facts, 0);
  }

  worldPartBoxes(): Float64Array {
    return posedPartBoxes(this.placeable.partBoxes, this.x, this.z, this.yLdu, this.rot);
  }

  private markCells(chunkOrigins: Map<number, readonly [number, number]>): void {
    const { cells } = this.placeable;
    for (let j = 0; j < cells.depth; j++) {
      for (let i = 0; i < cells.width; i++) {
        const cell = j * cells.width + i;
        const occupied = (cells.columnTop[cell] ?? EMPTY_COLUMN) !== EMPTY_COLUMN;
        const kind = cells.footprint[cell] ?? FOOTPRINT_NONE;
        const footprint = kind !== FOOTPRINT_NONE;
        if (!occupied && !footprint) continue;
        const wx = this.pose.worldCellX(cells.cellX0 + i, cells.cellZ0 + j);
        const wz = this.pose.worldCellZ(cells.cellX0 + i, cells.cellZ0 + j);
        const key = cellChunkKey(wx, wz);
        this.markChunksAcrossTheBorder(wx, wz, key);
        if (occupied) this.chunks.markColumns(key);
        if (footprint) {
          this.chunks.markFootprint(key);
          if (kind === FOOTPRINT_ANTI_STUD) this.chunks.markAntiStudFootprint(key);
          if (!chunkOrigins.has(key)) {
            chunkOrigins.set(key, [
              chunkOf(wx * STUD_LDU + HALF_STUD_LDU),
              chunkOf(wz * STUD_LDU + HALF_STUD_LDU),
            ]);
          }
        }
      }
    }
  }

  private markChunksAcrossTheBorder(worldCellX: number, worldCellZ: number, key: number): void {
    const inChunkX = worldCellX - Math.floor(worldCellX / CHUNK_STUDS) * CHUNK_STUDS;
    const inChunkZ = worldCellZ - Math.floor(worldCellZ / CHUNK_STUDS) * CHUNK_STUDS;
    const interior =
      inChunkX > 0 && inChunkX < CHUNK_STUDS - 1 && inChunkZ > 0 && inChunkZ < CHUNK_STUDS - 1;
    if (interior) return;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const neighbour = cellChunkKey(worldCellX + dx, worldCellZ + dz);
        if (neighbour !== key) this.chunks.markBorder(neighbour);
      }
    }
  }

  private localCellsIn(index: CellWindowIndex): boolean {
    const { cells } = this.placeable;
    const pose = this.pose;
    let minI = Number.POSITIVE_INFINITY;
    let maxI = Number.NEGATIVE_INFINITY;
    let minJ = Number.POSITIVE_INFINITY;
    let maxJ = Number.NEGATIVE_INFINITY;
    for (let corner = 0; corner < 4; corner++) {
      const wx = corner & 1 ? index.maxCellX : index.minCellX;
      const wz = corner & 2 ? index.maxCellZ : index.minCellZ;
      const i = pose.localCellX(wx, wz) - cells.cellX0;
      const j = pose.localCellZ(wx, wz) - cells.cellZ0;
      minI = Math.min(minI, i);
      maxI = Math.max(maxI, i);
      minJ = Math.min(minJ, j);
      maxJ = Math.max(maxJ, j);
    }
    localRange[0] = Math.max(0, minI);
    localRange[1] = Math.min(cells.width - 1, maxI);
    localRange[2] = Math.max(0, minJ);
    localRange[3] = Math.min(cells.depth - 1, maxJ);
    return localRange[0] <= localRange[1] && localRange[2] <= localRange[3];
  }

  indexFootprints(index: CellWindowIndex): void {
    if (!this.localCellsIn(index)) return;
    const { cells } = this.placeable;
    const i0 = localRange[0] ?? 0;
    const i1 = localRange[1] ?? -1;
    const j0 = localRange[2] ?? 0;
    const j1 = localRange[3] ?? -1;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const kind = cells.footprint[j * cells.width + i] ?? FOOTPRINT_NONE;
        if (kind === FOOTPRINT_NONE) continue;
        const lx = cells.cellX0 + i;
        const lz = cells.cellZ0 + j;
        index.push(
          this.pose.worldCellX(lx, lz),
          this.pose.worldCellZ(lx, lz),
          this.id,
          this.yLdu,
          kind,
        );
      }
    }
  }

  indexColumns(index: CellWindowIndex): void {
    if (!this.localCellsIn(index)) return;
    const { cells } = this.placeable;
    const i0 = localRange[0] ?? 0;
    const i1 = localRange[1] ?? -1;
    const j0 = localRange[2] ?? 0;
    const j1 = localRange[3] ?? -1;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const cell = j * cells.width + i;
        const top = cells.columnTop[cell] ?? EMPTY_COLUMN;
        if (top === EMPTY_COLUMN) continue;
        const lx = cells.cellX0 + i;
        const lz = cells.cellZ0 + j;
        index.push(
          this.pose.worldCellX(lx, lz),
          this.pose.worldCellZ(lx, lz),
          this.id,
          this.yLdu + (cells.columnBottom[cell] ?? 0) * PLATE_LDU,
          this.yLdu + top * PLATE_LDU,
        );
      }
    }
  }

  studCellX(stud: number): number {
    const lattice = this.placeable.studLattice;
    return this.pose.worldCellX(lattice.cellX[stud] ?? 0, lattice.cellZ[stud] ?? 0);
  }

  studCellZ(stud: number): number {
    const lattice = this.placeable.studLattice;
    return this.pose.worldCellZ(lattice.cellX[stud] ?? 0, lattice.cellZ[stud] ?? 0);
  }

  studBaseLdu(stud: number): number {
    return this.yLdu + (this.placeable.studLattice.baseLdu[stud] ?? 0);
  }

  seatsStudAt(cellX: number, cellZ: number, baseLdu: number): boolean {
    return this.studAt(cellX, cellZ, baseLdu, "seats");
  }

  studAt(cellX: number, cellZ: number, baseLdu: number, studs: StudSet): boolean {
    return this.placeable.studLattice[studs].has(
      this.pose.localCellX(cellX, cellZ),
      this.pose.localCellZ(cellX, cellZ),
      baseLdu - this.yLdu,
    );
  }

  flatTopsAt(baseLdu: number, out: number[]): void {
    writeFlatTopsAt(this.placeable, this.x, this.z, this.rot, this.yLdu, baseLdu, out);
  }

  private isStudCulled(
    stud: number,
    footprints: CellWindowIndex,
    columns: CellWindowIndex,
  ): boolean {
    if (this.placeable.studLattice.onLattice[stud] !== 1) return false;
    const cx = this.studCellX(stud);
    const cz = this.studCellZ(stud);
    const base = this.studBaseLdu(stud);
    const end = footprints.end(cx, cz);
    for (let r = footprints.firstAtOrAbove(cx, cz, base); r < end; r++) {
      if (footprints.low(r) !== base) break;
      const cover = footprints.owner(r);
      if (cover === this.id) continue;
      const kind = footprints.high(r);
      if (
        kind === FOOTPRINT_FLAT ||
        (kind === FOOTPRINT_ANTI_STUD && closedAround(cx, cz, base, cover, columns))
      ) {
        return true;
      }
    }
    return false;
  }

  private chunkXOf(matrices: Float32Array, i: number): number {
    const o = i * INSTANCE_MATRIX_FLOATS;
    return chunkOf(this.x + this.cos * (matrices[o + 3] ?? 0) + this.sin * (matrices[o + 11] ?? 0));
  }

  private chunkZOf(matrices: Float32Array, i: number): number {
    const o = i * INSTANCE_MATRIX_FLOATS;
    return chunkOf(this.z - this.sin * (matrices[o + 3] ?? 0) + this.cos * (matrices[o + 11] ?? 0));
  }

  private recordChunkKey(
    matrices: Float32Array,
    i: number,
    chunkOrigins: Map<number, readonly [number, number]>,
  ): number {
    const chunkX = this.chunkXOf(matrices, i);
    const chunkZ = this.chunkZOf(matrices, i);
    const key = chunkKey(chunkX, chunkZ);
    if (!chunkOrigins.has(key)) chunkOrigins.set(key, [chunkX, chunkZ]);
    return key;
  }

  private tallyParts(chunkOrigins: Map<number, readonly [number, number]>): Uint32Array {
    const { matrices, count } = this.placeable.parts;
    const rows = new Uint32Array(count);
    if (!this.partsInOneChunk) {
      for (let i = 0; i < count; i++) {
        rows[i] = this.chunks.addPart(this.recordChunkKey(matrices, i, chunkOrigins));
      }
      return rows;
    }
    const key = chunkKey(this.partsChunkX, this.partsChunkZ);
    if (!chunkOrigins.has(key)) chunkOrigins.set(key, [this.partsChunkX, this.partsChunkZ]);
    for (let i = 0; i < count; i++) rows[i] = this.chunks.addPart(key);
    return rows;
  }

  private tallyStuds(chunkOrigins: Map<number, readonly [number, number]>): Uint32Array {
    const { matrices, count } = this.placeable.studs;
    const rows = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      rows[i] = this.chunks.addStud(this.recordChunkKey(matrices, i, chunkOrigins));
    }
    return rows;
  }

  addRebuildKeys(out: Set<number>, hasAntiStudCovers: (key: number) => boolean): void {
    const { chunks } = this;
    for (let row = 0; row < chunks.length; row++) {
      const key = chunks.keyAt(row);
      if (
        chunks.contributes(row) ||
        chunks.hasFootprint(row) ||
        ((chunks.borders(row) || chunks.hasColumns(row)) && hasAntiStudCovers(key))
      ) {
        out.add(key);
      }
    }
  }

  farModelPlacement(farModel: number): FarModelPlacement {
    const [sx, sy, sz] = this.placeable.frameShift;
    const originX = chunkOf(this.x) * CHUNK_LDU;
    const originZ = chunkOf(this.z) * CHUNK_LDU;
    const { cos, sin } = this;
    return {
      modelIndex: farModel,
      originX,
      originZ,
      matrix: Float32Array.of(
        cos,
        0,
        sin,
        this.x - originX + cos * sx + sin * sz,
        0,
        1,
        0,
        this.yLdu + sy,
        -sin,
        0,
        cos,
        this.z - originZ - sin * sx + cos * sz,
      ),
      chunkKeys: this.chunks.partKeys(),
    };
  }

  rayHit(ray: Float64Array, holds: LevelHold | null = null): number {
    this.nearestPartOnRay(ray, firstBoxHit, holds);
    return firstBoxHit[0] ?? Number.POSITIVE_INFINITY;
  }

  onLevel(holds: LevelHold): boolean {
    const boxes = this.placeable.partBoxes;
    if (boxes.length === 0) return holds(this.yLdu);
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if (holds(this.yLdu + (boxes[b + 1] ?? 0))) return true;
    }
    return false;
  }

  rayHitPart(ray: Float64Array, holds: LevelHold | null = null): number {
    return this.nearestPartOnRay(ray, firstBoxHit, holds);
  }

  bearsOnLevel(topLdu: number, holds: LevelHold, floorLdu: number): boolean {
    const boxes = this.placeable.partBoxes;
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      const bottom = this.yLdu + (boxes[b + 1] ?? 0);
      const top = this.yLdu + this.restTop(boxes[b + 4] ?? 0);
      if (topLdu <= bottom || topLdu > this.yLdu + (boxes[b + 4] ?? 0)) continue;
      if (holds(bottom) || top === floorLdu) return true;
    }
    return boxes.length === 0;
  }

  seatsOnLevel(
    xLdu: number,
    yLdu: number,
    zLdu: number,
    holds: LevelHold,
    floorLdu: number,
  ): boolean {
    const boxes = this.placeable.partBoxes;
    const x = this.localX(xLdu, zLdu);
    const z = this.localZ(xLdu, zLdu);
    const y = yLdu - this.yLdu;
    let owner = -1;
    let gap = Number.POSITIVE_INFINITY;
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if (x < (boxes[b] ?? 0) || x > (boxes[b + 3] ?? 0)) continue;
      if (z < (boxes[b + 2] ?? 0) || z > (boxes[b + 5] ?? 0)) continue;
      if (y < (boxes[b + 1] ?? 0) || y > (boxes[b + 4] ?? 0)) continue;
      const off = Math.abs(this.restTop(boxes[b + 4] ?? 0) - y);
      if (off < gap) {
        gap = off;
        owner = b;
      }
    }
    if (owner < 0) return holds(yLdu);
    return (
      holds(this.yLdu + (boxes[owner + 1] ?? 0)) ||
      this.yLdu + this.restTop(boxes[owner + 4] ?? 0) === floorLdu
    );
  }

  supports(floorLdu: number): boolean {
    const boxes = this.placeable.partBoxes;
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if (this.yLdu + this.restTop(boxes[b + 4] ?? 0) === floorLdu) return true;
    }
    return false;
  }

  rayHitRange(ray: Float64Array, out: Float64Array, holds: LevelHold | null = null): void {
    this.nearestPartOnRay(ray, out, holds);
  }

  private nearestPartOnRay(
    ray: Float64Array,
    out: Float64Array,
    holds: LevelHold | null = null,
  ): number {
    out[0] = Number.POSITIVE_INFINITY;
    out[1] = Number.POSITIVE_INFINITY;
    const box = this.box;
    rayBounds[0] = box.minX;
    rayBounds[1] = box.minY;
    rayBounds[2] = box.minZ;
    rayBounds[3] = box.maxX;
    rayBounds[4] = box.maxY;
    rayBounds[5] = box.maxZ;
    if (!rayEntersBounds(ray, rayBounds, rayRange)) return NO_PART_HIT;
    const boxes = this.placeable.partBoxes;
    const { cos, sin } = this;
    let nearest = NO_PART_HIT;
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if (this.viewHidden?.[b / BOX_FLOATS] === 1) continue;
      if (holds !== null && !holds(this.yLdu + (boxes[b + 1] ?? 0))) continue;
      const loX = boxes[b] ?? 0;
      const loZ = boxes[b + 2] ?? 0;
      const hiX = boxes[b + 3] ?? 0;
      const hiZ = boxes[b + 5] ?? 0;
      const ax = this.x + cos * loX + sin * loZ;
      const az = this.z - sin * loX + cos * loZ;
      const bx = this.x + cos * hiX + sin * hiZ;
      const bz = this.z - sin * hiX + cos * hiZ;
      rayBounds[0] = Math.min(ax, bx);
      rayBounds[1] = this.yLdu + (boxes[b + 1] ?? 0);
      rayBounds[2] = Math.min(az, bz);
      rayBounds[3] = Math.max(ax, bx);
      rayBounds[4] = this.yLdu + (boxes[b + 4] ?? 0);
      rayBounds[5] = Math.max(az, bz);
      if (!rayEntersBounds(ray, rayBounds, rayRange)) continue;
      const entry = rayRange[0] ?? Number.POSITIVE_INFINITY;
      if (entry < (out[0] ?? Number.POSITIVE_INFINITY)) {
        out[0] = entry;
        out[1] = rayRange[1] ?? Number.POSITIVE_INFINITY;
        nearest = b / BOX_FLOATS;
      }
    }
    return nearest;
  }

  private restTop(ldu: number): number {
    return restPlaneLdu(this.placeable.restDipLdu, ldu);
  }

  aimedTop(
    ray: Float64Array,
    ground: Float64Array,
    out: Float64Array,
    without: ReadonlySet<number> = NO_INSTANCES,
    holds: LevelHold | null = null,
    floorLdu = Number.NaN,
  ): boolean {
    const box = this.box;
    const bounds = rayBounds;
    bounds[0] = box.minX;
    bounds[1] = box.minY;
    bounds[2] = box.minZ;
    bounds[3] = box.maxX;
    bounds[4] = box.maxY;
    bounds[5] = box.maxZ;
    if (!rayEntersBounds(ray, bounds, rayRange)) return false;
    const groundX = ground[0] ?? 0;
    const groundZ = ground[1] ?? 0;
    const boxes = this.placeable.partBoxes;
    const { cos, sin } = this;
    let found = false;
    for (let b = 0, instance = 0; b < boxes.length; b += BOX_FLOATS, instance++) {
      if (without.has(instance) || this.viewHidden?.[instance] === 1) continue;
      if (
        holds !== null &&
        !holds(this.yLdu + (boxes[b + 1] ?? 0)) &&
        this.yLdu + this.restTop(boxes[b + 4] ?? 0) !== floorLdu
      )
        continue;
      const loX = boxes[b] ?? 0;
      const loZ = boxes[b + 2] ?? 0;
      const hiX = boxes[b + 3] ?? 0;
      const hiZ = boxes[b + 5] ?? 0;
      const ax = this.x + cos * loX + sin * loZ;
      const az = this.z - sin * loX + cos * loZ;
      const bx = this.x + cos * hiX + sin * hiZ;
      const bz = this.z - sin * hiX + cos * hiZ;
      const minX = Math.min(ax, bx);
      const maxX = Math.max(ax, bx);
      const minZ = Math.min(az, bz);
      const maxZ = Math.max(az, bz);
      const top = this.yLdu + (boxes[b + 4] ?? 0);
      const overGround = groundX >= minX && groundX <= maxX && groundZ >= minZ && groundZ <= maxZ;
      bounds[0] = minX;
      bounds[1] = this.yLdu + (boxes[b + 1] ?? 0);
      bounds[2] = minZ;
      bounds[3] = maxX;
      bounds[4] = top;
      bounds[5] = maxZ;
      const hits = overGround
        ? rayEntersBounds(ray, bounds, rayRange)
        : rayEntersTopFace(ray, bounds, rayRange);
      if (!hits) continue;
      const t = rayRange[0] ?? 0;
      if (found && t >= (out[0] ?? 0)) continue;
      out[0] = t;
      AIM_SCRATCH[AIM_X] = cos * (groundX - this.x) - sin * (groundZ - this.z);
      AIM_SCRATCH[AIM_Z] = sin * (groundX - this.x) + cos * (groundZ - this.z);
      const aim = bakedAim(this.placeable.cells, instance, AIM_SCRATCH);
      out[1] =
        this.yLdu +
        this.restTop(aim === NO_BAKED_AIM ? (boxes[b + 4] ?? 0) : aim / SIXTEENTHS_PER_LDU);
      const entersTop = !overGround || t === (top - (ray[1] ?? 0)) / (ray[4] ?? 0);
      out[2] = entersTop ? ON_TOP_FACE : THROUGH_SIDE;
      found = true;
    }
    return found;
  }

  meetsInPlan(box: WorldBox): boolean {
    const own = this.box;
    if (
      own.minX >= box.maxX ||
      own.maxX <= box.minX ||
      own.minZ >= box.maxZ ||
      own.maxZ <= box.minZ
    ) {
      return false;
    }
    const boxes = this.placeable.partBoxes;
    const grid = partBoxGridOf(boxes);
    const cornerX = this.localX(box.minX, box.minZ);
    const cornerZ = this.localZ(box.minX, box.minZ);
    const oppositeX = this.localX(box.maxX, box.maxZ);
    const oppositeZ = this.localZ(box.maxX, box.maxZ);
    const { cos, sin } = this;
    const lastRow = grid.lastRow(Math.max(cornerZ, oppositeZ));
    const lastColumn = grid.lastColumn(Math.max(cornerX, oppositeX));
    for (let row = grid.firstRow(Math.min(cornerZ, oppositeZ)); row <= lastRow; row++) {
      for (
        let column = grid.firstColumn(Math.min(cornerX, oppositeX));
        column <= lastColumn;
        column++
      ) {
        const end = grid.end(column, row);
        for (let entry = grid.start(column, row); entry < end; entry++) {
          const b = grid.boxAt(entry);
          const loX = boxes[b] ?? 0;
          const loZ = boxes[b + 2] ?? 0;
          const hiX = boxes[b + 3] ?? 0;
          const hiZ = boxes[b + 5] ?? 0;
          const ax = identifiedEdge(this.x + cos * loX + sin * loZ);
          const az = identifiedEdge(this.z - sin * loX + cos * loZ);
          const bx = identifiedEdge(this.x + cos * hiX + sin * hiZ);
          const bz = identifiedEdge(this.z - sin * hiX + cos * hiZ);
          if (
            Math.min(ax, bx) < box.maxX &&
            Math.max(ax, bx) > box.minX &&
            Math.min(az, bz) < box.maxZ &&
            Math.max(az, bz) > box.minZ
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private localX(x: number, z: number): number {
    return this.cos * (x - this.x) - this.sin * (z - this.z);
  }

  private localZ(x: number, z: number): number {
    return this.sin * (x - this.x) + this.cos * (z - this.z);
  }

  private worldBox(): WorldBox {
    return this.pose.boxOf(this.placeable.box, this.yLdu);
  }

  writeParts(
    row: number,
    chunkX: number,
    chunkZ: number,
    target: Float32Array,
    firstSlot: number,
    selected: Uint32Array,
  ): number {
    const { matrices } = this.placeable.parts;
    const bucket = this.partBucket;
    const end = bucket.endAt(row);
    let slot = firstSlot;
    for (let n = bucket.firstAt(row); n < end; n++) {
      const i = bucket.instanceAt(n);
      if (this.awayParts?.[i] === 1 || this.viewHidden?.[i] === 1) continue;
      this.writeInstance(matrices, i, chunkX, chunkZ, target, slot);
      selected[slot++] = i;
    }
    return slot;
  }

  writeDrawnStuds(
    row: number,
    chunkX: number,
    chunkZ: number,
    footprints: CellWindowIndex,
    columns: CellWindowIndex,
    target: Float32Array,
    firstSlot: number,
    selected: Uint32Array,
  ): number {
    const { matrices } = this.placeable.studs;
    const bucket = this.studBucket;
    const end = bucket.endAt(row);
    let slot = firstSlot;
    for (let n = bucket.firstAt(row); n < end; n++) {
      const i = bucket.instanceAt(n);
      if (
        this.awayStuds?.[i] === 1 ||
        this.viewHiddenStuds?.[i] === 1 ||
        this.isStudCulled(i, footprints, columns)
      )
        continue;
      this.writeInstance(matrices, i, chunkX, chunkZ, target, slot);
      selected[slot++] = i;
    }
    return slot;
  }

  private writeInstance(
    source: Float32Array,
    i: number,
    chunkX: number,
    chunkZ: number,
    target: Float32Array,
    slot: number,
  ): void {
    const { cos, sin } = this;
    const s = i * INSTANCE_MATRIX_FLOATS;
    const t = slot * INSTANCE_MATRIX_FLOATS;
    for (let col = 0; col < 4; col++) {
      const row0 = source[s + col] ?? 0;
      const row2 = source[s + 8 + col] ?? 0;
      target[t + col] = cos * row0 + sin * row2;
      target[t + 4 + col] = source[s + 4 + col] ?? 0;
      target[t + 8 + col] = -sin * row0 + cos * row2;
    }
    target[t + 3] = (target[t + 3] ?? 0) + this.x - chunkX * CHUNK_LDU;
    target[t + 7] = (target[t + 7] ?? 0) + this.yLdu;
    target[t + 11] = (target[t + 11] ?? 0) + this.z - chunkZ * CHUNK_LDU;
  }
}

export const NO_MODELS: ReadonlySet<PlacedModel> = new Set();
const NO_ENTRIES: ReadonlyArray<PlacedEntry> = [];
const NO_TOUCH_BOX: WorldBox = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
const NO_TOUCH_OUT: PlacedModel[] = [];

export interface RebuildReport {
  readonly chunks: number;
  readonly instances: number;
  readonly studs: number;
}

export interface ViewUpdate {
  readonly added: ReadonlyArray<PlacedModel>;
  readonly removed: ReadonlyArray<PlacedModel>;
  readonly report: RebuildReport;
}

export interface PlacedEdit {
  readonly added: ReadonlyArray<PlacedModel>;
  readonly removed: ReadonlyArray<PlacedModel>;
  draw(): ViewUpdate;
}

export interface StudTotals {
  readonly drawn: number;
  readonly culledInsideModels: number | null;
  readonly culledUnderFootprints: number;
}

interface ChunkStuds {
  drawn: number;
  culled: number;
}

function grownLength(length: number, needed: number): number {
  return Math.max(needed, length * 2);
}

class StudScratch implements StudInstances {
  count = 0;
  primitiveIndex = new Uint8Array(0);
  colorIndex = new Uint16Array(0);
  matrices = new Float32Array(0);
}

class ChunkScratch implements ChunkInstances {
  originX = 0;
  originZ = 0;
  count = 0;
  partIndex = new Uint16Array(0);
  colorIndex = new Uint16Array(0);
  matrices = new Float32Array(0);
  voxelized = new Uint8Array(0);
  owners = new Uint32Array(0);
  studOwners = new Uint32Array(0);
  readonly studs = new StudScratch();
  selectedParts = new Uint32Array(0);
  selectedStuds = new Uint32Array(0);

  reserve(parts: number, studs: number): void {
    if (parts > this.partIndex.length) {
      const capacity = grownLength(this.partIndex.length, parts);
      this.partIndex = new Uint16Array(capacity);
      this.colorIndex = new Uint16Array(capacity);
      this.matrices = new Float32Array(capacity * INSTANCE_MATRIX_FLOATS);
      this.voxelized = new Uint8Array(capacity);
      this.owners = new Uint32Array(capacity);
      this.selectedParts = new Uint32Array(capacity);
    }
    if (studs > this.studs.primitiveIndex.length) {
      const capacity = grownLength(this.studs.primitiveIndex.length, studs);
      this.studs.primitiveIndex = new Uint8Array(capacity);
      this.studs.colorIndex = new Uint16Array(capacity);
      this.studs.matrices = new Float32Array(capacity * INSTANCE_MATRIX_FLOATS);
      this.studOwners = new Uint32Array(capacity);
      this.selectedStuds = new Uint32Array(capacity);
    }
  }
}

function addTo(index: Map<number, Set<PlacedEntry>>, key: number, entry: PlacedEntry): void {
  let set = index.get(key);
  if (!set) {
    set = new Set();
    index.set(key, set);
  }
  set.add(entry);
}

export interface PlacementSource {
  readonly placement: PlacementRef;
  readonly handle: PlacementHandle;
  readonly placeable: Placeable;
}

function byPlacementValue(a: PlacedEntry, b: PlacedEntry): number {
  if (a.placeable.group !== b.placeable.group)
    return a.placeable.group < b.placeable.group ? -1 : 1;
  return (
    a.placeable.worldColor - b.placeable.worldColor ||
    a.x - b.x ||
    a.z - b.z ||
    a.yLdu - b.yLdu ||
    a.handle.rot - b.handle.rot
  );
}

function sortInPlace(entries: Array<PlacedEntry | undefined>, count: number): void {
  for (let i = 1; i < count; i++) {
    const entry = entries[i];
    if (!entry) continue;
    let at = i - 1;
    for (; at >= 0; at--) {
      const before = entries[at];
      if (!before || byPlacementValue(before, entry) <= 0) break;
      entries[at + 1] = before;
    }
    entries[at + 1] = entry;
  }
}

export type PlacedModels = Pick<PlacedChunks, "models" | "version">;

export class PlacedChunks {
  private readonly entries: PlacedEntry[] = [];
  private readonly entriesById = new Map<number, PlacedEntry>();
  private readonly copies = new PlaceableCopies();
  private changes = 0;
  private readonly live = new Set<PlacedEntry>();
  private readonly byChunk = new Map<number, Set<PlacedEntry>>();
  private readonly byFootprintChunk = new Map<number, Set<PlacedEntry>>();
  private readonly byAntiStudChunk = new Map<number, Set<PlacedEntry>>();
  private readonly byColumnChunk = new Map<number, Set<PlacedEntry>>();
  private readonly columnsByChunk = new Map<number, Map<number, Set<PlacedEntry>>>();
  private readonly byBoxChunk = new Map<number, Map<number, PlacedEntry[]>>();
  private readonly overEdges = new Float64Array(BOX_STRIDE);
  private readonly chunkOrigins = new Map<number, readonly [number, number]>();
  private readonly planShapes: PlanShapes;

  useLayoutVolumes(layout: LayoutVolumes): void {
    this.planShapes.useLayoutVolumes(layout);
  }
  private readonly chunkStuds = new Map<number, ChunkStuds>();
  private nextId = 0;
  private nextOrder = 0;
  private readonly orders = new WeakMap<PlacementRef, number>();
  private touchEpoch = 0;
  private readonly farModels = new Map<Placeable, number>();
  private readonly viewHiddenEntries = new Set<PlacedEntry>();
  private readonly hasAntiStudCovers = (key: number): boolean =>
    (this.byAntiStudChunk.get(key)?.size ?? 0) > 0;
  private readonly footprints = new CellWindowIndex(false);
  private readonly columns = new CellWindowIndex(true);
  private cullingEpoch = 0;
  private visibility: LayerVisibility = LayerTable.base;
  private readonly indexFootprints = (entry: PlacedEntry): void => {
    if (entry.drawn) entry.indexFootprints(this.footprints);
  };
  private topsListener: TopsListener | null = null;
  private touchBox: WorldBox = NO_TOUCH_BOX;
  private touchOut: PlacedModel[] = NO_TOUCH_OUT;
  private touchCount = 0;
  private readonly touchEntry = (entry: PlacedEntry): void => {
    if (entry.touchedIn === this.touchEpoch) return;
    entry.touchedIn = this.touchEpoch;
    const box = this.touchBox;
    const other = entry.box;
    if (
      other.minX <= box.maxX &&
      box.minX <= other.maxX &&
      other.minZ <= box.maxZ &&
      box.minZ <= other.maxZ &&
      other.minY <= box.maxY &&
      box.minY <= other.maxY
    ) {
      this.touchOut[this.touchCount++] = entry;
    }
  };
  private readonly indexColumns = (entry: PlacedEntry): void => {
    if (!entry.drawn || entry.columnsIndexedIn === this.cullingEpoch) return;
    entry.columnsIndexedIn = this.cullingEpoch;
    entry.indexColumns(this.columns);
  };

  private readonly planChunks: PlanChunks;
  private readonly scratch = new ChunkScratch();
  private paint = new BuilderPaint();
  private readonly chunkEntries: Array<PlacedEntry | undefined> = [];
  private chunkEntryCount = 0;
  private readonly collectDrawn = (entry: PlacedEntry): void => {
    if (entry.drawn) this.chunkEntries[this.chunkEntryCount++] = entry;
  };

  constructor(
    private readonly backend: ISceneBackend,
    plan: IPlanSceneBackend,
    private readonly carriedTrack: CarriedTrackSource = NO_CARRIED_TRACK,
    layout: LayoutVolumes | null = null,
    prebuilt: PrebuiltSource = NO_PREBUILT_TABLES,
  ) {
    this.planChunks = new PlanChunks(plan);
    this.planShapes = new PlanShapes(layout, prebuilt);
  }

  private farModelOf(placeable: Placeable): number | null {
    return this.farModels.get(placeable) ?? placeable.farModel;
  }

  planSprite(placeable: Placeable): number | null {
    return this.planChunks.sprite(placeable);
  }

  useFarModel(placeable: Placeable, farModel: number): RebuildReport {
    this.farModels.set(placeable, farModel);
    return this.redrawFarModels(new Set([placeable]));
  }

  dropFarModel(farModel: number): RebuildReport {
    const dropped = new Set<Placeable>();
    for (const [placeable, used] of this.farModels) {
      if (used === farModel) dropped.add(placeable);
    }
    for (const placeable of dropped) this.farModels.delete(placeable);
    return this.redrawFarModels(dropped);
  }

  private redrawFarModels(placeables: ReadonlySet<Placeable>): RebuildReport {
    const keys = new Set<number>();
    for (const entry of this.entries) {
      if (!placeables.has(entry.placeable)) continue;
      if (entry.drawn) this.showFarModel(entry);
      const { chunks } = entry;
      for (let row = 0; row < chunks.length; row++) {
        if (chunks.contributes(row)) keys.add(chunks.keyAt(row));
      }
    }
    return this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  private drawnFarModel(entry: PlacedEntry): number | null {
    const { handle } = entry;
    if (entry.partlyHidden) return null;
    return this.paint.indexOf(handle.owner, handle.group) === UNPAINTED_INDEX
      ? this.farModelOf(entry.placeable)
      : null;
  }

  usePaint(paint: BuilderPaint): RebuildReport {
    this.paint = paint;
    const keys = new Set<number>();
    for (const entry of this.entries) {
      if (!entry.drawn) continue;
      this.showFarModel(entry);
      entry.addRebuildKeys(keys, this.hasAntiStudCovers);
    }
    return this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  private showFarModel(entry: PlacedEntry): void {
    const farModel = this.drawnFarModel(entry);
    this.backend.setFarModel(
      entry.id,
      farModel === null ? null : entry.farModelPlacement(farModel),
    );
  }

  sendAway(away: ReadonlyMap<PlacedModel, ReadonlySet<number>>): RebuildReport {
    const keys = new Set<number>();
    for (const entry of this.entries) {
      const instances = away.get(entry);
      if (!instances && !entry.awayParts) continue;
      if (instances) {
        const parts = new Uint8Array(entry.placeable.parts.count);
        for (const instance of instances) if (instance < parts.length) parts[instance] = 1;
        entry.awayParts = parts;
        const owners = entry.placeable.studs.part;
        const studs = new Uint8Array(entry.placeable.studs.count);
        if (!owners) {
          entry.awayStuds = studs;
          if (entry.drawn) this.showFarModel(entry);
          entry.addRebuildKeys(keys, this.hasAntiStudCovers);
          continue;
        }
        for (let s = 0; s < studs.length; s++) studs[s] = parts[owners[s] ?? parts.length] ?? 0;
        entry.awayStuds = studs;
      } else {
        entry.awayParts = null;
        entry.awayStuds = null;
      }
      if (entry.drawn) this.showFarModel(entry);
      entry.addRebuildKeys(keys, this.hasAntiStudCovers);
    }
    return this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  hideUpperParts(model: PlacedModel, hidden: Uint8Array): void {
    if (!(model instanceof PlacedEntry) || !this.live.has(model)) return;
    model.hideView(hidden);
    if (model.drawn) this.planChunks.add(model);
    this.viewHiddenEntries.add(model);
    this.refreshViewHidden(model);
  }

  showUpperParts(): void {
    const keys = new Set<number>();
    for (const entry of this.viewHiddenEntries) {
      entry.hideView(null);
      if (this.live.has(entry)) {
        if (entry.drawn) {
          this.planChunks.add(entry);
          this.showFarModel(entry);
        }
        entry.addRebuildKeys(keys, this.hasAntiStudCovers);
      }
    }
    this.viewHiddenEntries.clear();
    this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  visibleBox(model: PlacedModel, box: WorldBox): WorldBox {
    if (!(model instanceof PlacedEntry) || !model.viewHidden) return box;
    const hidden = model.viewHidden;
    const boxes = model.worldPartBoxes();
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < hidden.length; i++) {
      if (hidden[i] === 1) continue;
      const b = i * BOX_FLOATS;
      minX = Math.min(minX, boxes[b] ?? 0);
      minY = Math.min(minY, boxes[b + 1] ?? 0);
      minZ = Math.min(minZ, boxes[b + 2] ?? 0);
      maxX = Math.max(maxX, boxes[b + 3] ?? 0);
      maxY = Math.max(maxY, boxes[b + 4] ?? 0);
      maxZ = Math.max(maxZ, boxes[b + 5] ?? 0);
    }
    if (minX === Number.POSITIVE_INFINITY) return box;
    return { minX, minY, minZ, maxX, maxY, maxZ };
  }

  visibleParts(
    model: PlacedModel | null,
    placeable: Placeable,
  ): Pick<Placeable, "parts" | "studs"> | null {
    if (!(model instanceof PlacedEntry) || !model.viewHidden) return null;
    const hidden = model.viewHidden;
    const { parts, studs } = placeable;
    if (hidden.length !== parts.count) return null;
    let partCount = 0;
    for (let i = 0; i < parts.count; i++) if (hidden[i] !== 1) partCount++;
    const partIndex = new Uint16Array(partCount);
    const colorIndex = new Uint16Array(partCount);
    const matrices = new Float32Array(partCount * INSTANCE_MATRIX_FLOATS);
    let at = 0;
    for (let i = 0; i < parts.count; i++) {
      if (hidden[i] === 1) continue;
      partIndex[at] = parts.partIndex[i] ?? 0;
      colorIndex[at] = parts.colorIndex[i] ?? 0;
      matrices.set(
        parts.matrices.subarray(i * INSTANCE_MATRIX_FLOATS, (i + 1) * INSTANCE_MATRIX_FLOATS),
        at * INSTANCE_MATRIX_FLOATS,
      );
      at++;
    }
    const owners = studs.part;
    let studCount = 0;
    for (let s = 0; s < studs.count; s++) {
      if (!owners || hidden[owners[s] ?? hidden.length] !== 1) studCount++;
    }
    const primitiveIndex = new Uint8Array(studCount);
    const studColors = new Uint16Array(studCount);
    const studMatrices = new Float32Array(studCount * INSTANCE_MATRIX_FLOATS);
    at = 0;
    for (let s = 0; s < studs.count; s++) {
      if (owners && hidden[owners[s] ?? hidden.length] === 1) continue;
      primitiveIndex[at] = studs.primitiveIndex[s] ?? 0;
      studColors[at] = studs.colorIndex[s] ?? 0;
      studMatrices.set(
        studs.matrices.subarray(s * INSTANCE_MATRIX_FLOATS, (s + 1) * INSTANCE_MATRIX_FLOATS),
        at * INSTANCE_MATRIX_FLOATS,
      );
      at++;
    }
    return {
      parts: {
        originX: parts.originX,
        originZ: parts.originZ,
        count: partCount,
        partIndex,
        colorIndex,
        matrices,
      },
      studs: { count: studCount, primitiveIndex, colorIndex: studColors, matrices: studMatrices },
    };
  }

  carryUpperParts(from: PlacedModel, to: PlacedModel): void {
    const hidden = from.viewHidden;
    if (!hidden) return;
    const before = from.worldPartBoxes();
    const states = new Set<string>();
    for (let i = 0; i < hidden.length; i++) {
      if (hidden[i] === 1)
        states.add(before.subarray(i * BOX_FLOATS, (i + 1) * BOX_FLOATS).join(","));
    }
    const after = to.worldPartBoxes();
    const next = new Uint8Array(to.placeable.parts.count);
    let any = false;
    for (let i = 0; i < next.length; i++) {
      if (states.has(after.subarray(i * BOX_FLOATS, (i + 1) * BOX_FLOATS).join(","))) {
        next[i] = 1;
        any = true;
      }
    }
    if (any) this.hideUpperParts(to, next);
  }

  upperPartsHidden(): number {
    if (this.viewHiddenEntries.size === 0) return 0;
    let count = 0;
    for (const entry of this.viewHiddenEntries) {
      if (this.live.has(entry) && entry.viewHidden) count++;
    }
    return count;
  }

  private refreshViewHidden(entry: PlacedEntry): void {
    if (entry.drawn) this.showFarModel(entry);
    const keys = new Set<number>();
    entry.addRebuildKeys(keys, this.hasAntiStudCovers);
    this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  private carryViewHidden(from: PlacedEntry, to: PlacedEntry): void {
    if (!from.viewHidden) return;
    this.viewHiddenEntries.delete(from);
    if (
      from.placeable.id !== to.placeable.id ||
      from.viewHidden.length !== to.placeable.parts.count
    )
      return;
    this.viewHiddenEntries.add(to);
    to.hideView(from.viewHidden);
  }

  awayCounts(): { parts: number; studs: number } {
    let parts = 0;
    let studs = 0;
    for (const entry of this.entries) {
      parts += entry.awayParts?.reduce((sum, away) => sum + away, 0) ?? 0;
      studs += entry.awayStuds?.reduce((sum, away) => sum + away, 0) ?? 0;
    }
    return { parts, studs };
  }

  showLayers(visibility: LayerVisibility): RebuildReport {
    this.visibility = visibility;
    const keys = new Set<number>();
    for (const entry of this.entries) {
      const drawn = this.drawable(entry);
      if (drawn === entry.drawn) continue;
      entry.drawn = drawn;
      if (drawn) {
        this.planChunks.add(entry);
        if (this.farModelOf(entry.placeable) !== null) this.showFarModel(entry);
      } else {
        this.planChunks.remove(entry);
        this.backend.setFarModel(entry.id, null);
      }
      entry.addRebuildKeys(keys, this.hasAntiStudCovers);
    }
    return this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  private drawable(entry: PlacedEntry): boolean {
    return !this.visibility.isHidden(entry.handle.layer);
  }

  models(): ReadonlyArray<PlacedModel> {
    return this.entries;
  }

  layerOfModel(id: number): number {
    return this.entriesById.get(id)?.handle.layer ?? UNLAYERED;
  }

  shownModels(): ReadonlyArray<PlacedModel> {
    return this.entries.filter((entry) => entry.drawn);
  }

  copiesOf(placeable: Placeable): number {
    return this.copies.count(placeable);
  }

  get version(): number {
    return this.changes;
  }

  apply(edit: AppliedEdit, placeableOf: (refId: number) => Placeable): ViewUpdate {
    return this.applyData(edit, placeableOf).draw();
  }

  applyData(edit: AppliedEdit, placeableOf: (refId: number) => Placeable): PlacedEdit {
    const touched = new Set<number>();
    const removed: PlacedEntry[] = [];
    for (const change of edit.changes) {
      if (!change.removed) continue;
      const entry = this.detach(change.removed, false);
      entry.addRebuildKeys(touched, this.hasAntiStudCovers);
      removed.push(entry);
    }
    const added: PlacedEntry[] = [];
    for (const change of edit.changes) {
      if (!change.added || !change.to) continue;
      const entry = this.insert(
        change.placement,
        change.added,
        placeableOf(change.to.refId),
        false,
      );
      if (this.viewHiddenEntries.size > 0) {
        const previous = removed.find((model) => model.placement === change.placement);
        if (previous) this.carryViewHidden(previous, entry);
      }
      entry.addRebuildKeys(touched, this.hasAntiStudCovers);
      added.push(entry);
    }
    for (const entry of removed) this.viewHiddenEntries.delete(entry);
    return {
      added,
      removed,
      draw: () => {
        for (const entry of removed) {
          if (!this.live.has(entry)) this.backend.setFarModel(entry.id, null);
        }
        for (const entry of added) {
          if (this.live.has(entry) && entry.drawn && this.farModelOf(entry.placeable) !== null)
            this.showFarModel(entry);
        }
        return { added, removed, report: this.rebuild(touched) };
      },
    };
  }

  forgetShapes(id: string): void {
    this.planShapes.forget(id);
  }

  replacePlaceable(previous: Placeable, next: Placeable): ViewUpdate {
    const farModel = this.farModels.get(previous);
    if (farModel !== undefined) this.farModels.set(next, farModel);
    this.farModels.delete(previous);
    const touched = new Set<number>();
    const removed: PlacedModel[] = [];
    const added: PlacedEntry[] = [];
    for (let index = 0; index < this.entries.length; index++) {
      const entry = this.entries[index];
      if (entry?.placeable !== previous) continue;
      entry.addRebuildKeys(touched, this.hasAntiStudCovers);
      const replaced = new PlacedEntry(
        entry.id,
        entry.order,
        entry.placement,
        entry.handle,
        next,
        this.chunkOrigins,
        this.carriedTrack,
        this.planShapes,
      );
      replaced.drawn = entry.drawn;
      this.carryViewHidden(entry, replaced);
      this.entries[index] = replaced;
      this.copies.remove(previous);
      this.copies.add(next);
      this.planChunks.remove(entry);
      if (replaced.drawn) this.planChunks.add(replaced);
      removed.push(entry);
      added.push(replaced);
    }
    if (added.length === 0) return { added, removed, report: this.rebuild(touched) };
    this.changes++;
    this.reindex();
    for (const entry of added) {
      if (entry.drawn && this.farModelOf(entry.placeable) !== null) this.showFarModel(entry);
      entry.addRebuildKeys(touched, this.hasAntiStudCovers);
    }
    return { added, removed, report: this.rebuild(touched) };
  }

  listen(listener: TopsListener): void {
    this.topsListener = listener;
  }

  private reindex(): void {
    this.topsListener?.cleared();
    this.clearIndexes();
    for (const entry of this.entries) this.index(entry);
  }

  private clearIndexes(): void {
    this.live.clear();
    this.byChunk.clear();
    this.byFootprintChunk.clear();
    this.byAntiStudChunk.clear();
    this.byColumnChunk.clear();
    this.columnsByChunk.clear();
    this.byBoxChunk.clear();
  }

  touching(box: WorldBox, out: PlacedModel[]): void {
    out.length = 0;
    this.touchingInto(box, out);
  }

  touchingInto(box: WorldBox, out: PlacedModel[]): number {
    ++this.touchEpoch;
    this.touchBox = box;
    this.touchOut = out;
    this.touchCount = 0;
    const x0 = Math.floor((box.minX - STUD_LDU) / CHUNK_LDU);
    const x1 = Math.floor((box.maxX + STUD_LDU) / CHUNK_LDU);
    const z0 = Math.floor((box.minZ - STUD_LDU) / CHUNK_LDU);
    const z1 = Math.floor((box.maxZ + STUD_LDU) / CHUNK_LDU);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        assertChunkInRange(cx, cz);
        this.columnsByChunk.get(cx)?.get(cz)?.forEach(this.touchEntry);
      }
    }
    this.touchBox = NO_TOUCH_BOX;
    this.touchOut = NO_TOUCH_OUT;
    return this.touchCount;
  }

  over(box: WorldBox, out: PlacedModel[]): number {
    let count = 0;
    const epoch = ++this.touchEpoch;
    const edges = this.overEdges;
    edges[BOX_MIN_X] = box.minX;
    edges[BOX_MAX_X] = box.maxX;
    edges[BOX_MIN_Z] = box.minZ;
    edges[BOX_MAX_Z] = box.maxZ;
    const x0 = chunkOfAt(edges, BOX_MIN_X);
    const x1 = chunkOfAt(edges, BOX_MAX_X);
    const z1 = chunkOfAt(edges, BOX_MAX_Z);
    for (let cz = chunkOfAt(edges, BOX_MIN_Z); cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const entries = this.byBoxChunk.get(cx)?.get(cz) ?? NO_ENTRIES;
        for (let e = 0; e < entries.length; e++) {
          const entry = entries[e];
          if (!entry || entry.touchedIn === epoch) continue;
          entry.touchedIn = epoch;
          const other = entry.box;
          if (
            other.minX <= box.maxX &&
            box.minX <= other.maxX &&
            other.minZ <= box.maxZ &&
            box.minZ <= other.maxZ
          ) {
            out[count++] = entry;
          }
        }
      }
    }
    return count;
  }

  contains(model: PlacedModel): boolean {
    return model instanceof PlacedEntry && this.live.has(model);
  }

  studTotals(): StudTotals {
    let drawn = 0;
    let culledUnderFootprints = 0;
    for (const studs of this.chunkStuds.values()) {
      drawn += studs.drawn;
      culledUnderFootprints += studs.culled;
    }
    let culledInsideModels: number | null = 0;
    for (const entry of this.entries) {
      const covered = entry.placeable.bakedCoveredStuds;
      culledInsideModels =
        covered === null || culledInsideModels === null ? null : culledInsideModels + covered;
    }
    return { drawn, culledInsideModels, culledUnderFootprints };
  }

  private indexCulling(key: number, chunkX: number, chunkZ: number): void {
    const cellX0 = chunkX * CHUNK_STUDS - CULLING_BORDER_CELLS;
    const cellZ0 = chunkZ * CHUNK_STUDS - CULLING_BORDER_CELLS;
    this.footprints.reset(cellX0, cellZ0, CULLING_WINDOW_CELLS, CULLING_WINDOW_CELLS);
    this.columns.reset(cellX0, cellZ0, CULLING_WINDOW_CELLS, CULLING_WINDOW_CELLS);
    const covers = this.byFootprintChunk.get(key);
    if (!covers || covers.size === 0) return;
    covers.forEach(this.indexFootprints);
    this.footprints.startFilling();
    covers.forEach(this.indexFootprints);
    this.footprints.seal();
    this.indexClosers(chunkX, chunkZ);
    this.columns.startFilling();
    this.indexClosers(chunkX, chunkZ);
    this.columns.seal();
  }

  private indexClosers(chunkX: number, chunkZ: number): void {
    this.cullingEpoch++;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        this.byColumnChunk.get(chunkKey(chunkX + dx, chunkZ + dz))?.forEach(this.indexColumns);
      }
    }
  }

  addAll(placements: ReadonlyArray<PlacementSource>): RebuildReport {
    const keys = new Set<number>();
    for (const { placement, handle, placeable } of placements) {
      this.insert(placement, handle, placeable).addRebuildKeys(keys, this.hasAntiStudCovers);
    }
    return this.rebuild([...keys].toSorted((a, b) => a - b));
  }

  clear(): void {
    this.topsListener?.cleared();
    for (const entry of this.entries) this.backend.setFarModel(entry.id, null);
    for (const key of new Set([...this.byChunk.keys(), ...this.chunkStuds.keys()])) {
      this.backend.deleteChunk(key);
    }
    this.clearIndexes();
    this.chunkStuds.clear();
    this.planChunks.clear();
    this.entries.length = 0;
    this.entriesById.clear();
    this.viewHiddenEntries.clear();
    this.copies.clear();
    this.changes++;
  }

  private insert(
    placement: PlacementRef,
    handle: PlacementHandle,
    placeable: Placeable,
    drawFarModel = true,
  ): PlacedEntry {
    const order = this.orders.get(placement) ?? this.nextOrder++;
    this.orders.set(placement, order);
    const entry = new PlacedEntry(
      this.nextId++,
      order,
      placement,
      handle,
      placeable,
      this.chunkOrigins,
      this.carriedTrack,
      this.planShapes,
    );
    entry.drawn = this.drawable(entry);
    this.entries.push(entry);
    this.entriesById.set(entry.id, entry);
    this.copies.add(placeable);
    this.changes++;
    if (drawFarModel && entry.drawn && this.farModelOf(placeable) !== null)
      this.showFarModel(entry);
    this.index(entry);
    if (entry.drawn) this.planChunks.add(entry);
    return entry;
  }

  private index(entry: PlacedEntry): void {
    this.live.add(entry);
    const { chunks } = entry;
    for (let row = 0; row < chunks.length; row++) {
      const key = chunks.keyAt(row);
      if (chunks.contributes(row)) addTo(this.byChunk, key, entry);
      if (chunks.hasFootprint(row)) addTo(this.byFootprintChunk, key, entry);
      if (chunks.hasAntiStudFootprint(row)) addTo(this.byAntiStudChunk, key, entry);
      if (chunks.hasColumns(row)) this.addColumns(key, entry);
    }
    this.forBoxChunks(entry, (cx, cz) => {
      let column = this.byBoxChunk.get(cx);
      if (!column) {
        column = new Map();
        this.byBoxChunk.set(cx, column);
      }
      const models = column.get(cz);
      if (models) models.push(entry);
      else column.set(cz, [entry]);
    });
    this.topsListener?.placed(entry);
  }

  private addColumns(key: number, entry: PlacedEntry): void {
    let columns = this.byColumnChunk.get(key);
    if (!columns) {
      columns = new Set();
      this.byColumnChunk.set(key, columns);
      const chunkX = chunkXOfKey(key);
      let row = this.columnsByChunk.get(chunkX);
      if (!row) {
        row = new Map();
        this.columnsByChunk.set(chunkX, row);
      }
      row.set(chunkZOfKey(key), columns);
    }
    columns.add(entry);
  }

  private forBoxChunks(entry: PlacedEntry, visit: (chunkX: number, chunkZ: number) => void): void {
    const { box } = entry;
    const x1 = chunkOf(box.maxX);
    const z1 = chunkOf(box.maxZ);
    for (let cz = chunkOf(box.minZ); cz <= z1; cz++) {
      for (let cx = chunkOf(box.minX); cx <= x1; cx++) visit(cx, cz);
    }
  }

  private detach(handle: PlacementHandle, drawFarModel = true): PlacedEntry {
    const index = this.entries.findIndex((entry) => entry.handle === handle);
    const entry = this.entries[index];
    if (!entry) throw new Error("placement is not in this world view");
    this.entries.splice(index, 1);
    this.entriesById.delete(entry.id);
    this.copies.remove(entry.placeable);
    this.changes++;
    this.live.delete(entry);
    this.planChunks.remove(entry);
    if (drawFarModel) this.backend.setFarModel(entry.id, null);
    const { chunks } = entry;
    for (let row = 0; row < chunks.length; row++) {
      const key = chunks.keyAt(row);
      this.byChunk.get(key)?.delete(entry);
      this.byFootprintChunk.get(key)?.delete(entry);
      this.byAntiStudChunk.get(key)?.delete(entry);
      this.byColumnChunk.get(key)?.delete(entry);
    }
    this.forBoxChunks(entry, (cx, cz) => {
      const column = this.byBoxChunk.get(cx);
      const models = column?.get(cz);
      const at = models?.indexOf(entry) ?? -1;
      if (!column || !models || at < 0) return;
      models.splice(at, 1);
      if (models.length > 0) return;
      column.delete(cz);
      if (column.size === 0) this.byBoxChunk.delete(cx);
    });
    this.topsListener?.removed(entry);
    return entry;
  }

  private rebuild(keys: Iterable<number>): RebuildReport {
    let chunks = 0;
    let instances = 0;
    let studs = 0;
    for (const key of keys) {
      const built = this.rebuildChunk(key);
      chunks++;
      instances += built.count;
      studs += built.studs.count;
    }
    this.planChunks.flush();
    return { chunks, instances, studs };
  }

  private rebuildChunk(key: number): ChunkInstances {
    const origin = this.chunkOrigins.get(key);
    if (!origin) throw new Error(`chunk ${key} has no recorded origin`);
    const [chunkX, chunkZ] = origin;
    this.chunkEntryCount = 0;
    this.byChunk.get(key)?.forEach(this.collectDrawn);
    const entries = this.chunkEntries;
    const entryCount = this.chunkEntryCount;
    sortInPlace(entries, entryCount);
    this.indexCulling(key, chunkX, chunkZ);
    let partCount = 0;
    let studsBefore = 0;
    for (let e = 0; e < entryCount; e++) {
      const chunks = entries[e]?.chunks;
      if (!chunks) continue;
      const row = chunks.rowOf(key);
      partCount += chunks.partCountAt(row);
      studsBefore += chunks.studCountAt(row);
    }
    const chunk = this.scratch;
    chunk.reserve(partCount, studsBefore);
    const { partIndex, colorIndex, matrices, voxelized, owners, studOwners } = chunk;
    const { selectedParts, selectedStuds } = chunk;
    const studs = chunk.studs;
    let partSlot = 0;
    let studSlot = 0;
    for (let e = 0; e < entryCount; e++) {
      const entry = entries[e];
      if (!entry) continue;
      const row = entry.chunks.rowOf(key);
      const { parts, studs: placedStuds } = entry.placeable;
      const firstPart = partSlot;
      partSlot = entry.writeParts(row, chunkX, chunkZ, matrices, partSlot, selectedParts);
      const painted = this.paint.indexOf(entry.handle.owner, entry.handle.group);
      const voxel = this.drawnFarModel(entry) === null ? 0 : 1;
      const owner = this.planChunks.ownerOf(entry.placeable, entry.id);
      for (let slot = firstPart; slot < partSlot; slot++) {
        const i = selectedParts[slot] ?? 0;
        partIndex[slot] = parts.partIndex[i] ?? 0;
        colorIndex[slot] = painted === UNPAINTED_INDEX ? (parts.colorIndex[i] ?? 0) : painted;
        voxelized[slot] = voxel;
        owners[slot] = owner;
      }
      const firstStud = studSlot;
      studSlot = entry.writeDrawnStuds(
        row,
        chunkX,
        chunkZ,
        this.footprints,
        this.columns,
        studs.matrices,
        studSlot,
        selectedStuds,
      );
      for (let slot = firstStud; slot < studSlot; slot++) {
        const i = selectedStuds[slot] ?? 0;
        studs.primitiveIndex[slot] = placedStuds.primitiveIndex[i] ?? 0;
        studs.colorIndex[slot] =
          painted === UNPAINTED_INDEX ? (placedStuds.colorIndex[i] ?? 0) : painted;
        const studPart = studPartsOf(placedStuds)?.[i];
        studOwners[slot] =
          owner !== 0
            ? owner
            : studPart === undefined
              ? 0
              : (STUD_OF_UNOWNED_PART | studPart) >>> 0;
      }
    }
    for (let e = 0; e < entryCount; e++) entries[e] = undefined;
    chunk.originX = chunkX * CHUNK_LDU;
    chunk.originZ = chunkZ * CHUNK_LDU;
    chunk.count = partSlot;
    studs.count = studSlot;
    if (partSlot === 0 && studSlot === 0) {
      this.backend.deleteChunk(key);
      this.chunkStuds.delete(key);
      return chunk;
    }
    const tally = this.chunkStuds.get(key);
    if (tally) {
      tally.drawn = studSlot;
      tally.culled = studsBefore - studSlot;
    } else {
      this.chunkStuds.set(key, { drawn: studSlot, culled: studsBefore - studSlot });
    }
    this.backend.setChunk(key, chunk);
    return chunk;
  }
}
