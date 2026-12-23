import { ZETA16_ORDER } from "@brr/math";
import type { TrackEndKind, TrackEndMarker, TrackJoinMarker } from "@brr/render";
import type { LayerTable } from "@brr/domain";
import type { TrackDrawing, TrackEndView } from "./track-drawing.ts";
import { sameNumbers } from "./track-obstacles.ts";

type LayerVisibility = Pick<LayerTable, "isHidden">;

function onShownLayer(
  track: TrackDrawing,
  placements: readonly [number, number],
  visibility: LayerVisibility,
): boolean {
  return (
    !visibility.isHidden(track.placementLayer(placements[0])) ||
    !visibility.isHidden(track.placementLayer(placements[1]))
  );
}

const TRACK_HEADING_RADIANS = (2 * Math.PI) / ZETA16_ORDER;
const KIND_SLOTS: Readonly<Record<TrackEndKind, number>> = {
  open: 0,
  gap: 1,
  target: 2,
  joinable: 3,
};
const KINDS_PER_END = Object.keys(KIND_SLOTS).length;

interface ShownEnds {
  readonly markers: TrackEndMarker[];
  readonly targets: number[];
  readonly misses: number[];
  readonly joinables: number[];
  drawing: TrackDrawing | null;
  version: number;
}

function noEndsShown(): ShownEnds {
  return { markers: [], targets: [], misses: [], joinables: [], drawing: null, version: -1 };
}

function copyEnds(into: number[], from: ReadonlyArray<number>): void {
  into.length = from.length;
  for (let i = 0; i < from.length; i++) into[i] = from[i] ?? 0;
}

function kindOf(
  end: number,
  gapped: ReadonlySet<number>,
  targets: ReadonlyArray<number>,
  misses: ReadonlyArray<number>,
  joinables: ReadonlyArray<number>,
): TrackEndKind {
  if (targets.includes(end)) return "target";
  if (joinables.includes(end)) return "joinable";
  return gapped.has(end) || misses.includes(end) ? "gap" : "open";
}

export class TrackEndMarkers {
  private drawing: TrackDrawing | null = null;
  private version = -1;
  private joins: ReadonlyArray<TrackJoinMarker> = [];
  private allJoins: TrackJoinMarker[] = [];
  private visibility: LayerVisibility | null = null;
  private byKind: Array<TrackEndMarker | null> = [];
  private shown = noEndsShown();
  private spare = noEndsShown();

  show(
    track: TrackDrawing,
    targets: ReadonlyArray<number>,
    misses: ReadonlyArray<number>,
    joinables: ReadonlyArray<number>,
  ): ReadonlyArray<TrackEndMarker> {
    if (track !== this.drawing) {
      this.shown = noEndsShown();
      this.spare = noEndsShown();
    }
    if (track !== this.drawing || track.version !== this.version) {
      this.drawing = track;
      this.version = track.version;
      const joins = track.trackJoins();
      const all: TrackJoinMarker[] = [];
      for (let j = 0; j < joins.length; j++) {
        const join = joins[j];
        if (!join) continue;
        all.push({
          xLdu: join.xLdu,
          yLdu: track.bandBottomLdu(join.yPlates),
          zLdu: join.zLdu,
          headingRadians: join.headingRadians,
          widthLdu: join.widthLdu,
        });
      }
      this.allJoins = all;
      this.joins = all;
      this.showJoinsOn(track);
      this.byKind = Array.from(
        { length: track.openEnds().length * KINDS_PER_END },
        (): TrackEndMarker | null => null,
      );
    }
    if (this.holds(this.shown, targets, misses, joinables)) return this.shown.markers;
    const next = this.spare;
    this.spare = this.shown;
    this.shown = next;
    if (!this.holds(next, targets, misses, joinables)) {
      this.fill(next, track, targets, misses, joinables);
    }
    return next.markers;
  }

  shownJoins(): ReadonlyArray<TrackJoinMarker> {
    return this.joins;
  }

  shownEnds(): ReadonlyArray<TrackEndMarker> {
    return this.shown.markers;
  }

  setLayers(visibility: LayerVisibility): void {
    this.visibility = visibility;
  }

  layersChanged(track: TrackDrawing, visibility: LayerVisibility): boolean {
    this.visibility = visibility;
    if (track !== this.drawing || track.version !== this.version) return false;
    this.showJoinsOn(track);
    return true;
  }

  private showJoinsOn(track: TrackDrawing): void {
    const visibility = this.visibility;
    if (visibility === null) return;
    const joins = track.trackJoins();
    const all = this.allJoins;
    const current = this.joins;
    let same = true;
    let kept = 0;
    for (let j = 0; j < all.length; j++) {
      const join = joins[j];
      if (!join || !onShownLayer(track, join.placements, visibility)) continue;
      if (current[kept] !== all[j]) same = false;
      kept++;
    }
    if (same && kept === current.length) return;
    if (kept === all.length) {
      this.joins = all;
      return;
    }
    const shown: TrackJoinMarker[] = [];
    for (let j = 0; j < all.length; j++) {
      const join = joins[j];
      const marker = all[j];
      if (!join || !marker || !onShownLayer(track, join.placements, visibility)) continue;
      shown.push(marker);
    }
    this.joins = shown;
  }

  private holds(
    shown: ShownEnds,
    targets: ReadonlyArray<number>,
    misses: ReadonlyArray<number>,
    joinables: ReadonlyArray<number>,
  ): boolean {
    return (
      shown.drawing === this.drawing &&
      shown.version === this.version &&
      sameNumbers(shown.targets, targets) &&
      sameNumbers(shown.misses, misses) &&
      sameNumbers(shown.joinables, joinables)
    );
  }

  private fill(
    into: ShownEnds,
    track: TrackDrawing,
    targets: ReadonlyArray<number>,
    misses: ReadonlyArray<number>,
    joinables: ReadonlyArray<number>,
  ): void {
    const ends = track.openEnds();
    const gapped = track.gappedEnds();
    into.markers.length = ends.length;
    for (let end = 0; end < ends.length; end++) {
      const kind = kindOf(end, gapped, targets, misses, joinables);
      into.markers[end] = this.marker(track, ends, end, kind);
    }
    copyEnds(into.targets, targets);
    copyEnds(into.misses, misses);
    copyEnds(into.joinables, joinables);
    into.drawing = track;
    into.version = track.version;
  }

  private marker(
    track: TrackDrawing,
    ends: ReadonlyArray<TrackEndView>,
    end: number,
    kind: TrackEndKind,
  ): TrackEndMarker {
    const slot = end * KINDS_PER_END + KIND_SLOTS[kind];
    const known = this.byKind[slot];
    if (known) return known;
    const view = ends[end];
    if (!view) throw new Error(`open track end ${end} is missing`);
    const made: TrackEndMarker = {
      xLdu: view.xLdu,
      yLdu: track.bandBottomLdu(view.yPlates),
      zLdu: view.zLdu,
      headingRadians: view.heading * TRACK_HEADING_RADIANS,
      widthLdu: track.openEndWidths()[end] ?? null,
      kind,
    };
    this.byKind[slot] = made;
    return made;
  }
}
