import type { PiecePlacement, TrackLayout } from "@brr/domain";

export type TrackPlacement = PiecePlacement;

export function contentOf(layout: TrackLayout, placement: number): TrackPlacement {
  return {
    piece: layout.piece(placement),
    pose: layout.pose(placement),
    yPlates: layout.yPlates(placement),
    rise: layout.rise(placement),
    frame: layout.frame(placement),
  };
}

function contentKey({ piece, pose, yPlates, rise, frame }: TrackPlacement): string {
  const { id, xLdu, zLdu } = frame;
  return `${piece}/${pose.heading}/${pose.position.join(",")}/${yPlates}/${rise}/${id}/${xLdu}/${zLdu}`;
}

export class TrackPlacements {
  private readonly entries: TrackPlacement[] = [];
  private laidCount = 0;

  at(placement: number): TrackPlacement {
    const entry = this.entries[placement];
    if (!entry) throw new RangeError(`track placement ${placement} has no mirrored entry`);
    return entry;
  }

  lifted(index: number): void {
    if (index < 0 || index >= this.laidCount) {
      throw new RangeError(`laid track placement ${index} isn't mirrored`);
    }
    this.entries.splice(index, 1);
    this.laidCount--;
  }

  replace(index: number, entry: TrackPlacement): void {
    this.entries[index] = entry;
  }

  laid(index: number, entry: TrackPlacement): void {
    if (index < 0 || index > this.laidCount) {
      throw new RangeError(`laid track placement ${index} is outside 0-${this.laidCount}`);
    }
    this.entries.splice(index, 0, entry);
    this.laidCount++;
  }

  heldFrom(combined: TrackLayout): void {
    const before = new Map(
      this.entries.splice(this.laidCount).map((entry) => [contentKey(entry), entry]),
    );
    for (let p = this.laidCount; p < combined.count; p++) {
      const entry = contentOf(combined, p);
      const key = contentKey(entry);
      this.entries.push(before.get(key) ?? entry);
      before.delete(key);
    }
  }
}
