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
  laid(catalog: number, piece: string, color: number | null): number;
  trackOutline(item: number): Outline;
}

export interface FootprintShapes extends FootprintItems {
  model(ref: string, color: number): number;
  placedModel(refId: number, ref: string, color: number): number;
  box(item: number, corner: number): number;
}

const CHANGE_KINDS: ReadonlyArray<GuideKind> = ["added", "removed", "moved"];
const COLOR_SPAN = 0x10000;
const TRAIN_EDGE_SPAN = 2 ** 24;
const NO_OWN_COLOR = -1;
const BOX_FLOATS = 4;
const EMPTY: Outline = [];
export const NO_RINGS: Outline = EMPTY;

export const TRACK_OUTLINE_UNITS = OUTLINE_UNITS_PER_LDU;

export class VersionItems implements FootprintShapes {
  private readonly modelRefs = new Map<string, number>();
  private readonly storedModelRefs = new Map<string, number>();
  private readonly currentRefs: string[] = [];
  private readonly trackRefs = new Map<string, number>();
  private readonly modelItems = new Map<number, number>();
  private readonly placedModels = new Map<number, number>();
  private readonly trackItems = new Map<number, number>();
  private boxes = new Float64Array(BOX_FLOATS * 16);
  private readonly outlines: Outline[] = [];
  private count = 0;

  private ownColors = new Int32Array(16);
  private readonly pieceOutlines: Outline[] = [];
  private laidItems = new Int32Array(16).fill(-1);
  private readonly trainOfPose = new WeakMap<object, number>();
  private trainLead = -1;
  private readonly trainNodes = new Map<number, number>();
  private trainEnds = new Int32Array(16).fill(-1);
  private trainLeads = new Int32Array(16).fill(-1);
  private trainNode = 0;
  private trainNodeCount = 1;

  constructor(
    private readonly modelBox: (ref: string, color: number) => ModelBox | null,
    private readonly piece: (ref: string) => TrackPiece | null,
    private readonly current: (ref: string) => string,
  ) {}

  knownTrain(pose: object): number {
    const item = this.trainOfPose.get(pose);
    if (item === undefined) return -1;
    const at = BOX_FLOATS * item;
    if ((this.boxes[at] ?? 0) > (this.boxes[at + 2] ?? 0)) return -1;
    return item;
  }

  rememberTrain(pose: object, item: number): void {
    this.trainOfPose.set(pose, item);
  }

  beginTrain(): void {
    this.trainLead = -1;
    this.trainNode = 0;
  }

  vehicle(ref: string, color: number, reversed: boolean): void {
    const item = this.model(ref, color);
    const code = 2 * item + (reversed ? 1 : 0);
    const edge = this.trainNode * TRAIN_EDGE_SPAN + code;
    let child = this.trainNodes.get(edge);
    if (child === undefined) {
      child = this.trainNodeCount++;
      if (child >= this.trainEnds.length) {
        const ends = new Int32Array(this.trainEnds.length * 2).fill(-1);
        ends.set(this.trainEnds);
        this.trainEnds = ends;
        const leads = new Int32Array(this.trainLeads.length * 2).fill(-1);
        leads.set(this.trainLeads);
        this.trainLeads = leads;
      }
      this.trainNodes.set(edge, child);
    }
    if (this.trainLead < 0) this.trainLead = item;
    this.trainNode = child;
  }

  endTrain(): number {
    const node = this.trainNode;
    const lead = Math.max(0, this.trainLead);
    let item = this.trainEnds[node] ?? -1;
    if (item < 0) {
      item = this.next();
      this.trainEnds[node] = item;
      this.trainLeads[node] = lead;
    }
    this.boxes.copyWithin(BOX_FLOATS * item, BOX_FLOATS * lead, BOX_FLOATS * (lead + 1));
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
    let index = this.storedModelRefs.get(stored);
    if (index === undefined) {
      const ref = this.current(stored);
      index = this.modelRefs.get(ref);
      if (index === undefined) {
        index = this.currentRefs.length;
        this.modelRefs.set(ref, index);
        this.currentRefs.push(ref);
      }
      this.storedModelRefs.set(stored, index);
    }
    const ref = this.currentRefs[index] ?? stored;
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

  placedModel(refId: number, ref: string, color: number): number {
    const key = refId * COLOR_SPAN + color;
    const known = this.placedModels.get(key);
    if (known !== undefined) {
      const at = BOX_FLOATS * known;
      if ((this.boxes[at] ?? 0) <= (this.boxes[at + 2] ?? 0)) return known;
    }
    const item = this.model(ref, color);
    this.placedModels.set(key, item);
    return item;
  }

  private trackIndex(ref: string): number {
    const known = this.trackRefs.get(ref);
    if (known !== undefined) return known;
    const piece = this.piece(ref);
    const canonical = piece?.piece ?? ref;
    let index = this.trackRefs.get(canonical);
    if (index === undefined) {
      index = this.pieceOutlines.length;
      if (index >= this.ownColors.length) {
        const grown = new Int32Array(this.ownColors.length * 2);
        grown.set(this.ownColors);
        this.ownColors = grown;
      }
      this.ownColors[index] = piece?.ownColor ?? NO_OWN_COLOR;
      this.pieceOutlines.push(piece?.outline ?? EMPTY);
      this.trackRefs.set(canonical, index);
    }
    this.trackRefs.set(ref, index);
    return index;
  }

  private trackItem(index: number, ref: string, color: number | null): number {
    const own = this.ownColors[index] ?? NO_OWN_COLOR;
    const chosen = color === own ? null : color;
    const key = index * COLOR_SPAN + ((chosen ?? NO_OWN_COLOR) + 1);
    const known = this.trackItems.get(key);
    if (known !== undefined && this.outlines[known] !== EMPTY) return known;
    let outline = this.pieceOutlines[index] ?? EMPTY;
    if (outline === EMPTY) {
      outline = this.piece(ref)?.outline ?? EMPTY;
      this.pieceOutlines[index] = outline;
    }
    const item = known ?? this.next();
    this.outlines[item] = outline;
    this.trackItems.set(key, item);
    return item;
  }

  track(ref: string, color: number | null): number {
    return this.trackItem(this.trackIndex(ref), ref, color);
  }

  laid(catalog: number, piece: string, color: number | null): number {
    if (catalog >= this.laidItems.length) {
      const grown = new Int32Array(Math.max(this.laidItems.length * 2, catalog + 1)).fill(-1);
      grown.set(this.laidItems);
      this.laidItems = grown;
    }
    const plain = this.laidItems[catalog] ?? -1;
    if (color === null && plain >= 0) return plain;
    if (plain < 0) this.laidItems[catalog] = this.track(piece, null);
    return color === null ? (this.laidItems[catalog] ?? 0) : this.track(piece, color);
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
        shapes.placedModel(chunk.refId[slot] ?? 0, ref, chunk.colorId[slot] ?? 0),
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
