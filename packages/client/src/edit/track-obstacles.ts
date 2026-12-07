import { STUD_LDU, chunkKey, chunkOf } from "@brr/math";
import type { Subject } from "@brr/schema/outcome";
import { modelSubject, sameSubject, trainSubject } from "../outcomes/reason-subjects.ts";
import { BOX_FLOATS } from "./local-box.ts";
import {
  posedBox,
  posedPartBoxes,
  posedSeatsStudAt,
  writeFlatTopsAt,
  type PlacedModel,
} from "./placed-chunks.ts";
import type { Placeable } from "./placeable.ts";

const CELL_KEY_STRIDE = 2 ** 26;
const CELL_KEY_OFFSET = 2 ** 25;
const HALF_STUD_LDU = STUD_LDU / 2;
const SEATED_TOP = 1;
export const NO_SEAT_OWNER = -1;
export const OBSTACLE_RECT_FLOATS = 4;

export type SupportModel = Pick<
  PlacedModel,
  "placeable" | "box" | "seatsStudAt" | "flatTopsAt" | "worldPartBoxes"
> &
  Partial<Pick<PlacedModel, "handle">>;

export function supportModelAt(
  placeable: Placeable,
  x: number,
  z: number,
  yLdu: number,
  rot: number,
): SupportModel {
  return {
    placeable,
    box: posedBox(placeable.box, x, z, yLdu, rot),
    seatsStudAt: (cellX, cellZ, baseLdu) =>
      posedSeatsStudAt(placeable, x, z, rot, yLdu, cellX, cellZ, baseLdu),
    flatTopsAt: (baseLdu, out) => writeFlatTopsAt(placeable, x, z, rot, yLdu, baseLdu, out),
    worldPartBoxes: () => posedPartBoxes(placeable.partBoxes, x, z, yLdu, rot),
  };
}

export interface StudSeats {
  has(cellKey: number): boolean;
}

export type ObstacleKind = "solid" | "unseated";

export interface TrackObstacles {
  readonly rects: Float64Array;
  readonly owners: Int32Array;
  readonly unseated: Uint8Array;
  readonly outlines: ReadonlyArray<Float64Array>;
  readonly outlineOwners: Int32Array;
  readonly blockers: ReadonlyArray<Subject>;
  readonly seats: StudSeats;
  readonly flatTops: Float64Array;
  readonly flatTopOwners: Int32Array;
}

export const NO_TRACK_OBSTACLES: TrackObstacles = {
  rects: new Float64Array(0),
  owners: new Int32Array(0),
  unseated: new Uint8Array(0),
  outlines: [],
  outlineOwners: new Int32Array(0),
  blockers: [],
  seats: new Set(),
  flatTops: new Float64Array(0),
  flatTopOwners: new Int32Array(0),
};

export interface SolidOutline {
  readonly outline: Float64Array;
  readonly label: string;
}

export interface StandingOutline extends SolidOutline {
  readonly railTopLdu: number;
  readonly topLdu: number;
}

export function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameOutlineList(a: ReadonlyArray<Float64Array>, b: ReadonlyArray<Float64Array>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const outline = a[i];
    const other = b[i];
    if (!outline || !other || !sameNumbers(outline, other)) return false;
  }
  return true;
}

function sameBlockers(a: ReadonlyArray<Subject>, b: ReadonlyArray<Subject>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameSubject(a[i], b[i])) return false;
  }
  return true;
}

export function sameObstacles(a: TrackObstacles, b: TrackObstacles): boolean {
  return (
    sameNumbers(a.rects, b.rects) &&
    sameNumbers(a.owners, b.owners) &&
    sameNumbers(a.unseated, b.unseated) &&
    sameNumbers(a.outlineOwners, b.outlineOwners) &&
    sameOutlineList(a.outlines, b.outlines) &&
    sameBlockers(a.blockers, b.blockers) &&
    sameSeats(a.seats, b.seats) &&
    sameNumbers(a.flatTops, b.flatTops) &&
    sameNumbers(a.flatTopOwners, b.flatTopOwners)
  );
}

export function withOutlines(
  obstacles: TrackObstacles,
  solids: ReadonlyArray<SolidOutline>,
): TrackObstacles {
  if (solids.length === 0) return obstacles;
  const base = obstacles.blockers.length;
  return {
    ...obstacles,
    outlines: [...obstacles.outlines, ...solids.map((solid) => solid.outline)],
    outlineOwners: Int32Array.from([...obstacles.outlineOwners, ...solids.map((_, k) => base + k)]),
    blockers: [...obstacles.blockers, ...solids.map((solid) => trainSubject(solid.label))],
  };
}

export function cellKey(cellX: number, cellZ: number): number {
  return (cellX + CELL_KEY_OFFSET) * CELL_KEY_STRIDE + (cellZ + CELL_KEY_OFFSET);
}

interface SeatingModel {
  readonly model: SupportModel;
  readonly owner: number;
}

const NO_SEATING: ReadonlyArray<SeatingModel> = [];

class LayoutSeats implements StudSeats {
  private readonly byChunk = new Map<number, SeatingModel[]>();
  private readonly models: SupportModel[] = [];

  constructor(
    models: ReadonlyArray<SupportModel>,
    private readonly baseLdu: number,
    owners: ReadonlyArray<number> | null,
  ) {
    models.forEach((model, index) => {
      const { box } = model;
      if (box.minY > baseLdu || box.maxY < baseLdu) return;
      this.models.push(model);
      const seating = { model, owner: owners?.[index] ?? index };
      for (let cz = chunkOf(box.minZ); cz <= chunkOf(box.maxZ); cz++) {
        for (let cx = chunkOf(box.minX); cx <= chunkOf(box.maxX); cx++) {
          const key = chunkKey(cx, cz);
          const inChunk = this.byChunk.get(key);
          if (inChunk) inChunk.push(seating);
          else this.byChunk.set(key, [seating]);
        }
      }
    });
  }

  has(key: number): boolean {
    return this.ownerAt(key) !== NO_SEAT_OWNER;
  }

  ownerAt(key: number): number {
    const cellX = Math.floor(key / CELL_KEY_STRIDE) - CELL_KEY_OFFSET;
    const cellZ = key - (cellX + CELL_KEY_OFFSET) * CELL_KEY_STRIDE - CELL_KEY_OFFSET;
    const chunk = chunkKey(
      chunkOf(cellX * STUD_LDU + HALF_STUD_LDU),
      chunkOf(cellZ * STUD_LDU + HALF_STUD_LDU),
    );
    for (const { model, owner } of this.byChunk.get(chunk) ?? NO_SEATING) {
      if (model.seatsStudAt(cellX, cellZ, this.baseLdu)) return owner;
    }
    return NO_SEAT_OWNER;
  }

  sameAs(other: LayoutSeats): boolean {
    if (other.baseLdu !== this.baseLdu || other.models.length !== this.models.length) return false;
    for (let i = 0; i < this.models.length; i++) {
      if (other.models[i] !== this.models[i]) return false;
    }
    return true;
  }
}

export function studSeats(
  models: ReadonlyArray<SupportModel>,
  baseLdu: number,
  owners: ReadonlyArray<number> | null = null,
): StudSeats {
  return new LayoutSeats(models, baseLdu, owners);
}

export function seatOwner(seats: StudSeats, key: number): number {
  return seats instanceof LayoutSeats ? seats.ownerAt(key) : NO_SEAT_OWNER;
}

export function sameSeats(a: StudSeats, b: StudSeats): boolean {
  return a === b || (a instanceof LayoutSeats && b instanceof LayoutSeats && a.sameAs(b));
}

class ObstacleList {
  private readonly rects: Record<ObstacleKind, number[]> = { solid: [], unseated: [] };
  private readonly owners: Record<ObstacleKind, number[]> = { solid: [], unseated: [] };

  push(
    owner: number,
    kind: ObstacleKind,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
  ): void {
    this.rects[kind].push(minX, minZ, maxX, maxZ);
    this.owners[kind].push(owner);
  }

  obstacles(
    blockers: ReadonlyArray<Subject>,
    seats: StudSeats,
    flatTops: ReadonlyArray<number> = [],
    flatTopOwners: ReadonlyArray<number> = [],
  ): TrackObstacles {
    const { solid, unseated } = this.owners;
    return {
      rects: Float64Array.from([...this.rects.solid, ...this.rects.unseated]),
      owners: Int32Array.from([...solid, ...unseated]),
      unseated: Uint8Array.from([...solid.map(() => 0), ...unseated.map(() => 1)]),
      outlines: [],
      outlineOwners: new Int32Array(0),
      blockers,
      seats,
      flatTops: Float64Array.from(flatTops),
      flatTopOwners: Int32Array.from(flatTopOwners),
    };
  }

  pushUnseated(
    owner: number,
    seats: StudSeats,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
  ): void {
    const cellX0 = Math.floor(minX / STUD_LDU);
    const cellX1 = Math.ceil(maxX / STUD_LDU);
    const cellZ0 = Math.floor(minZ / STUD_LDU);
    const cellZ1 = Math.ceil(maxZ / STUD_LDU);
    for (let cellZ = cellZ0; cellZ < cellZ1; cellZ++) {
      let runStart: number | null = null;
      for (let cellX = cellX0; cellX <= cellX1; cellX++) {
        const unseated = cellX < cellX1 && !seats.has(cellKey(cellX, cellZ));
        if (unseated && runStart === null) runStart = cellX;
        if (!unseated && runStart !== null) {
          this.push(
            owner,
            "unseated",
            Math.max(minX, runStart * STUD_LDU),
            Math.max(minZ, cellZ * STUD_LDU),
            Math.min(maxX, cellX * STUD_LDU),
            Math.min(maxZ, (cellZ + 1) * STUD_LDU),
          );
          runStart = null;
        }
      }
    }
  }
}

export function seatsPending(
  models: ReadonlyArray<SupportModel>,
  trackRange: readonly [number, number],
): boolean {
  const [bottom] = trackRange;
  return models.some((model) => {
    if (!model.placeable.studsPending) return false;
    const boxes = model.worldPartBoxes();
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if ((boxes[b + 4] ?? 0) === bottom) return true;
    }
    return false;
  });
}

export type ModelReach = (model: PlacedModel) => boolean;

export type TrackPartsOf<M extends SupportModel = PlacedModel> = (model: M) => ReadonlySet<number>;

export const EVERY_MODEL: ModelReach = () => true;

export const REACHES = 1;

export function trackObstacles(
  models: ReadonlyArray<PlacedModel>,
  trackRange: readonly [number, number],
  trackParts: TrackPartsOf,
  reaches: ModelReach = EVERY_MODEL,
): TrackObstacles {
  const reaching = new Uint8Array(models.length);
  for (let owner = 0; owner < models.length; owner++) {
    const model = models[owner];
    reaching[owner] = model && reaches(model) ? REACHES : 0;
  }
  return obstaclesOver(models, trackRange, trackParts, reaching);
}

export function obstaclesOver<M extends SupportModel>(
  models: ReadonlyArray<M>,
  trackRange: readonly [number, number],
  trackParts: TrackPartsOf<M>,
  reaching: Uint8Array,
): TrackObstacles {
  const [bottom, top] = trackRange;
  const owners: number[] = [];
  const reached: M[] = [];
  models.forEach((model, owner) => {
    if (reaching[owner] !== REACHES) return;
    owners.push(owner);
    reached.push(model);
  });
  const seats = studSeats(reached, bottom, owners);
  const list = new ObstacleList();
  const flatTops: number[] = [];
  const flatTopOwners: number[] = [];
  models.forEach((model, owner) => {
    if (reaching[owner] !== REACHES) return;
    if (model.box.maxY >= bottom && model.box.minY <= bottom) {
      const before = flatTops.length;
      model.flatTopsAt(bottom, flatTops);
      for (let at = before; at < flatTops.length; at += OBSTACLE_RECT_FLOATS)
        flatTopOwners.push(owner);
    }
    const boxes = model.worldPartBoxes();
    const track = trackParts(model);
    const { seatedTops } = model.placeable;
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      const part = b / BOX_FLOATS;
      if (track.has(part)) continue;
      const minX = boxes[b] ?? 0;
      const minY = boxes[b + 1] ?? 0;
      const minZ = boxes[b + 2] ?? 0;
      const maxX = boxes[b + 3] ?? 0;
      const maxY = boxes[b + 4] ?? 0;
      const maxZ = boxes[b + 5] ?? 0;
      if (minY < top && maxY > bottom) list.push(owner, "solid", minX, minZ, maxX, maxZ);
      else if (maxY === bottom && seatedTops[part] !== SEATED_TOP) {
        list.pushUnseated(owner, seats, minX, minZ, maxX, maxZ);
      }
    }
  });
  return list.obstacles(models.map(modelSubject), seats, flatTops, flatTopOwners);
}

export function withVacated(
  obstacles: TrackObstacles,
  vacated: ReadonlyArray<SupportModel>,
  [bottom]: readonly [number, number],
): TrackObstacles {
  const list = new ObstacleList();
  const base = obstacles.blockers.length;
  vacated.forEach((model, k) => {
    const boxes = model.worldPartBoxes();
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if ((boxes[b + 4] ?? 0) !== bottom) continue;
      list.pushUnseated(
        base + k,
        obstacles.seats,
        boxes[b] ?? 0,
        boxes[b + 2] ?? 0,
        boxes[b + 3] ?? 0,
        boxes[b + 5] ?? 0,
      );
    }
  });
  const added = list.obstacles([], obstacles.seats);
  if (added.rects.length === 0) return obstacles;
  return {
    ...obstacles,
    rects: Float64Array.from([...obstacles.rects, ...added.rects]),
    owners: Int32Array.from([...obstacles.owners, ...added.owners]),
    unseated: Uint8Array.from([...obstacles.unseated, ...added.unseated]),
    blockers: [...obstacles.blockers, ...vacated.map(modelSubject)],
  };
}

export function withStanding(
  band: { readonly obstacles: TrackObstacles; readonly pending: boolean },
  [bottom, top]: readonly [number, number],
  standing: ReadonlyArray<StandingOutline>,
): { readonly obstacles: TrackObstacles; readonly pending: boolean } {
  const trains = standing.filter((vehicle) => vehicle.railTopLdu < top && bottom < vehicle.topLdu);
  return { obstacles: withOutlines(band.obstacles, trains), pending: band.pending };
}

export function solidRectsIn(
  models: ReadonlyArray<PlacedModel>,
  [bottom, top]: readonly [number, number],
  trackParts: (model: PlacedModel) => ReadonlySet<number>,
): Float64Array {
  const rects: number[] = [];
  for (const model of models) {
    if (model.box.minY >= top || model.box.maxY <= bottom) continue;
    const boxes = model.worldPartBoxes();
    const track = trackParts(model);
    for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
      if (track.has(b / BOX_FLOATS)) continue;
      if ((boxes[b + 1] ?? 0) >= top || (boxes[b + 4] ?? 0) <= bottom) continue;
      rects.push(boxes[b] ?? 0, boxes[b + 2] ?? 0, boxes[b + 3] ?? 0, boxes[b + 5] ?? 0);
    }
  }
  return Float64Array.from(rects);
}
