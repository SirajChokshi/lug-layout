import { SIXTEENTHS_PER_LDU, isRot90 } from "@brr/math";
import {
  LIVE_ROAD_VIEW,
  ROAD_FIT_WORDS,
  ROAD_FOOTPRINT_WORDS,
  ROAD_MEETING_WORDS,
  ROAD_REFILL_TILE_WORDS,
  ROAD_REPORT_HEADER_WORDS,
  ROAD_SEGMENT_WORDS,
  ROAD_SNAP_WORDS,
  ROAD_STREET_SIDE_WORDS,
  type KernelPose,
  type LayoutKernel,
  type RoadCellVolumes,
  type RoadHeldColumns,
  type RoadKernelPose,
  type RoadPlacedBox,
} from "./layout-kernel.ts";
import type {
  RoadEdgeSegment,
  RoadJoinReport,
  RoadPlacement,
  RoadSide,
  RoadSurface,
} from "./road-joins.ts";

export { LIVE_ROAD_VIEW };
export type { RoadCellVolumes, RoadHeldColumns, RoadKernelPose };

export interface StreetSide {
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly topLdu: number;
}

export interface RoadFitCounts {
  metCells: number;
  equalCells: number;
  joinedCells: number;
  joinedRoadCells: number;
  mismatchedCells: number;
  overlappingCells: number;
}

export interface RoadMeetingRows {
  rows: number;
  readonly partner: Int32Array;
  readonly continues: Int32Array;
  readonly level: Int32Array;
  readonly mismatched: Int32Array;
  readonly ends: Int32Array;
  readonly stepped: Int32Array;
  readonly stepSixteenths: Int32Array;
  readonly unevenSteps: Uint8Array;
}

const FIRST_SNAPS = 16;
const CROSSING_SNAP_WORDS = 6;

export interface CrossingSnap {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
  readonly trackJoins: number;
  readonly roadCells: number;
}

function grownInts(from: Int32Array, length: number): Int32Array<ArrayBuffer> {
  const to = new Int32Array(length);
  to.set(from);
  return to;
}

export class RoadSnaps {
  count = 0;
  x = new Int32Array(FIRST_SNAPS);
  z = new Int32Array(FIRST_SNAPS);
  rot = new Int32Array(FIRST_SNAPS);
  metCells = new Int32Array(FIRST_SNAPS);
  joinedCells = new Int32Array(FIRST_SNAPS);
  joinedRoadCells = new Int32Array(FIRST_SNAPS);

  reserve(count: number): void {
    if (this.x.length >= count) return;
    const length = Math.max(count, 2 * this.x.length);
    this.x = grownInts(this.x, length);
    this.z = grownInts(this.z, length);
    this.rot = grownInts(this.rot, length);
    this.metCells = grownInts(this.metCells, length);
    this.joinedCells = grownInts(this.joinedCells, length);
    this.joinedRoadCells = grownInts(this.joinedRoadCells, length);
  }
}

export const NO_REFILL = -1;

export class RefillTiles {
  count = 0;
  plate = new Int32Array(FIRST_SNAPS);
  x = new Int32Array(FIRST_SNAPS);
  z = new Int32Array(FIRST_SNAPS);
  rot = new Int32Array(FIRST_SNAPS);

  reserve(count: number): void {
    if (this.x.length >= count) return;
    const length = Math.max(count, 2 * this.x.length);
    this.plate = grownInts(this.plate, length);
    this.x = grownInts(this.x, length);
    this.z = grownInts(this.z, length);
    this.rot = grownInts(this.rot, length);
  }
}

export interface RoadHeight {
  readonly fixedYLdu: number | null;
  readonly tablePlates: number;
}

export interface RoadTurns {
  readonly preferredRot: number;
  readonly direction: number;
  readonly turns: number;
}

export type LiftVerdict = "apart" | "covered" | "exposed";

const SIDES: ReadonlyArray<RoadSide> = ["minX", "maxX", "minZ", "maxZ"];
const SIDE_OUTWARD_X: ReadonlyArray<number> = [-1, 1, 0, 0];
const SIDE_OUTWARD_Z: ReadonlyArray<number> = [0, 0, -1, 1];
const streetSidesOf = new WeakMap<RoadSurface, ReadonlyArray<StreetSide>>();
const STATUSES = ["joined", "open", "flush", "mismatch"] as const;
const VERDICTS: ReadonlyArray<LiftVerdict> = ["apart", "covered", "exposed"];
const FIRST_KEY = 1;

function wholeLdu(value: number): boolean {
  return Number.isInteger(value) && (value | 0) === value;
}

function checkedPose(placement: RoadPlacement): RoadPlacement {
  const { x, z, yLdu, rot } = placement;
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
  if (!wholeLdu(x) || !wholeLdu(z) || !wholeLdu(yLdu)) {
    throw new RangeError(`road pose ${x}, ${yLdu}, ${z} is not whole LDU`);
  }
  if (!wholeLdu(yLdu * SIXTEENTHS_PER_LDU)) {
    throw new RangeError(`road height ${yLdu} LDU is beyond what sixteenths of an LDU can hold`);
  }
  return placement;
}

function checkedSurface(surface: RoadSurface): RoadSurface {
  if (!Number.isInteger(surface.minX) || !Number.isInteger(surface.minZ)) {
    throw new RangeError(`surface origin ${surface.minX}, ${surface.minZ} is not whole LDU`);
  }
  return surface;
}

interface KernelRoads {
  readonly worldDrops: FinalizationRegistry<number>;
  readonly surfaceDrops: FinalizationRegistry<number>;
  readonly surfaces: WeakMap<RoadSurface, number>;
  readonly crossingColumns: WeakMap<
    RoadSurface,
    { readonly columns: RoadHeldColumns; sent: boolean }
  >;
  nextSurface: number;
}

const kernelRoads = new WeakMap<LayoutKernel, KernelRoads>();

function roadsOf(kernel: LayoutKernel): KernelRoads {
  let roads = kernelRoads.get(kernel);
  if (roads === undefined) {
    roads = {
      worldDrops: kernel.finalizer<number>((handle) => kernel.roadsDrop(handle)),
      surfaceDrops: kernel.finalizer<number>((key) => kernel.roadsSurfaceUnload(key)),
      surfaces: new WeakMap(),
      crossingColumns: new WeakMap(),
      nextSurface: FIRST_KEY,
    };
    kernelRoads.set(kernel, roads);
  }
  return roads;
}

export interface RoadWorld {
  newKey(): number;
  body(key: number, boxes: ArrayLike<number>, count: number, road: boolean): void;
  dropBody(key: number): void;
  place(id: number, body: number, pose: KernelPose, box: RoadPlacedBox): void;
  unplace(id: number): boolean;
  unplaceAll(): void;
  add(placement: RoadPlacement): void;
  remove(id: number): void;
  clear(): void;
  touch(minCellX: number, minCellZ: number, maxCellX: number, maxCellZ: number): void;
  report(): RoadJoinReport;
  view(exempt: ArrayLike<number>, count: number, carryLdu: number): number;
  dropView(view: number): void;
  fit(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts;
  cleanFit(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts | null;
  cleanContact(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts | null;
  overlap(view: number, held: RoadPlacement, enough: number): number;
  describe(
    view: number,
    candidate: RoadPlacement,
    surroundings: boolean,
    into: RoadMeetingRows,
  ): RoadMeetingRows;
  snaps(
    view: number,
    surface: RoadSurface,
    turns: RoadTurns,
    cursorX: number,
    cursorZ: number,
    height: RoadHeight,
    into: RoadSnaps,
  ): RoadSnaps;
  crossing(
    view: number,
    surface: RoadSurface,
    columns: RoadHeldColumns,
    cursor: RoadKernelPose,
  ): ReadonlyArray<CrossingSnap>;
  streetSides(surface: RoadSurface): ReadonlyArray<StreetSide>;
  resting(x: number, z: number, tablePlates: number): number;
  lift(
    held: RoadCellVolumes,
    pose: KernelPose,
    footprints: Uint32Array,
    footprintCount: number,
    steps: Int32Array,
    stepCount: number,
    out: Uint8Array,
  ): void;
  refill(
    held: RoadCellVolumes,
    pose: KernelPose,
    lifted: Uint32Array,
    liftedCount: number,
    plates: ReadonlyArray<RoadCellVolumes>,
    steps: Int32Array,
    stepCount: number,
    into: RefillTiles,
  ): number;
  footprint(
    volumes: RoadCellVolumes,
    x: number,
    z: number,
    rot: number,
    out: Uint32Array,
    at: number,
  ): void;
}

export function liftVerdictOf(code: number): LiftVerdict {
  return VERDICTS[code] ?? "apart";
}

export class KernelRoadWorld implements RoadWorld {
  readonly handle: number;
  private readonly roads: KernelRoads;
  private readonly cellKeys = new WeakMap<RoadCellVolumes, number>();
  private nextKey = FIRST_KEY;
  private readonly refillKeys: number[] = [];
  private readonly dropCells: FinalizationRegistry<number>;

  constructor(private readonly kernel: LayoutKernel) {
    const handle = kernel.roadsNew();
    this.handle = handle;
    this.roads = roadsOf(kernel);
    this.roads.worldDrops.register(this, handle, this);
    this.dropCells = kernel.finalizer<number>((key) => kernel.roadsCellsUnload(handle, key));
  }

  dispose(): void {
    this.roads.worldDrops.unregister(this);
    if (this.kernel.answers()) this.kernel.roadsDrop(this.handle);
  }

  surfaceKey(surface: RoadSurface): number {
    const roads = this.roads;
    const known = roads.surfaces.get(surface);
    if (known !== undefined) return known;
    const key = roads.nextSurface++;
    this.kernel.roadsSurface(key, checkedSurface(surface));
    roads.surfaces.set(surface, key);
    roads.surfaceDrops.register(surface, key);
    return key;
  }

  streetSides(surface: RoadSurface): ReadonlyArray<StreetSide> {
    const known = streetSidesOf.get(surface);
    if (known !== undefined) return known;
    const count = this.kernel.roadsStreetSides(this.surfaceKey(surface));
    const words = this.kernel.outSignedWords();
    const start = this.kernel.outAt();
    const sides: StreetSide[] = [];
    for (let at = start; at < start + count; at += ROAD_STREET_SIDE_WORDS) {
      const code = words[at] ?? 0;
      sides.push({
        outwardX: SIDE_OUTWARD_X[code] ?? 0,
        outwardZ: SIDE_OUTWARD_Z[code] ?? 0,
        line: words[at + 1] ?? 0,
        from: words[at + 2] ?? 0,
        to: words[at + 3] ?? 0,
        topLdu: (words[at + 4] ?? 0) / SIXTEENTHS_PER_LDU,
      });
    }
    streetSidesOf.set(surface, sides);
    return sides;
  }

  cellsKey(volumes: RoadCellVolumes): number {
    const known = this.cellKeys.get(volumes);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.kernel.roadsCells(this.handle, key, volumes);
    this.cellKeys.set(volumes, key);
    this.dropCells.register(volumes, key);
    return key;
  }

  newKey(): number {
    return this.nextKey++;
  }

  body(key: number, boxes: ArrayLike<number>, count: number, road: boolean): void {
    this.kernel.roadsBody(this.handle, key, boxes, count, road);
  }

  dropBody(key: number): void {
    this.kernel.roadsBodyUnload(this.handle, key);
  }

  place(id: number, body: number, pose: KernelPose, box: RoadPlacedBox): void {
    this.kernel.roadsPlace(this.handle, id, body, pose, box);
  }

  unplace(id: number): boolean {
    return this.kernel.roadsUnplace(this.handle, id);
  }

  unplaceAll(): void {
    this.kernel.roadsUnplaceAll(this.handle);
  }

  add(placement: RoadPlacement): void {
    const key = this.surfaceKey(placement.surface);
    this.kernel.roadsAdd(this.handle, placement.id, key, checkedPose(placement));
  }

  remove(id: number): void {
    this.kernel.roadsRemove(this.handle, id);
  }

  clear(): void {
    this.kernel.roadsClear(this.handle);
  }

  touch(minCellX: number, minCellZ: number, maxCellX: number, maxCellZ: number): void {
    this.kernel.roadsTouch(this.handle, minCellX, minCellZ, maxCellX, maxCellZ);
  }

  report(): RoadJoinReport {
    this.kernel.roadsReport(this.handle);
    const words = this.kernel.outSignedWords();
    let at = this.kernel.outAt();
    const placements = words[at] ?? 0;
    const joinedCells = words[at + 1] ?? 0;
    const openCells = words[at + 2] ?? 0;
    const flushCells = words[at + 3] ?? 0;
    const mismatchedCells = words[at + 4] ?? 0;
    const overlapCount = words[at + 5] ?? 0;
    const segmentCount = words[at + 6] ?? 0;
    at += ROAD_REPORT_HEADER_WORDS;
    const placementCells = Int32Array.from(words.subarray(at, at + 2 * placements));
    at += 2 * placements;
    const overlaps: Array<readonly [number, number]> = [];
    for (let o = 0; o < overlapCount; o++, at += 2) {
      overlaps.push([words[at] ?? 0, words[at + 1] ?? 0]);
    }
    const segments: RoadEdgeSegment[] = [];
    const endedSegments = new Uint8Array(segmentCount);
    for (let s = 0; s < segmentCount; s++, at += ROAD_SEGMENT_WORDS) {
      segments.push({
        placement: words[at] ?? 0,
        side: SIDES[words[at + 1] ?? 0] ?? "minX",
        line: words[at + 2] ?? 0,
        from: words[at + 3] ?? 0,
        to: words[at + 4] ?? 0,
        topLdu: (words[at + 5] ?? 0) / SIXTEENTHS_PER_LDU,
        status: STATUSES[words[at + 6] ?? 0] ?? "joined",
      });
      endedSegments[s] = words[at + 7] ?? 0;
    }
    return {
      placements,
      joinedCells,
      openCells,
      flushCells,
      mismatchedCells,
      placementCells,
      overlaps,
      segments,
      endedSegments,
    };
  }

  view(exempt: ArrayLike<number>, count: number, carryLdu: number): number {
    return this.kernel.roadsView(this.handle, exempt, count, carryLdu);
  }

  dropView(view: number): void {
    this.kernel.roadsViewDrop(this.handle, view);
  }

  fit(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts {
    const key = this.surfaceKey(candidate.surface);
    this.kernel.roadsFit(this.handle, view, key, checkedPose(candidate));
    return this.readFit(into);
  }

  cleanFit(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts | null {
    return this.clean(view, candidate, into, false);
  }

  cleanContact(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts | null {
    return this.clean(view, candidate, into, true);
  }

  private clean(
    view: number,
    candidate: RoadPlacement,
    into: RoadFitCounts,
    contact: boolean,
  ): RoadFitCounts | null {
    const key = this.surfaceKey(candidate.surface);
    if (this.kernel.roadsClean(this.handle, view, key, checkedPose(candidate), contact)) {
      return this.readFit(into);
    }
    into.metCells = 0;
    into.equalCells = 0;
    into.joinedCells = 0;
    into.joinedRoadCells = 0;
    into.mismatchedCells = 0;
    into.overlappingCells = 0;
    return null;
  }

  private readFit(into: RoadFitCounts): RoadFitCounts {
    const words = this.kernel.outSignedWords();
    const at = this.kernel.outAt();
    into.metCells = words[at] ?? 0;
    into.equalCells = words[at + 1] ?? 0;
    into.joinedCells = words[at + 2] ?? 0;
    into.joinedRoadCells = words[at + 3] ?? 0;
    into.mismatchedCells = words[at + 4] ?? 0;
    into.overlappingCells = words[at + ROAD_FIT_WORDS - 1] ?? 0;
    return into;
  }

  overlap(view: number, held: RoadPlacement, enough: number): number {
    const key = this.surfaceKey(held.surface);
    return this.kernel.roadsOverlap(this.handle, view, key, checkedPose(held), enough);
  }

  describe(
    view: number,
    candidate: RoadPlacement,
    surroundings: boolean,
    into: RoadMeetingRows,
  ): RoadMeetingRows {
    const key = this.surfaceKey(candidate.surface);
    const rows = this.kernel.roadsDescribe(
      this.handle,
      view,
      key,
      checkedPose(candidate),
      surroundings,
    );
    const words = this.kernel.outSignedWords();
    const at = this.kernel.outAt();
    into.rows = rows;
    for (let row = 0; row < rows; row++) {
      const w = at + row * ROAD_MEETING_WORDS;
      into.partner[row] = words[w] ?? 0;
      into.continues[row] = words[w + 1] ?? 0;
      into.level[row] = words[w + 2] ?? 0;
      into.mismatched[row] = words[w + 3] ?? 0;
      into.ends[row] = words[w + 4] ?? 0;
      into.stepped[row] = words[w + 5] ?? 0;
      into.stepSixteenths[row] = words[w + 6] ?? 0;
      into.unevenSteps[row] = words[w + 7] ?? 0;
    }
    return into;
  }

  snaps(
    view: number,
    surface: RoadSurface,
    turns: RoadTurns,
    cursorX: number,
    cursorZ: number,
    height: RoadHeight,
    into: RoadSnaps,
  ): RoadSnaps {
    if (!isRot90(turns.preferredRot)) {
      throw new Error(`rotation ${turns.preferredRot} is not a quarter turn 0-3`);
    }
    const key = this.surfaceKey(surface);
    const count = this.kernel.roadsSnaps(
      this.handle,
      view,
      key,
      turns,
      cursorX,
      cursorZ,
      height.fixedYLdu,
      height.tablePlates,
    );
    const words = this.kernel.outSignedWords();
    const at = this.kernel.outAt();
    into.reserve(count);
    for (let s = 0; s < count; s++) {
      const w = at + s * ROAD_SNAP_WORDS;
      into.x[s] = words[w] ?? 0;
      into.z[s] = words[w + 1] ?? 0;
      into.rot[s] = words[w + 2] ?? 0;
      into.metCells[s] = words[w + 3] ?? 0;
      into.joinedCells[s] = words[w + 4] ?? 0;
      into.joinedRoadCells[s] = words[w + 5] ?? 0;
    }
    into.count = count;
    return into;
  }

  registerCrossing(surface: RoadSurface, columns: RoadHeldColumns): void {
    this.roads.crossingColumns.set(surface, { columns, sent: false });
  }

  crossing(
    view: number,
    surface: RoadSurface,
    columns: RoadHeldColumns | null,
    cursor: RoadKernelPose,
  ): ReadonlyArray<CrossingSnap> {
    const key = this.surfaceKey(surface);
    const sent = this.roads.crossingColumns.get(surface)?.columns;
    const same =
      sent !== undefined &&
      columns !== null &&
      sent.minX === columns.minX &&
      sent.minZ === columns.minZ &&
      sent.columns === columns.columns &&
      sent.rows === columns.rows &&
      sent.start === columns.start &&
      sent.heights === columns.heights &&
      sent.upSixteenths === columns.upSixteenths;
    if (columns !== null && !same) this.registerCrossing(surface, columns);
    const registered = this.roads.crossingColumns.get(surface);
    if (registered === undefined) throw new RangeError("the held model's cells weren't sent");
    const count = this.kernel.roadsCrossing(
      this.handle,
      view,
      key,
      cursor,
      registered.sent ? null : registered.columns,
    );
    registered.sent = true;
    const words = this.kernel.outSignedWords();
    const at = this.kernel.outAt();
    const snaps: CrossingSnap[] = [];
    for (let s = 0; s < count; s++) {
      const w = at + s * CROSSING_SNAP_WORDS;
      snaps.push({
        x: words[w] ?? 0,
        z: words[w + 1] ?? 0,
        yPlates: words[w + 2] ?? 0,
        rot: words[w + 3] ?? 0,
        trackJoins: words[w + 4] ?? 0,
        roadCells: words[w + 5] ?? 0,
      });
    }
    return snaps;
  }

  resting(x: number, z: number, tablePlates: number): number {
    return this.kernel.roadsResting(this.handle, x, z, tablePlates);
  }

  lift(
    held: RoadCellVolumes,
    pose: KernelPose,
    footprints: Uint32Array,
    footprintCount: number,
    steps: Int32Array,
    stepCount: number,
    out: Uint8Array,
  ): void {
    const key = this.cellsKey(held);
    const count = this.kernel.roadsLift(
      this.handle,
      key,
      pose,
      footprints,
      footprintCount,
      steps,
      stepCount,
    );
    const words = this.kernel.outSignedWords();
    const at = this.kernel.outAt();
    for (let v = 0; v < count; v++) out[v] = words[at + v] ?? 0;
  }

  refill(
    held: RoadCellVolumes,
    pose: KernelPose,
    lifted: Uint32Array,
    liftedCount: number,
    plates: ReadonlyArray<RoadCellVolumes>,
    steps: Int32Array,
    stepCount: number,
    into: RefillTiles,
  ): number {
    const keys = this.refillKeys;
    keys.length = plates.length;
    for (let p = 0; p < plates.length; p++) keys[p] = this.cellsKey(plates[p] ?? held);
    const count = this.kernel.roadsRefill(
      this.handle,
      this.cellsKey(held),
      pose,
      lifted,
      liftedCount,
      keys,
      steps,
      stepCount,
    );
    into.count = 0;
    if (count === 0) return NO_REFILL;
    const words = this.kernel.outSignedWords();
    const at = this.kernel.outAt();
    const tiles = (count - 1) / ROAD_REFILL_TILE_WORDS;
    into.reserve(tiles);
    for (let t = 0; t < tiles; t++) {
      const w = at + 1 + t * ROAD_REFILL_TILE_WORDS;
      into.plate[t] = words[w] ?? 0;
      into.x[t] = words[w + 1] ?? 0;
      into.z[t] = words[w + 2] ?? 0;
      into.rot[t] = words[w + 3] ?? 0;
    }
    into.count = tiles;
    return words[at] ?? NO_REFILL;
  }

  footprint(
    volumes: RoadCellVolumes,
    x: number,
    z: number,
    rot: number,
    out: Uint32Array,
    at: number,
  ): void {
    const key = this.cellsKey(volumes);
    const w = at * ROAD_FOOTPRINT_WORDS;
    out[w] = key % 2 ** 32;
    out[w + 1] = Math.floor(key / 2 ** 32);
    out[w + 2] = x;
    out[w + 3] = z;
    out[w + 4] = rot;
  }

  static verdictOf(code: number): LiftVerdict {
    return liftVerdictOf(code);
  }
}
