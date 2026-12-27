import { isLayoutPending } from "../layout/layout-link.ts";
import type { IPlacementSearch } from "../layout/layout-placement-search.ts";
import type { ConnectorTable, ModelConnectors, PartInstances } from "@brr/domain";
import { chunkKey, chunkOf } from "@brr/math";
import type { WorldBox } from "@brr/render";
import { boxesTouch } from "./plan-facts.ts";
import type { SeatPiece, TrackOwner } from "./track-drawing.ts";

const ONE_PART: PartInstances = {
  count: 1,
  partIndex: [0],
  matrices: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0),
};
const NO_TRACK_ENDS: ReadonlyArray<never> = [];
const NO_PIECES: ReadonlyArray<number> = [];
const NO_SEATS: ReadonlySet<number> = new Set();
const NO_CARRIERS: ReadonlyArray<TrackOwner> = [];

type BridgeSide = Pick<TrackOwner, "box" | "handle">;

function samePlacement(a: BridgeSide, b: BridgeSide): boolean {
  return a.handle.chunkKey === b.handle.chunkKey && a.handle.slot === b.handle.slot;
}

export class TrackBridges {
  private pieces: ReadonlyArray<SeatPiece> = [];
  private readonly byPlacement = new Map<number, number>();
  private readonly byChunk = new Map<number, number[]>();
  private readonly seats = new Map<number, ReadonlySet<number>>();
  private readonly models = new WeakMap<ConnectorTable, ModelConnectors>();
  private seenIn = new Uint32Array(0);
  private epoch = 0;
  private readonly near: number[] = [];

  constructor(private readonly search: IPlacementSearch) {}

  layWith(pieces: ReadonlyArray<SeatPiece>): void {
    this.pieces = pieces;
    this.byChunk.clear();
    this.byPlacement.clear();
    this.seats.clear();
    this.seenIn = new Uint32Array(pieces.length);
    this.epoch = 0;
    pieces.forEach(({ box, placement }, p) => {
      this.byPlacement.set(placement, p);
      for (let cz = chunkOf(box.minZ); cz <= chunkOf(box.maxZ); cz++) {
        for (let cx = chunkOf(box.minX); cx <= chunkOf(box.maxX); cx++) {
          const key = chunkKey(cx, cz);
          const listed = this.byChunk.get(key);
          if (listed) listed.push(p);
          else this.byChunk.set(key, [p]);
        }
      }
    });
  }

  current(): ReadonlyArray<SeatPiece> {
    return this.pieces;
  }

  forget(): void {
    this.seats.clear();
  }

  seatedOn(placement: number): ReadonlySet<number> {
    const p = this.byPlacement.get(placement);
    return p === undefined ? NO_SEATS : this.seatsOf(p);
  }

  bridge(a: number, aSide: BridgeSide, b: number, bSide: BridgeSide): boolean {
    if (this.pieces.length === 0) return false;
    try {
      return this.bridges(a, aSide, b, bSide);
    } catch (error) {
      if (isLayoutPending(error)) this.askSeats(aSide, bSide);
      throw error;
    }
  }

  private askSeats(aSide: BridgeSide, bSide: BridgeSide): void {
    for (const p of this.touching(aSide.box)) {
      const piece = this.pieces[p];
      if (!piece) continue;
      this.askSeat(p);
      for (const q of piece.joints) {
        const joined = this.pieces[q];
        if (joined && boxesTouch(joined.box, bSide.box)) this.askSeat(q);
      }
    }
  }

  private askSeat(p: number): void {
    try {
      this.seatsOf(p);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
    }
  }

  private bridges(a: number, aSide: BridgeSide, b: number, bSide: BridgeSide): boolean {
    for (const p of this.touching(aSide.box)) {
      const piece = this.pieces[p];
      if (!piece) continue;
      if (this.joinsCarried(p, a, bSide) || this.joinsCarried(p, b, aSide)) return true;
      if (boxesTouch(piece.box, bSide.box) && this.seatsBoth(p, a, p, b)) return true;
      for (const q of piece.joints) {
        const joined = this.pieces[q];
        if (joined && boxesTouch(joined.box, bSide.box) && this.seatsBoth(p, a, q, b)) {
          return true;
        }
      }
    }
    return false;
  }

  private joinsCarried(p: number, seat: number, carrier: BridgeSide): boolean {
    const carriers = this.pieces[p]?.carriers ?? NO_CARRIERS;
    return carriers.some((owner) => samePlacement(owner, carrier)) && this.seatsOf(p).has(seat);
  }

  private seatsBoth(p: number, a: number, q: number, b: number): boolean {
    return this.seatsOf(p).has(a) && this.seatsOf(q).has(b);
  }

  private touching(box: WorldBox): ReadonlyArray<number> {
    const near = this.near;
    near.length = 0;
    const epoch = ++this.epoch;
    for (let cz = chunkOf(box.minZ); cz <= chunkOf(box.maxZ); cz++) {
      for (let cx = chunkOf(box.minX); cx <= chunkOf(box.maxX); cx++) {
        for (const p of this.byChunk.get(chunkKey(cx, cz)) ?? NO_PIECES) {
          if (this.seenIn[p] === epoch) continue;
          this.seenIn[p] = epoch;
          const piece = this.pieces[p];
          if (piece && boxesTouch(piece.box, box)) near.push(p);
        }
      }
    }
    return near;
  }

  private seatsOf(p: number): ReadonlySet<number> {
    const known = this.seats.get(p);
    if (known) return known;
    const seats = new Set<number>();
    const piece = this.pieces[p];
    if (piece) {
      const { table, pose } = piece.seat;
      this.search.partnersOfConnectors(this.modelOf(table), pose, seats);
    }
    this.seats.set(p, seats);
    return seats;
  }

  private modelOf(table: ConnectorTable): ModelConnectors {
    const known = this.models.get(table);
    if (known) return known;
    const model = this.search.model([table], ONE_PART, NO_TRACK_ENDS);
    this.models.set(table, model);
    return model;
  }
}
