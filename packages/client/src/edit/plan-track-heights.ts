import type { TrackGraph } from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import {
  EVERY_LEVEL_FROM,
  EVERY_LEVEL_TO,
  GROUND_CENTRELINE_SRGB,
  LevelBand,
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

export interface PlanLevelRow {
  readonly plates: number;
  readonly text: string;
}

export interface PlanLevelView {
  readonly rows: ReadonlyArray<PlanLevelRow>;
  readonly chosen: number | null;
}

export interface IPlanTrackHeights {
  view(): TrackHeightKeyView | null;
  levels(): PlanLevelView | null;
  choose(plates: number | null): void;
  onChosen(listener: () => void): void;
  modelLevelsFrom(source: () => ReadonlyArray<number>): void;
  holds(bottomLdu: number): boolean;
  seats(topLdu: number): boolean;
  subscribe(listener: () => void): () => void;
  refresh(): void;
}

const NO_MODEL_LEVELS = (): ReadonlyArray<number> => [];

function levelRows(raised: ReadonlyArray<number>): ReadonlyArray<PlanLevelRow> {
  return raised.length === 0
    ? []
    : [GROUND_PLATES, ...raised].map((plates) => ({
        plates,
        text: plates === GROUND_PLATES ? "On the table" : heightText(plates * PLATE_LDU),
      }));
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
  private bandChanged = false;
  private levelsKey: TrackHeightKeyView | null = null;
  private levelsModels: ReadonlyArray<number> | null = null;
  private readonly band = new LevelBand();
  private chosen: number | null = null;
  private raised: ReadonlyArray<number> = [];
  private rows: ReadonlyArray<PlanLevelRow> = [];
  private levelView: PlanLevelView | null = null;
  private modelLevels: () => ReadonlyArray<number> = NO_MODEL_LEVELS;
  private chosenListener: () => void = () => undefined;

  constructor(
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "planLduPerPx">,
    @inject(TRACK_WORLD) private readonly tracks: Pick<ITrackWorld, "drawing">,
    @inject(PLAN_SCENE_BACKEND)
    private readonly plan: Pick<IPlanSceneBackend, "setTrackLevels" | "setLevelBand">,
  ) {}

  view(): TrackHeightKeyView | null {
    return this.state;
  }

  levels(): PlanLevelView | null {
    return this.levelView;
  }

  choose(plates: number | null): void {
    this.chosen = plates !== null && this.rows.some((row) => row.plates === plates) ? plates : null;
    this.refresh();
  }

  onChosen(listener: () => void): void {
    this.chosenListener = listener;
  }

  modelLevelsFrom(source: () => ReadonlyArray<number>): void {
    this.modelLevels = source;
  }

  holds(bottomLdu: number): boolean {
    return this.band.holds(bottomLdu);
  }

  seats(topLdu: number): boolean {
    return topLdu >= this.band.fromLdu && topLdu <= this.band.toLdu;
  }

  private holdTrackEnds(): void {
    this.tracks.drawing()?.holdLevel(this.band.active ? this.holdsLevel : null);
  }

  private readonly holdsLevel = (bottomLdu: number): boolean => this.band.holds(bottomLdu);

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
    const inPlan = this.camera.planLduPerPx() !== null;
    const shown = inPlan ? this.measuredKey : null;
    this.measureLevels();
    this.applyBand();
    this.holdTrackEnds();
    const levelsChanged = this.showLevels(inPlan);
    if (this.bandChanged) {
      this.bandChanged = false;
      this.chosenListener();
    }
    if (shown === this.state && !levelsChanged) return;
    this.state = shown;
    for (const listener of this.listeners) listener();
  }

  private measureLevels(): void {
    const models = this.modelLevels();
    if (this.measuredKey === this.levelsKey && models === this.levelsModels) return;
    this.levelsKey = this.measuredKey;
    this.levelsModels = models;
    const track = this.measuredKey?.rows.map((row) => row.plates) ?? [];
    let raised = track;
    if (models.some((plates) => !track.includes(plates))) {
      raised = [...new Set([...track, ...models])].toSorted((a, b) => a - b);
    }
    if (
      raised.length === this.raised.length &&
      raised.every((plates, i) => plates === this.raised[i])
    )
      return;
    this.raised = raised;
    this.rows = levelRows(raised);
    if (this.chosen !== null && !this.rows.some((row) => row.plates === this.chosen)) {
      this.chosen = null;
      this.chosenListener();
    }
  }

  private showLevels(inPlan: boolean): boolean {
    const rows = inPlan ? this.rows : NO_ROWS;
    const current = this.levelView;
    if (rows.length === 0) {
      if (current === null) return false;
      this.levelView = null;
      return true;
    }
    if (current?.rows === rows && current.chosen === this.chosen) return false;
    this.levelView = { rows, chosen: this.chosen };
    return true;
  }

  private applyBand(): void {
    const chosen = this.chosen;
    const inPlan = this.camera.planLduPerPx() !== null;
    if (chosen === null || !inPlan) {
      if (this.band.set(EVERY_LEVEL_FROM, EVERY_LEVEL_TO)) {
        this.banded(EVERY_LEVEL_FROM, EVERY_LEVEL_TO);
      }
      return;
    }
    const from = chosen === GROUND_PLATES ? EVERY_LEVEL_FROM : chosen * PLATE_LDU;
    const next = this.raised.find((plates) => plates > chosen);
    const to = next === undefined ? EVERY_LEVEL_TO : next * PLATE_LDU;
    if (this.band.set(from, to)) this.banded(from, to);
  }

  private banded(from: number, to: number): void {
    this.plan.setLevelBand(from, to);
    this.bandChanged = true;
  }
}

const NO_ROWS: ReadonlyArray<PlanLevelRow> = [];
