import { PLATE_LDU } from "@brr/math";
import { PlanReach } from "./plan-reach.ts";
import { DragField, type SupportedPiece } from "./track-drag.ts";
import {
  NO_TRACK_OBSTACLES,
  sameNumbers,
  sameObstacles,
  type StudSeats,
  type TrackObstacles,
} from "./track-obstacles.ts";

export interface SupportBand {
  readonly obstacles: TrackObstacles;
  readonly pending: boolean;
}

export type SupportBandAt = (
  lowPlates: number,
  highPlates: number,
  reach: PlanReach | null,
  headLdu?: number,
) => SupportBand;

export interface BandPieces {
  count(): number;
  name(placement: number): string | null;
  outline(placement: number): Float64Array | null;
  bottomLdu(placement: number): number;
  topLdu(placement: number): number;
  surfaceLdu(placement: number): number;
  raised(placement: number): Float64Array | null;
}

export const EXACT_NONE = 0;
export const EXACT_BODY = 1;
const EXACT_RAISED = 2;

export interface SolidLayer {
  readonly field: DragField;
  readonly bottomLdu: number;
  readonly topLdu: number;
  readonly exact: number;
  readonly placementOf: Int32Array;
}

interface LayerOutlines {
  readonly bottomLdu: number;
  readonly topLdu: number;
  readonly exact: number;
  readonly outlines: Array<Float64Array | null>;
}

export type FieldClearing = (field: DragField, yPlates: number) => void;

export interface LayingBand {
  readonly field: DragField;
  readonly obstacles: TrackObstacles;
  readonly seats: StudSeats;
  readonly pending: boolean;
}

interface ReachedBand {
  readonly reach: PlanReach;
  readonly band: LayingBand;
}

type SharingOutlines = ReadonlyArray<Float64Array | null>;

interface BuiltBand {
  readonly band: LayingBand;
  readonly support: SupportBand;
  readonly outlines: SharingOutlines;
  cachedAt: number;
}

interface LayingSlots {
  last: BuiltBand;
  previous: BuiltBand | null;
}

interface SolidSlot {
  field: DragField;
  version: number;
}

interface LayerSlot {
  layers: ReadonlyArray<SolidLayer>;
  version: number;
}

const DETACHED_BANDS = 32;
const NO_BAND: SupportBand = { obstacles: NO_TRACK_OBSTACLES, pending: false };
const NO_SHARED_OUTLINES: SharingOutlines = [];
const UNSUPPORTED: SupportedPiece = () => false;

export class BandTable<T> {
  private readonly byLow = new Map<number, Map<number, T>>();

  get(lowPlates: number, highPlates: number): T | undefined {
    return this.byLow.get(lowPlates)?.get(highPlates);
  }

  set(lowPlates: number, highPlates: number, value: T): void {
    let byHigh = this.byLow.get(lowPlates);
    if (!byHigh) {
      byHigh = new Map();
      this.byLow.set(lowPlates, byHigh);
    }
    byHigh.set(highPlates, value);
  }

  clear(): void {
    this.byLow.clear();
  }
}

function sameSupportBand(a: SupportBand, b: SupportBand): boolean {
  return a.pending === b.pending && sameObstacles(a.obstacles, b.obstacles);
}

function sameOutlines(a: SharingOutlines, b: SharingOutlines): boolean {
  if (a.length !== b.length) return false;
  for (let p = 0; p < a.length; p++) {
    const outline = a[p] ?? null;
    const other = b[p] ?? null;
    if (outline === null || other === null) {
      if (outline !== other) return false;
    } else if (!sameNumbers(outline, other)) {
      return false;
    }
  }
  return true;
}

function outlinesHash(outlines: SharingOutlines): number {
  let hash = outlines.length | 0;
  for (let p = 0; p < outlines.length; p++) {
    const outline = outlines[p];
    if (!outline) continue;
    hash = Math.imul(hash ^ (p + 1), 0x01000193);
    hash = Math.imul(hash ^ outline.length, 0x01000193);
    hash = Math.imul(hash ^ ((outline[0] ?? 0) | 0), 0x01000193);
    hash = Math.imul(hash ^ ((outline[1] ?? 0) | 0), 0x01000193);
  }
  return hash;
}

function builtFrom(built: BuiltBand, support: SupportBand, outlines: SharingOutlines): boolean {
  return sameSupportBand(built.support, support) && sameOutlines(built.outlines, outlines);
}

export class TrackBands {
  private source: SupportBandAt = () => NO_BAND;
  private readonly layingBands = new BandTable<LayingSlots>();
  private readonly reachedBands = new BandTable<ReachedBand>();
  private readonly detachedBands = new Map<LayingBand, SupportBand>();
  private readonly solidBands = new BandTable<SolidSlot>();
  private readonly layerBands = new BandTable<LayerSlot>();
  private readonly solidFields = new Map<number, DragField>();
  private solidVersion = 0;
  private readonly taller = new Map<number, TrackBands>();
  private changes = 0;

  constructor(
    private readonly pieces: BandPieces,
    private readonly range: readonly [number, number],
    private readonly supportedOn: (seats: StudSeats) => SupportedPiece,
    private readonly adopt: (field: DragField) => void = () => undefined,
  ) {}

  private adopted(field: DragField): DragField {
    field.adopt = this.adopt;
    this.adopt(field);
    return field;
  }

  private readonly pieceName = (placement: number): string | null => this.pieces.name(placement);

  setSource(source: SupportBandAt): void {
    this.source = source;
    this.supportChanged();
  }

  get version(): number {
    return this.changes;
  }

  changed(): void {
    this.supportChanged();
    this.solidVersion++;
    this.solidFields.clear();
    for (const bands of this.taller.values()) bands.changed();
  }

  private supportChanged(): void {
    this.changes++;
    this.reachedBands.clear();
    this.detachedBands.clear();
    for (const bands of this.taller.values()) bands.supportChanged();
  }

  clear(): void {
    this.changed();
    this.solidBands.clear();
    this.layerBands.clear();
    this.layingBands.clear();
    for (const bands of this.taller.values()) bands.clear();
  }

  reachingAbove(headLdu: number): TrackBands {
    if (!(headLdu > 0)) return this;
    let bands = this.taller.get(headLdu);
    if (!bands) {
      bands = new TrackBands(
        this.pieces,
        [this.range[0], this.range[1] + headLdu],
        this.supportedOn,
        this.adopt,
      );
      bands.clearing = (field, yPlates) => this.clearing?.(field, yPlates);
      bands.source = (lowPlates, highPlates, reach) =>
        this.source(lowPlates, highPlates, reach, headLdu);
      this.taller.set(headLdu, bands);
    }
    return bands;
  }

  bandBottomLdu(lowPlates: number): number {
    return this.range[0] + lowPlates * PLATE_LDU;
  }

  bandTopLdu(highPlates: number): number {
    return this.range[1] + highPlates * PLATE_LDU;
  }

  clearing: FieldClearing | null = null;

  laying(lowPlates: number, highPlates: number): LayingBand {
    const slots = this.layingBands.get(lowPlates, highPlates);
    if (slots && slots.last.cachedAt === this.changes) return slots.last.band;
    const support = this.source(lowPlates, highPlates, null);
    const outlines = this.sharingHeight(lowPlates, highPlates);
    if (slots) {
      const kept = this.revalidated(slots, support, outlines);
      if (kept) return kept.band;
    }
    const built: BuiltBand = {
      band: this.clearedBand(support, outlines, lowPlates),
      support,
      outlines,
      cachedAt: this.changes,
    };
    this.layingBands.set(lowPlates, highPlates, { last: built, previous: slots?.last ?? null });
    return built.band;
  }

  private revalidated(
    slots: LayingSlots,
    support: SupportBand,
    outlines: SharingOutlines,
  ): BuiltBand | null {
    const { last, previous } = slots;
    if (builtFrom(last, support, outlines)) {
      last.cachedAt = this.changes;
      return last;
    }
    if (!previous || !builtFrom(previous, support, outlines)) return null;
    slots.last = previous;
    slots.previous = last;
    previous.cachedAt = this.changes;
    return previous;
  }

  reaching(lowPlates: number, highPlates: number, planBoxes: Float64Array): LayingBand {
    const whole = this.layingBands.get(lowPlates, highPlates)?.last;
    if (whole && whole.cachedAt === this.changes) return whole.band;
    const known = this.reachedBands.get(lowPlates, highPlates);
    if (known?.reach.covers(planBoxes)) return known.band;
    const reach = known ? known.reach.with(planBoxes) : PlanReach.of(planBoxes);
    const band = this.clearedBand(
      this.source(lowPlates, highPlates, reach),
      this.sharingHeight(lowPlates, highPlates),
      lowPlates,
    );
    this.reachedBands.set(lowPlates, highPlates, { reach, band });
    return band;
  }

  detached(support: SupportBand): LayingBand {
    for (const [band, previous] of this.detachedBands) {
      if (sameSupportBand(previous, support)) {
        this.detachedBands.delete(band);
        this.detachedBands.set(band, previous);
        return band;
      }
    }
    const band = this.bandOf(support, NO_SHARED_OUTLINES);
    if (this.detachedBands.size >= DETACHED_BANDS) {
      const oldest = this.detachedBands.keys().next().value;
      if (oldest) this.detachedBands.delete(oldest);
    }
    this.detachedBands.set(band, support);
    return band;
  }

  private clearedBand(
    support: SupportBand,
    outlines: SharingOutlines,
    yPlates: number,
  ): LayingBand {
    const band = this.bandOf(support, outlines);
    this.clearing?.(band.field, yPlates);
    return band;
  }

  private bandOf({ obstacles, pending }: SupportBand, outlines: SharingOutlines): LayingBand {
    const field = new DragField(
      outlines,
      obstacles,
      this.supportedOn(obstacles.seats),
      this.pieceName,
    );
    field.adopt = this.adopt;
    this.adopt(field);
    return { field, obstacles, seats: obstacles.seats, pending };
  }

  solid(lowPlates: number, highPlates: number): DragField {
    const known = this.solidBands.get(lowPlates, highPlates);
    if (known && known.version === this.solidVersion) return known.field;
    const outlines = this.sharingHeight(lowPlates, highPlates);
    const field = this.solidField(outlines, known?.field);
    if (known) {
      known.field = field;
      known.version = this.solidVersion;
    } else {
      this.solidBands.set(lowPlates, highPlates, { field, version: this.solidVersion });
    }
    return field;
  }

  private solidField(
    outlines: ReadonlyArray<Float64Array | null>,
    previous?: DragField,
  ): DragField {
    const hash = outlinesHash(outlines);
    const shared = this.solidFields.get(hash);
    if (shared?.hasOutlines(outlines)) return shared;
    const field = previous?.hasOutlines(outlines)
      ? previous
      : this.adopted(new DragField(outlines, NO_TRACK_OBSTACLES, UNSUPPORTED, this.pieceName));
    this.solidFields.set(hash, field);
    return field;
  }

  solidLayers(lowPlates: number, highPlates: number): ReadonlyArray<SolidLayer> {
    const known = this.layerBands.get(lowPlates, highPlates);
    return known && known.version === this.solidVersion
      ? known.layers
      : this.builtLayers(lowPlates, highPlates);
  }

  private builtLayers(lowPlates: number, highPlates: number): ReadonlyArray<SolidLayer> {
    const bandBottomLdu = this.bandBottomLdu(lowPlates);
    const bandTopLdu = this.bandTopLdu(highPlates);
    const count = this.pieces.count();
    const groups = new Map<string, LayerOutlines>();
    const add = (
      bottomLdu: number,
      topLdu: number,
      exact: number,
      placement: number,
      outline: Float64Array,
    ): void => {
      const group = `${exact}:${bottomLdu}:${topLdu}`;
      let layer = groups.get(group);
      if (!layer) {
        layer = { bottomLdu, topLdu, exact, outlines: Array.from({ length: count }, () => null) };
        groups.set(group, layer);
      }
      layer.outlines[placement] = outline;
    };
    for (let p = 0; p < count; p++) {
      const bottom = this.pieces.bottomLdu(p);
      const top = this.pieces.topLdu(p);
      const outline = this.pieces.outline(p);
      if (!outline || bottom >= bandTopLdu || bandBottomLdu >= top) continue;
      const surface = this.pieces.surfaceLdu(p);
      if (Number.isNaN(surface)) {
        add(bottom, top, EXACT_NONE, p, outline);
        continue;
      }
      add(bottom, surface, EXACT_BODY, p, outline);
      const raised = this.pieces.raised(p);
      if (raised) add(surface, top, EXACT_RAISED, p, raised);
    }
    const known = this.layerBands.get(lowPlates, highPlates);
    const previous = new Map<string, DragField>();
    if (known) {
      for (const layer of known.layers) {
        previous.set(`${layer.exact}:${layer.bottomLdu}:${layer.topLdu}`, layer.field);
      }
    }
    const layers = [...groups].map(
      ([group, { bottomLdu, topLdu, exact, outlines }]): SolidLayer => ({
        field: this.solidField(outlines, previous.get(group)),
        bottomLdu,
        topLdu,
        exact,
        placementOf: Int32Array.from(outlines.flatMap((outline, p) => (outline ? [p] : []))),
      }),
    );
    if (known) {
      known.layers = layers;
      known.version = this.solidVersion;
    } else {
      this.layerBands.set(lowPlates, highPlates, { layers, version: this.solidVersion });
    }
    return layers;
  }

  sharesSpan(placement: number, bottomLdu: number, topLdu: number): boolean {
    return this.pieces.bottomLdu(placement) < topLdu && bottomLdu < this.pieces.topLdu(placement);
  }

  private sharingHeight(lowPlates: number, highPlates: number): Array<Float64Array | null> {
    const bottomLdu = this.bandBottomLdu(lowPlates);
    const topLdu = this.bandTopLdu(highPlates);
    const outlines: Array<Float64Array | null> = [];
    for (let p = 0, count = this.pieces.count(); p < count; p++) {
      outlines.push(this.sharesSpan(p, bottomLdu, topLdu) ? this.pieces.outline(p) : null);
    }
    return outlines;
  }
}
