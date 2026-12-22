import type { KernelChanges, KernelFootprint } from "@brr/domain";
import type { GuideKind, GuideSegment } from "@brr/render";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import {
  BASE_LAYER_ID,
  decodeTrackPosition,
  type PlacementRecordV2,
  type TrackRecordV2,
} from "@brr/schema/world";

export interface VersionRecords {
  readonly placements: ReadonlyArray<PlacementRecordV2>;
  readonly track: ReadonlyArray<TrackRecordV2>;
}

export interface VersionShapes {
  modelBox(record: PlacementRecordV2): readonly [number, number, number, number] | null;
  trackPiece(ref: string): {
    readonly piece: string;
    readonly outline: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  } | null;
}

export interface VersionMarks {
  readonly added: number;
  readonly removed: number;
  readonly moved: number;
  readonly guides: ReadonlyArray<GuideSegment>;
}

const CHANGE_KINDS: ReadonlyArray<GuideKind> = ["added", "removed", "moved"];
const SEGMENT_FLOATS = 7;

class Numbering {
  private readonly ids = new Map<string, number>();

  of(key: string): number {
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.ids.size;
      this.ids.set(key, id);
    }
    return id;
  }
}

export function versionFootprints(
  records: VersionRecords,
  shapes: VersionShapes,
  numbering: { item(key: string): number; layer(key: number): number },
): KernelFootprint[] {
  const models = records.placements.map((record): KernelFootprint => {
    const box = shapes.modelBox(record);
    return {
      item: numbering.item(`model ${record.ref} ${record.color}`),
      frame: "lattice",
      position: [record.x, 0, 0, 0, record.z, 0, 0, 0],
      turn: record.rot,
      yPlates: record.yPlates,
      risePlates: 0,
      tag: numbering.layer(record.layer ?? BASE_LAYER_ID),
      unitsPerLdu: 1,
      rings:
        box === null
          ? []
          : [
              [
                [box[0], box[1]],
                [box[2], box[1]],
                [box[2], box[3]],
                [box[0], box[3]],
              ],
            ],
    };
  });
  const track = records.track.map((record): KernelFootprint => {
    const piece = shapes.trackPiece(record.ref);
    return {
      item: numbering.item(`track ${piece?.piece ?? record.ref} ${record.color ?? ""}`),
      frame: "field",
      position: decodeTrackPosition(record.position),
      turn: record.heading,
      yPlates: record.yPlates,
      risePlates: record.rise ?? 0,
      tag: numbering.layer(record.layer ?? BASE_LAYER_ID),
      unitsPerLdu: OUTLINE_UNITS_PER_LDU,
      rings: piece?.outline ?? [],
    };
  });
  return [...models, ...track];
}

export function versionNumbering(): { item(key: string): number; layer(key: number): number } {
  const items = new Numbering();
  const layers = new Numbering();
  return { item: (key) => items.of(key), layer: (key) => layers.of(String(key)) };
}

export function versionMarks({ added, removed, moved, segments }: KernelChanges): VersionMarks {
  const guides: GuideSegment[] = [];
  for (let at = 0; at + SEGMENT_FLOATS <= segments.length; at += SEGMENT_FLOATS) {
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
