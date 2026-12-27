import type { SupportRidersQuery } from "@brr/domain";
import type { WorldBox } from "@brr/render";
import type { PlacedModel } from "./placed-chunks.ts";
import { boxesTouch, type SearchedModels } from "./plan-facts.ts";
import type { TrackBridges } from "./track-bridges.ts";
import type { TrackDrawing } from "./track-drawing.ts";

const FIRST_UNSEATED_PIECE = 0x40000000;
const FILTER_HOLDERS = 0xffffffff;

export interface CarriedAlong {
  readonly models: ReadonlyArray<PlacedModel>;
  readonly pieces: ReadonlyArray<number>;
}

export const NOTHING_CARRIED: CarriedAlong = { models: [], pieces: [] };

export interface CarriedLayout {
  readonly searched: SearchedModels;
  readonly bridges: Pick<TrackBridges, "seatedOn">;
  readonly riders: (query: SupportRidersQuery) => ReadonlyArray<number>;
  readonly drawing: () => TrackDrawing | null;
  readonly laidOwner: (placement: number) => number | null;
  readonly modelsTouching: (box: WorldBox) => ReadonlyArray<PlacedModel>;
  readonly isLocked: (layer: number) => boolean;
  readonly together: (count: number, each: (index: number) => void) => void;
}

interface LoosePieces {
  readonly words: ReadonlyArray<number>;
  readonly placementOf: ReadonlyMap<number, number>;
  readonly locked: ReadonlyArray<number>;
}

const NO_LOOSE_PIECES: LoosePieces = { words: [], placementOf: new Map(), locked: [] };

export class CarriedAlongFinder {
  constructor(private readonly layout: CarriedLayout) {}

  with(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<number>,
    isLocked: (layer: number) => boolean = this.layout.isLocked,
  ): CarriedAlong {
    const moving = [
      ...models.flatMap((model) => this.layout.searched.idOf(model) ?? []),
      ...pieces.map((placement) => this.nodeOf(placement)),
    ];
    let carried = this.ask(moving, NO_LOOSE_PIECES, isLocked);
    const track = this.layout.drawing();
    if (!track || track.pieceCount === 0) return carried;
    for (;;) {
      const loose = this.piecesOver(
        [...models, ...carried.models],
        new Set(pieces),
        track,
        isLocked,
      );
      if (loose.words.length === 0) return carried;
      const known = carried.models.length;
      carried = this.ask(moving, loose, isLocked);
      if (carried.models.length <= known) return carried;
    }
  }

  private ask(
    moving: ReadonlyArray<number>,
    { words, placementOf, locked }: LoosePieces,
    isLocked: (layer: number) => boolean,
  ): CarriedAlong {
    const riders = (staying: ReadonlyArray<number>): ReadonlyArray<number> =>
      this.layout.riders({ moving, staying, loose: words });
    const free = riders(locked);
    const held = free.filter((node) => {
      const model = this.layout.searched.modelAt(node);
      return model !== undefined && isLocked(model.handle.layer);
    });
    const nodes = held.length === 0 ? free : riders([...locked, ...held]);
    return {
      models: nodes.flatMap((node) => this.layout.searched.modelAt(node) ?? []),
      pieces: nodes.flatMap((node) => placementOf.get(node) ?? []).toSorted((a, b) => a - b),
    };
  }

  private nodeOf(placement: number): number {
    return this.layout.laidOwner(placement) ?? FIRST_UNSEATED_PIECE + placement;
  }

  private piecesOver(
    models: ReadonlyArray<PlacedModel>,
    chosen: ReadonlySet<number>,
    track: TrackDrawing,
    isLocked: (layer: number) => boolean,
  ): LoosePieces {
    const over: number[] = [];
    track.placementsWithin((box) => models.some((model) => boxesTouch(model.box, box)), over);
    const unchosen = over.filter((placement) => !chosen.has(placement));
    this.layout.together(unchosen.length, (index) => {
      this.layout.bridges.seatedOn(unchosen[index] ?? -1);
    });
    const words: number[] = [];
    const placementOf = new Map<number, number>();
    const locked: number[] = [];
    for (const placement of unchosen) {
      const node = this.nodeOf(placement);
      const seated = this.layout.bridges.seatedOn(placement);
      if (seated.size > 0) {
        words.push(node, seated.size, ...seated);
      } else {
        const { box } = track.laidPieceView(placement);
        const candidates = this.layout
          .modelsTouching(box)
          .flatMap((model) => this.layout.searched.idOf(model) ?? []);
        const encoded = new DataView(new ArrayBuffer(5 * 8));
        [box.minX, box.minZ, box.maxX, box.maxZ, box.minY].forEach((value, i) =>
          encoded.setFloat64(i * 8, value, true),
        );
        words.push(node, FILTER_HOLDERS);
        for (let i = 0; i < 5; i++) {
          words.push(encoded.getUint32(i * 8, true), encoded.getUint32(i * 8 + 4, true));
        }
        words.push(candidates.length, ...candidates);
      }
      placementOf.set(node, placement);
      if (isLocked(track.pieceLayer(placement))) locked.push(node);
    }
    return { words, placementOf, locked };
  }
}
