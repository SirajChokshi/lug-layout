import type {
  IPlanSceneBackend,
  PlanInstances,
  PlanOwnerTints,
  PlanPartLines,
  PlanSprite,
} from "@brr/render";

export class RecordingPlanScene implements IPlanSceneBackend {
  readonly sprites = new Map<number, PlanSprite>();
  readonly placements = new Map<number, PlanInstances>();
  readonly partLines = new Map<number, PlanPartLines>();
  readonly partGlyphs = new Map<number, PlanSprite>();
  trackLevels: Float64Array = new Float64Array(0);
  ownerTints: PlanOwnerTints | null = null;

  setTrackLevels(heightsLdu: Float64Array): void {
    this.trackLevels = heightsLdu;
  }

  setLevelGlyph(): void {}

  setLevelBand(): void {}

  setOwnerTints(tints: PlanOwnerTints | null): void {
    this.ownerTints = tints;
  }

  setSprite(id: number, sprite: PlanSprite): void {
    this.sprites.set(id, sprite);
  }

  setPlacements(key: number, instances: PlanInstances): void {
    this.placements.set(key, instances);
  }

  deletePlacements(key: number): void {
    this.placements.delete(key);
  }

  setPartLines(partIndex: number, lines: PlanPartLines): void {
    this.partLines.set(partIndex, lines);
  }

  setPartGlyph(partIndex: number, sprite: PlanSprite): void {
    this.partGlyphs.set(partIndex, sprite);
  }

  setPaintColors(): void {}
}

function u32(value: number): ReadonlyArray<number> {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];
}

export function onePixelGlyph(code: number): Uint8Array {
  return Uint8Array.from([
    ..."BRRGLYF2".split("").map((char) => char.charCodeAt(0)),
    8,
    4,
    ...u32(0),
    ...u32(0),
    ...u32(1),
    ...u32(1),
    ...u32(0),
    ...u32(1),
    ...u32(code),
    ...u32(1),
    0,
    16,
    0,
    0,
    ...u32(1),
    0,
    0,
    ...u32(1),
    0,
    0,
    0,
    0,
    ...u32(4),
    8,
    8,
    7,
    7,
  ]);
}
