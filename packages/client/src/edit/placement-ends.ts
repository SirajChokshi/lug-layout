import { pieceEnds, type PieceEnds, type TrackPieceSpec } from "@brr/domain";
import type { TrackPlacement } from "./track-placements.ts";

export class PlacementEnds {
  private readonly known = new WeakMap<TrackPlacement, PieceEnds>();

  of(entry: TrackPlacement, pieces: ReadonlyArray<TrackPieceSpec>): PieceEnds {
    const known = this.known.get(entry);
    if (known) return known;
    const spec = pieces[entry.piece];
    if (!spec)
      throw new RangeError(`track piece ${entry.piece} is not in the layout's piece table`);
    const ends = pieceEnds(spec, entry);
    this.known.set(entry, ends);
    return ends;
  }
}
