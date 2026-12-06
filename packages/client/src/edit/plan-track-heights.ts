import { outlinesOverlap, type TrackGraph } from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import {
  GROUND_CENTRELINE_SRGB,
  PLAN_SCENE_BACKEND,
  SUPPORT_FLOATS,
  SUPPORT_MAX_X,
  SUPPORT_MAX_Z,
  SUPPORT_MIN_X,
  SUPPORT_MIN_Z,
  SUPPORT_Y,
  srgbHex,
  trackLevelTone,
  trackRampFootTone,
  type IPlanSceneBackend,
  type TrackLevelTone,
} from "@brr/render";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import { EDITOR_CAMERA, TRACK_WORLD } from "../tokens.ts";
import type { PlacedModel, PlacedModels } from "./placed-chunks.ts";
import { heightText } from "./size-labels.ts";
import type { RaisedSpan, TrackDrawing } from "./track-drawing.ts";
import type { TrackHeightProfile } from "./track-height-labels.ts";
import type { ITrackWorld } from "./track-world.ts";

const GROUND_PLATES = 0;
const RECT_FLOATS = 8;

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
  readonly supports: number;
}

export interface IPlanTrackHeights {
  view(): TrackHeightKeyView | null;
  subscribe(listener: () => void): () => void;
  refresh(): void;
}

interface Measured {
  readonly key: TrackHeightKeyView | null;
  readonly levels: Float64Array;
  readonly supports: Float64Array;
}

const NOTHING_RAISED: Measured = {
  key: null,
  levels: new Float64Array(0),
  supports: new Float64Array(0),
};

export function trackLevelPlates({ layout }: TrackHeightProfile): ReadonlyArray<number> {
  const decks = new Set<number>();
  let highest = GROUND_PLATES;
  for (let p = 0; p < layout.count; p++) {
    const y = layout.yPlates(p);
    const rise = layout.rise(p);
    highest = Math.max(highest, y, y + rise);
    if (rise === 0 && y > GROUND_PLATES) decks.add(y);
  }
  if (decks.size === 0 && highest > GROUND_PLATES) decks.add(highest);
  return [...decks].toSorted((a, b) => a - b);
}

function hasRamps({ layout }: TrackHeightProfile): boolean {
  for (let p = 0; p < layout.count; p++) {
    const rise = layout.rise(p);
    if (rise !== 0 && Math.max(layout.yPlates(p), layout.yPlates(p) + rise) > GROUND_PLATES) {
      return true;
    }
  }
  return false;
}

function swatchOf(tone: TrackLevelTone): TrackHeightSwatch {
  return { fill: srgbHex(tone.fillSrgb), ink: srgbHex(tone.inkSrgb), inkWidthPx: tone.inkWidthPx };
}

function rectOutline(model: PlacedModel, out: Float64Array): Float64Array {
  const { minX, minZ, maxX, maxZ } = model.box;
  out.set([minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ]);
  return out;
}

function standsUnder(model: PlacedModel, span: RaisedSpan, rect: Float64Array): boolean {
  const { box } = model;
  if (box.minY >= span.bottomLdu || box.maxY < span.bottomLdu || box.maxY > span.topLdu) {
    return false;
  }
  return outlinesOverlap(rectOutline(model, rect), 0, 0, span.outline, 0, 0);
}

export function raisedTrackSupports(
  spans: ReadonlyArray<RaisedSpan>,
  models: ReadonlyArray<PlacedModel>,
): Float64Array {
  const rect = new Float64Array(RECT_FLOATS);
  const tops = new Map<PlacedModel, number>();
  for (const span of spans) {
    for (const model of models) {
      if (!standsUnder(model, span, rect)) continue;
      tops.set(model, Math.max(tops.get(model) ?? span.topLdu, span.topLdu));
    }
  }
  const supports = new Float64Array(tops.size * SUPPORT_FLOATS);
  let at = 0;
  for (const [model, top] of tops) {
    supports[at + SUPPORT_MIN_X] = model.box.minX;
    supports[at + SUPPORT_MIN_Z] = model.box.minZ;
    supports[at + SUPPORT_MAX_X] = model.box.maxX;
    supports[at + SUPPORT_MAX_Z] = model.box.maxZ;
    supports[at + SUPPORT_Y] = top;
    at += SUPPORT_FLOATS;
  }
  return supports;
}

function measured(drawing: TrackDrawing, placed: PlacedModels): Measured {
  const profile = drawing.heightProfile();
  const plates = trackLevelPlates(profile);
  if (plates.length === 0) return NOTHING_RAISED;
  const rows = plates.map((level, rank): TrackHeightRow => ({
    plates: level,
    text: heightText(level * PLATE_LDU),
    ...swatchOf(trackLevelTone(rank, plates.length)),
  }));
  const supports = raisedTrackSupports(drawing.raisedSpans(), placed.models());
  return {
    key: {
      rows,
      groundInk: srgbHex(GROUND_CENTRELINE_SRGB),
      rampFoot: hasRamps(profile) ? swatchOf(trackRampFootTone()) : null,
      supports: supports.length / SUPPORT_FLOATS,
    },
    levels: Float64Array.from(plates, (level) => level * PLATE_LDU),
    supports,
  };
}

@injectable()
export class PlanTrackHeights implements IPlanTrackHeights {
  private readonly listeners = new Set<() => void>();
  private state: TrackHeightKeyView | null = null;
  private measuredKey: TrackHeightKeyView | null = null;
  private graph: TrackGraph | null = null;
  private placed: PlacedModels | null = null;
  private placedVersion = -1;

  constructor(
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "planLduPerPx">,
    @inject(TRACK_WORLD) private readonly tracks: Pick<ITrackWorld, "drawing" | "placedModels">,
    @inject(PLAN_SCENE_BACKEND)
    private readonly plan: Pick<IPlanSceneBackend, "setTrackLevels" | "setTrackSupports">,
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
    const placed = this.tracks.placedModels();
    if (graph !== this.graph || placed !== this.placed || placed.version !== this.placedVersion) {
      this.graph = graph;
      this.placed = placed;
      this.placedVersion = placed.version;
      const next = drawing ? measured(drawing, placed) : NOTHING_RAISED;
      this.plan.setTrackLevels(next.levels);
      this.plan.setTrackSupports(next.supports);
      this.measuredKey = next.key;
    }
    const shown = this.camera.planLduPerPx() === null ? null : this.measuredKey;
    if (shown === this.state) return;
    this.state = shown;
    for (const listener of this.listeners) listener();
  }
}
