import {
  FOOTPRINT_SEGMENT_FLOATS,
  SLOT_LIVE,
  type FootprintColumns,
  type KernelChanges,
  type World,
} from "@brr/domain";
import type { GuideKind, GuideSegment } from "@brr/render";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { decodeTrackPosition, type PlacementRecordV2, type TrackRecordV2 } from "@brr/schema/world";

type Outline = ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
type ModelBox = readonly [number, number, number, number];
type TrackPiece = {
  readonly piece: string;
  readonly ownColor: number | null;
  readonly outline: Outline;
};

export interface FootprintItems {
  track(piece: string, color: number | null): number;
}

export interface FootprintShapes extends FootprintItems {
  model(ref: string, color: number): number;
  box(item: number, corner: number): number;
  trackOutline(item: number): Outline;
}

const CHANGE_KINDS: ReadonlyArray<GuideKind> = ["added", "removed", "moved"];
const COLOR_SPAN = 0x10000;
const BOX_FLOATS = 4;
const EMPTY: Outline = [];
export const NO_RINGS: Outline = EMPTY;

export function boxRing(shapes: FootprintShapes, item: number): Outline {
  const minX = shapes.box(item, 0);
  const minZ = shapes.box(item, 1);
  const maxX = shapes.box(item, 2);
  const maxZ = shapes.box(item, 3);
  if (!(minX <= maxX && minZ <= maxZ)) return EMPTY;
  return [
    [
      [minX, minZ],
      [maxX, minZ],
      [maxX, maxZ],
      [minX, maxZ],
    ],
  ];
}

export const TRACK_OUTLINE_UNITS = OUTLINE_UNITS_PER_LDU;

export class VersionItems implements FootprintShapes {
  private readonly modelRefs = new Map<string, number>();
  private readonly trackRefs = new Map<string, number>();
  private readonly modelItems = new Map<number, number>();
  private readonly trackItems = new Map<number, number>();
  private boxes = new Float64Array(BOX_FLOATS * 16);
  private readonly outlines: Outline[] = [];
  private count = 0;

  private readonly trainItems = new Map<string, number>();

  constructor(
    private readonly modelBox: (ref: string, color: number) => ModelBox | null,
    private readonly piece: (ref: string) => TrackPiece | null,
    private readonly current: (ref: string) => string,
  ) {}

  train(vehicles: ReadonlyArray<readonly [string, number, boolean]>): number {
    let key = "";
    for (const [ref, color, reversed] of vehicles) {
      key += `${this.model(ref, color)}/${reversed ? 1 : 0};`;
    }
    const lead = vehicles[0];
    const leadItem = lead ? this.model(lead[0], lead[1]) : 0;
    const known = this.trainItems.get(key);
    if (known !== undefined) {
      this.boxes.copyWithin(BOX_FLOATS * known, BOX_FLOATS * leadItem, BOX_FLOATS * (leadItem + 1));
      return known;
    }
    const item = this.next();
    this.boxes.copyWithin(BOX_FLOATS * item, BOX_FLOATS * leadItem, BOX_FLOATS * (leadItem + 1));
    this.trainItems.set(key, item);
    return item;
  }

  private next(): number {
    const item = this.count++;
    if (BOX_FLOATS * this.count > this.boxes.length) {
      const grown = new Float64Array(this.boxes.length * 2);
      grown.set(this.boxes);
      this.boxes = grown;
    }
    this.outlines.push(EMPTY);
    return item;
  }

  model(stored: string, color: number): number {
    const ref = this.current(stored);
    let index = this.modelRefs.get(ref);
    if (index === undefined) {
      index = this.modelRefs.size;
      this.modelRefs.set(ref, index);
    }
    const key = index * COLOR_SPAN + color;
    const known = this.modelItems.get(key);
    const item = known ?? this.next();
    const at = BOX_FLOATS * item;
    if (known !== undefined && (this.boxes[at] ?? 0) <= (this.boxes[at + 2] ?? 0)) return item;
    const box = this.modelBox(ref, color);
    this.boxes[at] = box?.[0] ?? 0;
    this.boxes[at + 1] = box?.[1] ?? 0;
    this.boxes[at + 2] = box?.[2] ?? -1;
    this.boxes[at + 3] = box?.[3] ?? -1;
    this.modelItems.set(key, item);
    return item;
  }

  track(ref: string, color: number | null): number {
    let index = this.trackRefs.get(ref);
    if (index === undefined) {
      const piece = this.piece(ref);
      const canonical = piece?.piece ?? ref;
      index = this.trackRefs.get(canonical);
      if (index === undefined) {
        index = this.trackRefs.size;
        this.trackRefs.set(canonical, index);
      }
      this.trackRefs.set(ref, index);
    }
    const own = this.piece(ref)?.ownColor ?? null;
    const chosen = color === own ? null : color;
    const key = index * COLOR_SPAN + ((chosen ?? -1) + 1);
    const known = this.trackItems.get(key);
    if (known !== undefined) return known;
    const item = this.next();
    this.outlines[item] = this.piece(ref)?.outline ?? EMPTY;
    this.trackItems.set(key, item);
    return item;
  }

  box(item: number, corner: number): number {
    return this.boxes[BOX_FLOATS * item + corner] ?? 0;
  }

  trackOutline(item: number): Outline {
    return this.outlines[item] ?? EMPTY;
  }
}

function writeModel(
  columns: FootprintColumns,
  shapes: FootprintShapes,
  item: number,
  x: number,
  z: number,
  yPlates: number,
  rot: number,
): void {
  columns.lattice(
    item,
    x,
    z,
    yPlates,
    rot,
    shapes.box(item, 0),
    shapes.box(item, 1),
    shapes.box(item, 2),
    shapes.box(item, 3),
  );
}

export function writeRecordFootprints(
  columns: FootprintColumns,
  shapes: FootprintShapes,
  placements: ReadonlyArray<PlacementRecordV2>,
  track: ReadonlyArray<TrackRecordV2>,
): void {
  for (let i = 0; i < placements.length; i++) {
    const record = placements[i];
    if (!record) continue;
    writeModel(
      columns,
      shapes,
      shapes.model(record.ref, record.color),
      record.x,
      record.z,
      record.yPlates,
      record.rot,
    );
  }
  for (let i = 0; i < track.length; i++) {
    const record = track[i];
    if (!record) continue;
    const item = shapes.track(record.ref, record.color ?? null);
    columns.field(
      item,
      decodeTrackPosition(record.position),
      record.heading,
      record.yPlates,
      record.rise ?? 0,
      OUTLINE_UNITS_PER_LDU,
      shapes.trackOutline(item),
    );
  }
}

export function writeWorldFootprints(
  columns: FootprintColumns,
  shapes: FootprintShapes,
  world: World,
  refs: ReadonlyArray<string>,
): void {
  const chunks = world.chunks();
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    if (!chunk || chunk.liveCount === 0) continue;
    for (let slot = 0; slot < chunk.count; slot++) {
      if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
      const ref = refs[chunk.refId[slot] ?? 0];
      if (ref === undefined) continue;
      writeModel(
        columns,
        shapes,
        shapes.model(ref, chunk.colorId[slot] ?? 0),
        chunk.x[slot] ?? 0,
        chunk.z[slot] ?? 0,
        chunk.yPlates[slot] ?? 0,
        chunk.rot[slot] ?? 0,
      );
    }
  }
}

export interface VersionMarks {
  readonly added: number;
  readonly removed: number;
  readonly moved: number;
  readonly guides: ReadonlyArray<GuideSegment>;
}

export function versionMarks({ added, removed, moved, segments }: KernelChanges): VersionMarks {
  const guides: GuideSegment[] = [];
  const stride = FOOTPRINT_SEGMENT_FLOATS;
  for (let at = 0; at + stride <= segments.length; at += stride) {
    const kind = CHANGE_KINDS[segments[at] ?? -1];
    if (kind === undefined) throw new Error("the layout module marked an unknown change");
    guides.push({
      kind,
      ax: segments[at + 1] ?? 0,
      ay: segments[at + 2] ?? 0,
      az: segments[at + 3] ?? 0,
      bx: segments[at + 4] ?? 0,
      by: segments[at + 5] ?? 0,
      bz: segments[at + 6] ?? 0,
    });
  }
  return { added, removed, moved, guides };
}
