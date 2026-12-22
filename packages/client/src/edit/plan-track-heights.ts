import type { TrackGraph } from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import {
  GROUND_CENTRELINE_SRGB,
  PLAN_SCENE_BACKEND,
  srgbHex,
  trackLevelTone,
  trackRampFootTone,
  type IPlanSceneBackend,
  type TrackLevelTone,
} from "@brr/render";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import { EDITOR_CAMERA, TRACK_WORLD } from "../tokens.ts";
import { heightText } from "./size-labels.ts";
import type { TrackDrawing } from "./track-drawing.ts";
import type { ITrackWorld } from "./track-world.ts";

const GROUND_PLATES = 0;

export interface TrackHeightSwatch {
  readonly fill: string;
  readonly ink: string;
  readonly inkWidthPx: number;
}

export interface TrackHeightRow extends TrackHeightSwatch {
  readonly plates: number;
  readonly text: string;
}

export interface TrackHeightKeyView {
  readonly rows: ReadonlyArray<TrackHeightRow>;
  readonly groundInk: string;
  readonly rampFoot: TrackHeightSwatch | null;
}

export interface IPlanTrackHeights {
  view(): TrackHeightKeyView | null;
  subscribe(listener: () => void): () => void;
  refresh(): void;
}

type PieceHeights = TrackDrawing["layoutHeights"];

export function trackLevelPlates(pieces: PieceHeights): ReadonlyArray<number> {
  const decks = new Set<number>();
  let highest = GROUND_PLATES;
  for (let p = 0; p < pieces.count; p++) {
    const y = pieces.yPlates(p);
    const rise = pieces.rise(p);
    highest = Math.max(highest, y, y + rise);
    if (rise === 0 && y > GROUND_PLATES) decks.add(y);
  }
  if (decks.size === 0 && highest > GROUND_PLATES) decks.add(highest);
  return [...decks].toSorted((a, b) => a - b);
}

function hasRamps(pieces: PieceHeights): boolean {
  for (let p = 0; p < pieces.count; p++) {
    const y = pieces.yPlates(p);
    const rise = pieces.rise(p);
    if (rise !== 0 && Math.max(y, y + rise) > GROUND_PLATES) return true;
  }
  return false;
}

function swatchOf(tone: TrackLevelTone): TrackHeightSwatch {
  return { fill: srgbHex(tone.fillSrgb), ink: srgbHex(tone.inkSrgb), inkWidthPx: tone.inkWidthPx };
}

function keyOf(pieces: PieceHeights, plates: ReadonlyArray<number>): TrackHeightKeyView | null {
  if (plates.length === 0) return null;
  return {
    rows: plates.map((level, rank) => ({
      plates: level,
      text: heightText(level * PLATE_LDU),
      ...swatchOf(trackLevelTone(rank, plates.length)),
    })),
    groundInk: srgbHex(GROUND_CENTRELINE_SRGB),
    rampFoot: hasRamps(pieces) ? swatchOf(trackRampFootTone()) : null,
  };
}

@injectable()
export class PlanTrackHeights implements IPlanTrackHeights {
  private readonly listeners = new Set<() => void>();
  private state: TrackHeightKeyView | null = null;
  private measuredKey: TrackHeightKeyView | null = null;
  private graph: TrackGraph | null = null;

  constructor(
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "planLduPerPx">,
    @inject(TRACK_WORLD) private readonly tracks: Pick<ITrackWorld, "drawing">,
    @inject(PLAN_SCENE_BACKEND)
    private readonly plan: Pick<IPlanSceneBackend, "setTrackLevels">,
  ) {}

  view(): TrackHeightKeyView | null {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  refresh(): void {
    const drawing = this.tracks.drawing();
    const graph = drawing?.trackGraph ?? null;
    if (graph !== this.graph) {
      this.graph = graph;
      const pieces = drawing?.layoutHeights;
      const plates = pieces ? trackLevelPlates(pieces) : [];
      this.plan.setTrackLevels(Float64Array.from(plates, (level) => level * PLATE_LDU));
      this.measuredKey = pieces ? keyOf(pieces, plates) : null;
    }
    const shown = this.camera.planLduPerPx() === null ? null : this.measuredKey;
    if (shown === this.state) return;
    this.state = shown;
    for (const listener of this.listeners) listener();
  }
}
