import type { PartAsset, PartShapeAsset } from "@brr/catalog";
import type { PoseStatus } from "@brr/schema/bundle";
import type { Reason } from "@brr/schema/outcome";
import { NO_FIT_MISS } from "./smart-run.ts";
import {
  CANDIDATE_HEIGHT,
  CANDIDATE_HELD,
  CANDIDATE_JOINS,
  CANDIDATE_PLACEMENT,
  CANDIDATE_TARGET,
  CANDIDATE_WORDS,
  MAX_CANDIDATES,
  NO_TARGET,
  arrangementSpan,
  type AppliedEdit,
  type HeldBody,
  type InsertionEnds,
  type LayerTable,
  type TrackArrangement,
  type TrackChange,
  type TrackPieceAt,
} from "@brr/domain";
import {
  PLATE_LDU,
  PLATE_SIXTEENTHS,
  QUARTER_TURN_16,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  ZETA16_ORDER,
  zeta16ToStuds,
  type PlaneStuds,
  type Pose16,
} from "@brr/math";
import {
  SCENE_BACKEND,
  type ChunkInstances,
  type GroundRect,
  type ISceneBackend,
} from "@brr/render";
import { inject, injectable } from "inversify";
import { partDisplayTitle } from "../bom/part-labels.ts";
import { trainLabel } from "../catalog/model-label.ts";
import type {
  CatalogColorView,
  CatalogItemView,
  IPlaceableCatalog,
} from "../catalog/placeable-catalog.ts";
import {
  HeldConnectors,
  candidatePose16,
  candidateYPlates,
  keepCandidate,
  sameCandidate,
  type ConnectorAim,
  type IConnectorSnap,
} from "../connect/connector-snap.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import { isLayoutPending, LAYOUT_PENDING } from "../layout/layout-link.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import {
  CONNECTOR_SNAP,
  LAYER_SERVICE,
  PLACEABLE_CATALOG,
  PLAN_SERVICE,
  RAIL_YARD,
  SMART_TRACK_STORE,
  TABLE_GROUND,
  TRACK_BRUSH_STORE,
  TRACK_WORLD,
  WORLD_SESSION,
} from "../tokens.ts";
import type { ITableGround } from "../ground/table-ground.ts";
import type { IRailYard } from "../trains/rail-yard.ts";
import { NO_SIZE, studsText } from "./size-labels.ts";
import type { NoFit } from "./smart-run.ts";
import type { ISmartTrackStore } from "./smart-track-store.ts";
import { DEGREES_PER_SIXTEENTH, trackPieceSize } from "./track-piece-size.ts";
import type { DragTargetView, PieceCount, RailMismatch, SmartSkip } from "./track-drag.ts";
import { TRACK_REASON, TRACK_REMEDY } from "./track-reasons.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import { REASON, REMEDY } from "../outcomes/outcome-codes.ts";
import type { LayerReason } from "../layers/layer-service.ts";
import { layerSubject, trainSubject } from "../outcomes/reason-subjects.ts";
import type { ITrackBrushStore } from "./track-brush-store.ts";
import { colorDisplayName } from "../catalog/palette-index.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";
import { TrackEndMarkers } from "./track-end-markers.ts";
import {
  END_PICK_FLOOR_LDU,
  RAMP_RATES,
  type HeldShortfall,
  type JoinWithheld,
  type OuterLoopRefusal,
  type PieceSnap,
  type SnapJoint,
  type SwitchLeverView,
  type TrackBlock,
  type TrackBomLine,
  type TrackDragView,
  type TrackDrawing,
  type TrackGapView,
  type TrackLoopsView,
  type KitPart,
  type PreviewGhost,
  type TrackRoom,
  MIN_LADDER_SIDINGS,
  type TrackBlueprint,
  type TrackBrushView,
  type TrackPreviewSupport,
  type TrackSystemView,
  systemOfTool,
  toolKeyOf,
} from "./track-drawing.ts";
import type { ExtensionRun, ExtensionTurn, TrackExtendView } from "./track-extension.ts";
import type { Lever } from "./track-pieces.ts";
import type { TrackSolveStats } from "./solve-samples.ts";
import type {
  CrossingView,
  ITrackWorld,
  ModelTrackCounts,
  TrackLowClearanceView,
  TrackUnsupportedView,
} from "./track-world.ts";
import type { TallestTrain } from "../trains/tallest-train.ts";
import type { TurnDirection } from "./turn.ts";
import { worldReadOnly, type IWorldSession } from "./world-session.ts";

export interface CatalogPartView {
  readonly id: string;
  readonly title: string;
}

export type TrackCommitResult =
  | "laid"
  | "joined"
  | "refused-impossible"
  | "refused-blocked"
  | "refused-limit"
  | "refused-too-steep"
  | "refused-changed"
  | "refused-layer"
  | "refused-piers"
  | "switch-straight"
  | "switch-branching";

export interface TrackPieceView {
  readonly item: string;
  readonly label: string;
  readonly otherBrush: string | null;
  readonly mixedRails: ReadonlyArray<RailMismatch>;
  readonly resizable: boolean;
  readonly snapped: boolean;
  readonly replaces: number;
  readonly newOpenEnds: number;
  readonly joins: number;
  readonly misses: number;
  readonly connector: number;
  readonly connectors: number;
  readonly mirror: string | null;
  readonly blocked: TrackBlock | null;
  readonly offJointStuds: number | null;
  readonly shortfall: HeldShortfall | null;
  readonly spanStuds: number;
  readonly noun: string;
  readonly shorter: boolean;
  readonly onLaid: boolean;
  readonly hangs: number;
}

export interface HeldTrackAim {
  readonly degrees: number;
  readonly end: number;
  readonly attachesAt: PlaneStuds | null;
}

export interface TrackView {
  readonly pieces: number;
  readonly modelPieces: number;
  readonly derivedPieces: number;
  readonly runFramePieces: number;
  readonly offField: number;
  readonly unanchored: number;
  readonly bom: ReadonlyArray<TrackBomLine>;
  readonly openEnds: number;
  readonly joins: number;
  readonly coincidentEndIssues: number;
  readonly gaps: ReadonlyArray<TrackGapView>;
  readonly switches: ReadonlyArray<SwitchLeverView>;
  readonly held: TrackPieceView | null;
  readonly heldAim: HeldTrackAim | null;
  readonly drag: TrackDragView | null;
  readonly extend: TrackExtendView | null;
  readonly extendMixedRails: ReadonlyArray<RailMismatch>;
  readonly overhangs: number;
  readonly seams: number;
  readonly room: TrackRoom | null;
  readonly loops: TrackLoopsView;
  readonly lastCommit: TrackCommitResult | null;
  readonly lastBlock: TrackBlock | null;
  readonly lastWithheld: JoinWithheld | null;
  readonly lastNoFit: NoFit | null;
  readonly lastFitMiss: ReadonlyArray<Reason>;
  readonly lastUnsupported: TrackUnsupportedView | null;
  readonly lastOverhangs: number;
  readonly lastMismatched: ReadonlyArray<RailMismatch>;
  readonly unsupported: number | null;
  readonly crossings: ReadonlyArray<CrossingView>;
  readonly solve: TrackSolveStats | null;
  readonly placingPiers: boolean;
  readonly lowClearance: number | null;
  readonly lastLowClearance: TrackLowClearanceView | null;
  readonly height: TrackHeightView;
  readonly preview: TrackPreviewSupport | null;
  readonly lastPiers: number;
  readonly smart: boolean;
  readonly lastSmartSkip: SmartSkip | null;
}

export interface TrackHeightView {
  readonly drawingPlates: number;
  readonly drawingLdu: number;
  readonly rampPlates: number;
  readonly rampRates: ReadonlyArray<number>;
  readonly tallestTrain: TallestTrain | null;
  readonly buildPiers: boolean;
  readonly straightStuds: number;
}

export interface TrackToolView {
  readonly item: string;
  readonly status: PoseStatus;
  readonly active: boolean;
}

export interface TrackBrushChoice {
  readonly brush: string;
  readonly name: string;
  readonly label: string;
  readonly aliases: ReadonlyArray<string>;
  readonly color: CatalogColorView | null;
  readonly tool: string | null;
  readonly pieces: number;
  readonly active: boolean;
  readonly thirdPartyVendor: string | null;
}

export interface TrackEditView {
  readonly track: TrackView | null;
  readonly trackNotDrawable: ReadonlyArray<CatalogPartView>;
  readonly trackTools: ReadonlyArray<TrackToolView>;
  readonly trackBrushes: ReadonlyArray<TrackBrushChoice>;
  readonly trackCategory: string | null;
}

interface TrackEditSample {
  readonly item: string;
  readonly rot: number;
  readonly x: number;
  readonly z: number;
}

export interface KeptTrackPiece {
  readonly label: string;
  readonly x: number;
  readonly z: number;
  readonly reason: string;
}

export interface TrackReplacement {
  readonly change: TrackChange;
  readonly kept: ReadonlyArray<KeptTrackPiece>;
}

export interface TrackClickRefusal {
  readonly item: string;
  readonly x: number;
  readonly z: number;
  readonly cause: Reason;
  readonly subject: string | null;
}

type LayOrigin =
  | {
      readonly kind: "drag";
      readonly mismatched: ReadonlyArray<RailMismatch>;
      readonly goal: Pose16 | null;
      readonly smartSkip: SmartSkip | null;
      readonly end: Pose16 | null;
      readonly blocked: TrackBlock | null;
      readonly withheld: JoinWithheld | null;
      readonly noFit: NoFit | null;
      readonly fitMiss: ReadonlyArray<Reason>;
    }
  | {
      readonly kind: "extension";
      readonly mismatched: ReadonlyArray<RailMismatch>;
      readonly goal: Pose16 | null;
      readonly run: ExtensionRun;
      readonly end: Pose16;
    }
  | {
      readonly kind: "loop";
      readonly mismatched: ReadonlyArray<RailMismatch>;
      readonly goal: Pose16;
    }
  | {
      readonly kind: "held";
      readonly mismatched: ReadonlyArray<RailMismatch>;
      readonly joinsBefore: number;
    };

function commitOf(track: TrackDrawing, origin: LayOrigin): TrackCommitResult {
  switch (origin.kind) {
    case "drag":
    case "extension":
      return origin.goal !== null && track.joinsAt(origin.goal) ? "joined" : "laid";
    case "loop":
      return track.joinsAt(origin.goal) ? "joined" : "laid";
    case "held":
      return track.joinedPairs() > origin.joinsBefore ? "joined" : "laid";
    default: {
      const unhandled: never = origin;
      throw new Error(`unhandled lay origin ${String(unhandled)}`);
    }
  }
}

export interface TrackLayRequest {
  readonly change: TrackChange;
  readonly sample: TrackEditSample | null;
  readonly origin: LayOrigin;
}

export interface SwitchThrowRequest {
  readonly change: TrackChange;
  readonly sample: TrackEditSample;
  readonly lever: Lever;
}

export type TrackDragEnd =
  | { readonly kind: "idle" }
  | { readonly kind: "click" }
  | { readonly kind: "settled" }
  | { readonly kind: "lay"; readonly lay: TrackLayRequest };

export type HeldPlacement =
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly refusal: TrackClickRefusal }
  | { readonly kind: "lay"; readonly lay: TrackLayRequest };

export type ExtensionAttempt =
  | { readonly kind: "none" }
  | { readonly kind: "blocked" }
  | { readonly kind: "lay"; readonly lay: TrackLayRequest };

export type SwitchAttempt =
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly refusal: TrackClickRefusal }
  | { readonly kind: "throw"; readonly thrown: SwitchThrowRequest };

export type HandSwapAttempt =
  | { readonly kind: "none" }
  | { readonly kind: "shapes-awaited" }
  | { readonly kind: "refused"; readonly refusal: TrackClickRefusal }
  | { readonly kind: "swap"; readonly change: TrackChange };

export interface ITrackEditSession {
  start(): ReadonlyArray<CatalogItemView>;
  view(): TrackEditView;
  chooseBrush(id: string): boolean;
  pick(id: string): boolean;
  itemInstances(id: string): ChunkInstances | null;
  itemLaidInstances(id: string): ChunkInstances | null;
  drop(): void;
  activeTool(): string | null;
  holding(): boolean;
  dragging(): boolean;
  showHeld(
    hovering: boolean,
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
  ): TrackEditView | null;
  refreshPreview(
    trackMode: boolean,
    hovering: boolean,
    hitX: number,
    hitZ: number,
  ): TrackEditView | null;
  repaint(trackMode: boolean, hovering: boolean, hitX: number, hitZ: number): TrackEditView | null;
  refreshDragPreview(trackMode: boolean): TrackEditView | null;
  beginDrag(
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
    thirdParty: boolean,
  ): void;
  moveDrag(hitX: number, hitZ: number): TrackEditView;
  continueClosure(deadlineMs: number): TrackEditView | null;
  graphSettled(): void;
  endDrag(
    hit: boolean,
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
  ): TrackDragEnd;
  onExtension(hitX: number, hitZ: number): boolean;
  extend(turn: ExtensionTurn | null): ExtensionAttempt;
  appendPiece(id: string): ExtensionAttempt;
  nextPreviewEnd(): boolean;
  cycleChoice(step: 1 | -1): boolean;
  selectChoice(index: number): boolean;
  paintPreview(): TrackEditView | null;
  selectDescent(): boolean;
  dropExtension(): boolean;
  armNear(xLdu: number, zLdu: number): boolean;
  scanLoops(deadlineMs: number): TrackEditView | null;
  advanceLoops(deadlineMs: number): void;
  previewLoop(key: string | null): boolean;
  closeLoop(key: string | null): TrackLayRequest | null;
  placeHeld(latticeX: number, latticeZ: number): HeldPlacement;
  throwSwitchAt(hitX: number, hitZ: number): SwitchAttempt;
  throwSwitches(pieces: ReadonlyArray<number>): SwitchAttempt;
  swapSwitchHand(pieces: ReadonlyArray<number>): HandSwapAttempt;
  switchRefusal(piece: number, x: number, z: number): TrackClickRefusal | null;
  replacePieces(from: string, to: string): TrackReplacement | null;
  finishLay(lay: TrackLayRequest, change: TrackChange): void;
  refreshLaySupport(): void;
  layOutcome(): number;
  edited(edit: Pick<AppliedEdit, "step" | "track" | "kind">): void;
  settleLay(lay: TrackLayRequest): void;
  finishThrow(thrown: SwitchThrowRequest): void;
  piering(): boolean;
  setPiering(on: boolean): void;
  notePiers(count: number): void;
  buildsPiers(): boolean;
  setBuildPiers(on: boolean): void;
  abandonLay(): void;
  refuseOnLayer(reason: LayerReason): void;
  refuseWithoutPiers(): void;
  raise(plates: number, target?: number): number | null;
  drawingPlates(): number;
  setRampPlates(plates: number): boolean;
  interruptDrag(): void;
  clearEnds(): void;
  layersChanged(): void;
  resetWorld(): void;
  targetEnds(targets: ReadonlyArray<number>): void;
  turnHeld(direction: TurnDirection): void;
  nextConnector(): void;
  mirror(): string | null;
  resizeHeld(step: 1 | -1): boolean;
  setSmart(on: boolean): void;
}

const TRACK_TOOL_PREFIX = "track:";

export function defaultTrackTool(tools: ReadonlyArray<TrackToolView>): string | null {
  return tools[0]?.item ?? null;
}

export function trackToolId(system: string): string {
  return `${TRACK_TOOL_PREFIX}${system}`;
}

function trackToolSystem(id: string): string | null {
  return id.startsWith(TRACK_TOOL_PREFIX) ? id.slice(TRACK_TOOL_PREFIX.length) : null;
}

export function blueprintId(blueprint: TrackBlueprint, system: string): string {
  return `${TRACK_BLUEPRINT_PREFIX}${blueprint}:${system}`;
}

function blueprintOf(
  track: TrackDrawing,
  id: string,
): { readonly blueprint: TrackBlueprint; readonly system: string } | null {
  if (!id.startsWith(TRACK_BLUEPRINT_PREFIX)) return null;
  const [name = "", ...rest] = id.slice(TRACK_BLUEPRINT_PREFIX.length).split(":");
  const tool = rest.join(":");
  const blueprint = track.blueprints(systemOfTool(tool)).find((known) => known === name);
  return blueprint === undefined ? null : { blueprint, system: tool };
}

function curveRadiusStuds(curve: KitPart | null): number | null {
  const arc = curve?.piece.routes[0]?.segments.find((segment) => segment.kind === "arc");
  return arc?.kind === "arc" ? Math.round(arc.radiusLdu / STUD_LDU) : null;
}

export const TRACK_PIECE_PREFIX = "track-piece:";
export const TRACK_BLUEPRINT_PREFIX = "track-blueprint:";
export const TRACK_BLUEPRINT_GROUP = "track-blueprints";
const TRACK_BLUEPRINT_GROUP_LABEL = "Track blueprints";
const BLUEPRINT_LABELS: Readonly<Record<TrackBlueprint, string>> = {
  oval: "Oval",
  "double-oval": "Double oval",
  "passing-siding": "Passing siding",
  crossover: "Crossover",
  "reversing-loop": "Reversing loop",
  "yard-ladder": "Yard ladder",
};
const PIECE_ALIASES: Readonly<Partial<Record<KitPart["piece"]["kind"], ReadonlyArray<string>>>> = {
  switch: ["points", "turnout"],
};
const BLUEPRINT_ALIASES: Readonly<Record<TrackBlueprint, ReadonlyArray<string>>> = {
  oval: ["loop", "circuit"],
  "double-oval": ["double track", "double loop", "circuit"],
  "passing-siding": ["passing loop", "loop"],
  crossover: ["double track", "cross over"],
  "reversing-loop": ["balloon loop", "return loop"],
  "yard-ladder": ["yard", "sidings", "fan"],
};
const BLUEPRINT_SIZES: Readonly<Record<TrackBlueprint, number | null>> = {
  oval: 2,
  "double-oval": 6,
  "passing-siding": 2,
  crossover: null,
  "reversing-loop": null,
  "yard-ladder": 1,
};
const BLUEPRINT_HANDED: Readonly<Record<TrackBlueprint, boolean>> = {
  oval: false,
  "double-oval": false,
  "passing-siding": true,
  crossover: true,
  "reversing-loop": true,
  "yard-ladder": true,
};
const NO_SECOND_LINE: TrackBlock = { code: TRACK_REASON.noSecondLine, subjects: [] };
const OUTER_LOOP_WONT_CLOSE: TrackBlock = { code: TRACK_REASON.outerLoopWontClose, subjects: [] };
const OUTER_LOOP_NO_SPACING: TrackBlock = { code: TRACK_REASON.outerLoopNoSpacing, subjects: [] };
const OUTER_LOOP_UNEVEN_SIDE: TrackBlock = { code: TRACK_REASON.outerLoopUnevenSide, subjects: [] };
const OUTER_LOOP_OFF_LATTICE: TrackBlock = {
  code: TRACK_REASON.outerLoopOffLattice,
  subjects: [],
};
export const TRACK_PIECE_GROUP = "track-pieces";
const TRACK_PIECE_GROUP_LABEL = "Track pieces";
const NO_TOOLS: ReadonlyArray<TrackToolView> = [];
const NO_BRUSHES: ReadonlyArray<TrackBrushChoice> = [];

interface DrawingTool {
  readonly system: string;
  readonly tool: string;
  readonly name: string;
  readonly brush: TrackBrushView | null;
}

function brushLabel(brush: TrackBrushView, colors: Pick<ColorTable, "nameOfCode">): string {
  if (brush.variants < 2 || brush.color === null) return brush.name;
  const name = colors.nameOfCode(brush.color);
  return `${brush.name} · ${name === null ? `LDraw colour ${brush.color}` : colorDisplayName(name)}`;
}

function toolLabel(tool: DrawingTool, colors: Pick<ColorTable, "nameOfCode">): string {
  return tool.brush === null ? tool.name : brushLabel(tool.brush, colors);
}

function sharedLeadingWords(titles: ReadonlyArray<string>): ReadonlyArray<string> {
  const split = titles.map((title) => title.split(" "));
  const first = split[0] ?? [];
  let length = 0;
  while (length < first.length && split.every((words) => words[length] === first[length])) {
    length++;
  }
  return first.slice(0, length);
}

function systemTools(systems: ReadonlyArray<TrackSystemView>): ReadonlyArray<DrawingTool> {
  const shared = systems.map(({ straight, curve }) =>
    sharedLeadingWords([straight, curve].flatMap((part) => (part ? [part.piece.title] : []))),
  );
  const common =
    systems.length > 1 ? sharedLeadingWords(shared.map((words) => words.join(" "))) : [];
  return systems.map(({ system, straight }, index) => {
    const words = shared[index] ?? [];
    const own = words.length > common.length ? words.slice(common.length) : words;
    const name = straight.piece.thirdParty?.vendor ?? own.join(" ");
    return { system, tool: system, name, brush: null };
  });
}

function defaultOvals(track: TrackDrawing): ReadonlyArray<GroundRect> {
  return track
    .systems()
    .filter(({ straight }) => !straight.piece.thirdParty)
    .flatMap(({ system }) => {
      const oval = track.blueprint("oval", BLUEPRINT_SIZES.oval ?? 0, 0, system);
      if (oval === null) return [];
      const boxes = oval.pieces.map(({ piece, placement }) => track.pieceBox(piece, placement));
      return [
        {
          minX: Math.min(...boxes.map((box) => box.minX)),
          minZ: Math.min(...boxes.map((box) => box.minZ)),
          maxX: Math.max(...boxes.map((box) => box.maxX)),
          maxZ: Math.max(...boxes.map((box) => box.maxZ)),
        },
      ];
    });
}

function drawingTools(track: TrackDrawing): ReadonlyArray<DrawingTool> {
  const brushes = track.brushes();
  if (brushes.length === 0) return systemTools(track.systems());
  return brushes.flatMap((brush) => {
    const tool = toolKeyOf(brush);
    return brush.system === null || tool === null
      ? []
      : [{ system: brush.system, tool, name: brush.name, brush }];
  });
}

function pieceToolOf(track: TrackDrawing, catalogIndex: number): string | null {
  const brushes = track.brushes();
  if (brushes.length > 0) {
    const holding = brushes.filter((brush) => brush.pieces.includes(catalogIndex));
    return holding.map(toolKeyOf).find((tool) => tool !== null) ?? null;
  }
  const { system } = track.pieceByIndex(catalogIndex).piece;
  return track.systems().some((kit) => kit.system === system) ? system : null;
}
const NOTHING: { readonly kind: "none" } = { kind: "none" };
const SHAPES_AWAITED: { readonly kind: "shapes-awaited" } = { kind: "shapes-awaited" };
const NO_ENDS: ReadonlyArray<number> = [];
const NO_MISMATCHES: ReadonlyArray<RailMismatch> = [];
const CLOSED_JOINS = 2;
const JOINABLE_REACH_LDU = Number.POSITIVE_INFINITY;
const VERDICT_UNKNOWN = 0;
const VERDICT_JOINS = 1;
const VERDICT_REFUSED = 2;
const NO_LAID: ReadonlySet<number> = new Set();
const replacedKindsOfView = new WeakMap<TrackPieceView, ReadonlyArray<PieceCount>>();

export function blueprintShortfallOf(view: TrackPieceView): HeldShortfall | null {
  return view.item.startsWith(TRACK_BLUEPRINT_PREFIX) ? view.shortfall : null;
}

export function replacedKindsOf(view: TrackPieceView): ReadonlyArray<PieceCount> | undefined {
  return replacedKindsOfView.get(view);
}

type HeldSource =
  | { readonly kind: "piece"; readonly catalogIndex: number }
  | {
      readonly kind: "blueprint";
      readonly blueprint: TrackBlueprint;
      readonly system: string;
      readonly size: number;
      readonly hand: number;
    };

type BlueprintSource = Extract<HeldSource, { readonly kind: "blueprint" }>;

function toolOfRow(id: string, source: HeldSource | null): string | null {
  return trackToolSystem(id) ?? (source?.kind === "blueprint" ? source.system : null);
}

interface ShorterCut {
  readonly source: BlueprintSource;
  readonly arrangement: TrackArrangement;
}

interface ShorterCutCache {
  readonly version: number;
  readonly through: number;
  readonly wanted: BlueprintSource;
  readonly cuts: ReadonlyArray<ShorterCut>;
}

interface HeldAim {
  readonly hitX: number;
  readonly hitZ: number;
  readonly latticeX: number;
  readonly latticeZ: number;
}

interface SnapPreference {
  readonly placement: number;
  readonly target: number;
  readonly held: number;
}

interface LayOutcome {
  readonly lastCommit: TrackCommitResult | null;
  readonly lastBlock: TrackBlock | null;
  readonly lastWithheld: JoinWithheld | null;
  readonly lastNoFit: NoFit | null;
  readonly lastFitMiss: ReadonlyArray<Reason>;
  readonly lastUnsupported: TrackUnsupportedView | null;
  readonly lastPiers: number;
  readonly lastOverhangs: number;
  readonly lastLow: TrackLowClearanceView | null;
  readonly lastSmartSkip: SmartSkip | null;
  readonly lastMismatched: ReadonlyArray<RailMismatch>;
}

interface HeldPiece {
  readonly source: HeldSource;
  readonly arrangement: TrackArrangement;
  readonly connector: number;
  readonly prefer: SnapPreference | null;
  readonly heading: number;
  readonly insertEnds: InsertionEnds | null;
  readonly snap: PieceSnap | null;
  readonly blocked: TrackBlock | null;
  readonly aim: HeldAim | null;
  readonly onLaid: boolean;
  readonly sized: boolean;
  readonly wanted: HeldSource | null;
  readonly outerApart?: number | null;
  readonly outerRefusal?: OuterLoopRefusal | null;
}

function spanStuds(arrangement: TrackArrangement): number {
  return Math.round(arrangementSpan(arrangement)?.whole ?? 0);
}

function candidateOn(words: Int32Array, index: number, placement: number, target: number): boolean {
  const at = index * CANDIDATE_WORDS;
  return words[at + CANDIDATE_PLACEMENT] === placement && words[at + CANDIDATE_TARGET] === target;
}

function chosenCandidate(words: Int32Array, count: number, prefer: SnapPreference | null): number {
  if (count === 0) return -1;
  if (!prefer || !candidateOn(words, 0, prefer.placement, prefer.target)) return 0;
  for (let i = 0; i < count; i++) {
    if (
      candidateOn(words, i, prefer.placement, prefer.target) &&
      words[i * CANDIDATE_WORDS + CANDIDATE_HELD] === prefer.held
    ) {
      return i;
    }
  }
  return 0;
}

function normalized(connector: number, count: number): number {
  return ((connector % count) + count) % count;
}

function linesApartStuds({ ends }: TrackArrangement): number {
  const across = ends.map((end) => zeta16ToStuds(end.position).z);
  return Math.round(Math.max(...across) - Math.min(...across));
}

interface ExtentLdu {
  readonly wide: number;
  readonly deep: number;
}

function extentLdu(track: TrackDrawing, { pieces }: TrackArrangement): ExtentLdu {
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const { piece, placement } of pieces) {
    const box = track.pieceBox(piece, placement);
    minX = Math.min(minX, box.minX);
    minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX);
    maxZ = Math.max(maxZ, box.maxZ);
  }
  return { wide: maxX - minX, deep: maxZ - minZ };
}

function extentStuds(track: TrackDrawing, arrangement: TrackArrangement): string {
  const { wide, deep } = extentLdu(track, arrangement);
  return `${Math.round(wide / STUD_LDU)} × ${Math.round(deep / STUD_LDU)}`;
}

function otherBrushText(track: TrackDrawing, { pieces }: TrackArrangement): string | null {
  const active = track.activeBrush;
  const held = pieces.flatMap(({ piece }) => track.brushOf(piece) ?? []);
  const other = held.find((brush) => brush.id !== active?.id);
  if (!other) return null;
  return `${other.name} track, not the ${active?.name ?? "system"} you draw with`;
}

function heldBlueprintLabel(
  track: TrackDrawing,
  { blueprint, size, hand, system }: BlueprintSource,
  arrangement: TrackArrangement,
  outerApart: number | null,
): string {
  const label = BLUEPRINT_LABELS[blueprint];
  switch (blueprint) {
    case "oval":
      if (outerApart === null) {
        return `${label} · ${straightsASide(size)} · ${extentStuds(track, arrangement)} studs`;
      }
      return `Outer ${label.toLowerCase()} · beside the laid loop, ${studsText(
        outerApart * track.straightStudsOf(systemOfTool(system)) * STUD_LDU,
      )} studs out · ${extentStuds(track, arrangement)} studs`;
    case "double-oval": {
      const crossover = track.blueprint("crossover", 0, hand, systemOfTool(system));
      const apart = crossover ? ` · lines ${linesApartStuds(crossover)} studs apart` : "";
      return `${label} · inner ${straightsASide(size)}${apart} · ${extentStuds(track, arrangement)} studs`;
    }
    case "crossover":
      return `${label}, tracks ${linesApartStuds(arrangement)} studs apart · ${spanStuds(arrangement)} studs long · ${extentStuds(track, arrangement)} studs`;
    case "passing-siding":
      return `${label} · ${spanStuds(arrangement)} studs long · ${extentStuds(track, arrangement)} studs`;
    case "reversing-loop":
      return `${label} · ${extentStuds(track, arrangement)} studs`;
    case "yard-ladder":
      return `${label} · ${MIN_LADDER_SIDINGS + size} sidings · ${spanStuds(arrangement)} studs long · ${extentStuds(track, arrangement)} studs`;
    default: {
      const unhandled: never = blueprint;
      throw new Error(`unhandled blueprint ${String(unhandled)}`);
    }
  }
}

function straightsASide(size: number): string {
  if (size === 0) return "a circle, no straights";
  return `${size} ${size === 1 ? "straight" : "straights"} a side`;
}

function undrawableTrack(
  track: TrackDrawing,
  parts: ReadonlyArray<PartAsset>,
): ReadonlyArray<CatalogPartView> {
  const drawable = new Set(track.pieceParts().map((kit) => parts[kit.partIndex]?.id));
  return parts
    .filter((part) => part.role === "track" && !drawable.has(part.id))
    .map((part) => ({ id: part.id.replace("ldraw:", ""), title: part.title }));
}

@injectable()
export class TrackEditSession implements ITrackEditSession {
  private notDrawable: ReadonlyArray<CatalogPartView> = [];
  private tools: ReadonlyArray<TrackToolView> = NO_TOOLS;
  private toolsFor = "";
  private brushes: ReadonlyArray<TrackBrushChoice> = NO_BRUSHES;
  private brushesFor = "";
  private category: string | null = null;
  private held: HeldPiece | null = null;
  private trackPress: { readonly x: number; readonly z: number } | null = null;
  private dragUnshown = false;
  private previewVersion: number | null = null;
  private loopsVersion: number | null = null;
  private previewTables: number | null = null;
  private shownOverhangs = 0;
  private shownSeams = 0;
  private shownRoom: TrackRoom | null = null;
  private trackRoom: TrackRoom | null = null;
  private unlabelledRoom: TrackRoom | null = null;
  private lastCommit: TrackCommitResult | null = null;
  private settlingCommit: { readonly origin: LayOrigin; readonly shown: TrackCommitResult } | null =
    null;
  private lastBlock: TrackBlock | null = null;
  private lastWithheld: JoinWithheld | null = null;
  private lastNoFit: NoFit | null = null;
  private lastFitMiss: ReadonlyArray<Reason> = NO_FIT_MISS;
  private laidPieces: ReadonlySet<number> = NO_LAID;
  private shorterCutCache: ShorterCutCache | null = null;
  private laidVersion = -1;
  private laidVerdicts = new WeakMap<Pose16, boolean>();
  private laidVerdictsBands = -1;
  private lastUnsupported: TrackUnsupportedView | null = null;
  private lastPiers = 0;
  private buildPiers = true;
  private trackPreview: TrackPreviewSupport | null = null;
  private trackBuildPiers = true;
  private trackLastPiers = 0;
  private lastOverhangs = 0;
  private lastMismatched: ReadonlyArray<RailMismatch> = NO_MISMATCHES;
  private layOutcomes = new WeakMap<TrackChange, LayOutcome>();
  private snapTargetsEnd: number | null = null;
  private snapTargets: ReadonlyArray<number> = NO_ENDS;
  private dragEndsFor: DragTargetView | null = null;
  private dragTargets: ReadonlyArray<number> = NO_ENDS;
  private dragMisses: ReadonlyArray<number> = NO_ENDS;
  private joinableShown: number | null = null;
  private joinableEnds: ReadonlyArray<number> = NO_ENDS;
  private candidateWords = new Int32Array(0);
  private readonly heldConnectors = new WeakMap<TrackArrangement, HeldConnectors>();
  private readonly aim: ConnectorAim = {
    xLdu: 0,
    zLdu: 0,
    yPlates: 0,
    heading: 0,
    anchor: 0,
    reachLdu: 0,
    behindLdu: 0,
    risePlates: Number.POSITIVE_INFINITY,
    targetPlacement: NO_TARGET,
    target: NO_TARGET,
    screen: null,
  };
  private readonly heldBodies = new WeakMap<TrackArrangement, HeldBody>();
  private readonly overAim = {
    xSixteenths: 0,
    zSixteenths: 0,
    heightSixteenths: 0,
    heading: 0,
    anchor: 0,
  };
  private readonly bodyWords = new Int32Array(MAX_CANDIDATES * CANDIDATE_WORDS);
  private bodyCount = 0;
  private readonly bodyVerdicts = new Map<number, boolean>();
  private bodiesArrangement: TrackArrangement | null = null;
  private bodiesVersion = -1;
  private bodiesBands = -1;
  private bodiesLayers: LayerTable | null = null;
  private jointUnder = false;
  private joint: SnapJoint | null = null;
  private jointTrack: TrackDrawing | null = null;
  private jointVersion = -1;
  private readonly jointWords = new Int32Array(CANDIDATE_WORDS);
  private verdicts = new Uint8Array(0);
  private verdictsArrangement: TrackArrangement | null = null;
  private verdictsConnector = -1;
  private verdictsVersion = -1;
  private verdictsBands = -1;
  private verdictsLayers: LayerTable | null = null;
  private readonly endMarkers = new TrackEndMarkers();
  private endsShown: Record<"targets" | "misses" | "joinables", ReadonlyArray<number>> | null =
    null;
  private lastEditView: TrackEditView | null = null;
  private lastTrack: TrackView | null = null;
  private trackDrawing: TrackDrawing | null = null;
  private trackVersion = -1;
  private trackCounts: ModelTrackCounts | null = null;
  private trackCrossings: ReadonlyArray<CrossingView> | null = null;
  private trackUnsupportedCount: number | null = null;
  private trackHeld: HeldPiece | null = null;
  private trackCommit: TrackCommitResult | null = null;
  private trackBlock: TrackBlock | null = null;
  private trackWithheld: JoinWithheld | null = null;
  private trackNoFit: NoFit | null = null;
  private trackFitMiss: ReadonlyArray<Reason> = NO_FIT_MISS;
  private trackSmart = false;
  private trackLastUnsupported: TrackUnsupportedView | null = null;
  private trackLastOverhangs = 0;
  private trackMismatched: ReadonlyArray<RailMismatch> = NO_MISMATCHES;
  private trackDrag: TrackDragView | null = null;
  private trackExtend: TrackExtendView | null = null;
  private trackExtendMixed: ReadonlyArray<RailMismatch> = NO_MISMATCHES;
  private trackOverhangs = 0;
  private trackSeams = 0;
  private trackLoops: TrackLoopsView | null = null;
  private trackSolve: TrackSolveStats | null = null;
  private trackPiers = false;
  private trackLowCount: number | null = null;
  private trackLastLow: TrackLowClearanceView | null = null;
  private trackDrawingPlates = 0;
  private trackRampPlates = 0;
  private trackTallest: TallestTrain | null = null;
  private trackSmartSkip: SmartSkip | null = null;
  private lastLow: TrackLowClearanceView | null = null;
  private placingPiers = false;
  private blockedSnap: PieceSnap | null = null;
  private blockedVerdict: TrackBlock | null = null;
  private blockedOuter: OuterLoopRefusal | null = null;
  private blockedBands = -1;
  private blockedLayers: LayerTable | null = null;
  private smartOn: boolean;
  private lastSmartSkip: SmartSkip | null = null;

  constructor(
    @inject(TRACK_WORLD) private readonly trackWorld: ITrackWorld,
    @inject(SCENE_BACKEND)
    private readonly backend: Pick<ISceneBackend, "setGhost" | "placeGhost" | "setTrackEnds">,
    @inject(PLACEABLE_CATALOG)
    private readonly catalog: Pick<IPlaceableCatalog, "parts" | "placeables" | "colors">,
    @inject(WORLD_SESSION) private readonly worldSession: Pick<IWorldSession, "view">,
    @inject(RAIL_YARD) private readonly railYard: Pick<IRailYard, "standingOn">,
    @inject(LAYER_SERVICE) private readonly layers: Pick<ILayerService, "table">,
    @inject(PLAN_SERVICE) private readonly plans: Pick<IPlanService, "tableRegions">,
    @inject(TRACK_BRUSH_STORE) private readonly brushStore: ITrackBrushStore,
    @inject(TABLE_GROUND) private readonly ground: Pick<ITableGround, "holdEmpty">,
    @inject(SMART_TRACK_STORE) private readonly smartStore: ISmartTrackStore,
    @inject(CONNECTOR_SNAP) private readonly connectorSnap: IConnectorSnap,
  ) {
    this.smartOn = smartStore.load();
    this.endMarkers.setLayers(layers.table());
  }

  setSmart(on: boolean): void {
    if (on === this.smartOn) return;
    this.smartOn = on;
    this.clearLayOutcome();
    this.smartStore.save(on);
    this.trackWorld.drawing()?.setSmart(on);
  }

  start(): ReadonlyArray<CatalogItemView> {
    const track = this.trackWorld.drawing();
    if (!track) return [];
    const remembered = this.brushStore.load();
    if (remembered !== null && track.brushes().some((brush) => brush.key === remembered)) {
      track.useBrush(remembered);
      this.category = remembered;
    }
    const parts = this.catalog.parts();
    this.notDrawable = undrawableTrack(track, parts);
    this.ground.holdEmpty(defaultOvals(track));
    const tools = drawingTools(track).map((tool) => this.trackItem(track, tool, parts));
    return [
      ...tools,
      ...this.trackPieceItems(track, parts),
      ...tools.flatMap((tool) => this.blueprintItems(track, tool)),
    ];
  }

  view(): TrackEditView {
    const track = this.trackView();
    const tools = this.toolViews();
    const brushes = this.brushViews();
    const last = this.lastEditView;
    if (
      last &&
      last.track === track &&
      last.trackNotDrawable === this.notDrawable &&
      last.trackTools === tools &&
      last.trackBrushes === brushes &&
      last.trackCategory === this.category
    ) {
      return last;
    }
    const view: TrackEditView = {
      track,
      trackNotDrawable: this.notDrawable,
      trackTools: tools,
      trackBrushes: brushes,
      trackCategory: this.category,
    };
    this.lastEditView = view;
    return view;
  }

  activeTool(): string | null {
    return this.toolViews().find((tool) => tool.active)?.item ?? null;
  }

  private toolViews(): ReadonlyArray<TrackToolView> {
    const track = this.trackWorld.drawing();
    if (!track) return NO_TOOLS;
    if (this.tools !== NO_TOOLS && this.toolsFor === track.activeTool) return this.tools;
    this.toolsFor = track.activeTool;
    const status = new Map(track.systems().map((system) => [system.system, system.status]));
    this.tools = drawingTools(track).map(({ system, tool }) => ({
      item: trackToolId(tool),
      status: status.get(system) ?? "unverified",
      active: tool === track.activeTool,
    }));
    return this.tools;
  }

  private brushViews(): ReadonlyArray<TrackBrushChoice> {
    const track = this.trackWorld.drawing();
    if (!track) return NO_BRUSHES;
    if (this.brushes !== NO_BRUSHES && this.brushesFor === track.activeTool) return this.brushes;
    this.brushesFor = track.activeTool;
    const active = track.activeBrush?.key ?? null;
    const colors = this.catalog.colors();
    this.brushes = track.brushes().map((brush) => {
      const tool = toolKeyOf(brush);
      return {
        brush: brush.key,
        name: brush.name,
        label: brushLabel(brush, colors),
        aliases: brush.aliases,
        color: brush.color === null ? null : colors.bundleColor(brush.color),
        tool: tool === null ? null : trackToolId(tool),
        pieces: brush.pieces.length,
        active: brush.key === active,
        thirdPartyVendor: brush.thirdParty?.vendor ?? null,
      };
    });
    return this.brushes;
  }

  chooseBrush(key: string): boolean {
    const track = this.trackWorld.drawing();
    const brush = track?.brushes().find((candidate) => candidate.key === key);
    if (!track || !brush) return false;
    if (brush.system !== null) track.useBrush(key);
    this.chooseCategory(brush.key);
    return true;
  }

  private chooseCategory(id: string): void {
    this.category = id;
    this.brushStore.save(id);
  }

  pick(id: string): boolean {
    const track = this.trackWorld.drawing();
    if (!track) return false;
    const source = this.sourceOf(track, id);
    const tool = toolOfRow(id, source);
    if (tool === null && source === null) return false;
    if (tool !== null) {
      if (!track.useTool(tool)) return false;
      const brush = track.activeBrush;
      if (brush !== null) this.chooseCategory(brush.key);
    }
    track.setSmart(this.smartOn);
    const arrangement = source === null ? null : this.arrangementOf(track, source);
    if (source !== null && arrangement === null) return false;
    track.cancelDrag();
    if (source !== null) track.extension.drop();
    else track.extension.stopContinuing();
    this.held =
      source === null || arrangement === null
        ? null
        : {
            source,
            arrangement,
            connector: 0,
            prefer: null,
            heading: 0,
            insertEnds: null,
            snap: null,
            blocked: null,
            aim: null,
            onLaid: false,
            sized: false,
            wanted: null,
          };
    this.laidPieces = NO_LAID;
    this.showGhost(null);
    this.trackWorld.requestPieceMeshes();
    this.clearLayOutcome();
    return true;
  }

  drop(): void {
    const track = this.trackWorld.drawing();
    this.held = null;
    this.lastMismatched = NO_MISMATCHES;
    track?.cancelDrag();
    track?.extension.drop();
    this.showGhost(null);
    this.targetTrackEnds(NO_ENDS);
  }

  holding(): boolean {
    return this.held !== null;
  }

  dragging(): boolean {
    return this.trackWorld.drawing()?.isDragging() ?? false;
  }

  showHeld(
    hovering: boolean,
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
  ): TrackEditView | null {
    const track = this.trackWorld.drawing();
    const current = this.held;
    if (!track || !current) return null;
    if (!hovering) {
      this.showGhost(null);
      return null;
    }
    this.aimTables(track);
    const beside = this.besideLaidLoop(track, current, latticeX, latticeZ);
    const held =
      beside.outerApart == null ? this.fittedToLaid(track, beside, latticeX, latticeZ) : beside;
    if (held !== current) this.held = held;
    const snap = this.snapHeld(track, held, latticeX, latticeZ);
    const blocked = this.heldBlock(track, held, snap);
    const prefer =
      held.prefer &&
      snap.end !== null &&
      track.openEndAt(held.prefer.placement, held.prefer.target) === snap.end
        ? held.prefer
        : null;
    if (
      held !== current ||
      snap !== held.snap ||
      blocked !== held.blocked ||
      prefer !== held.prefer
    ) {
      const aim = { hitX, hitZ, latticeX, latticeZ };
      const onLaid =
        blocked?.code === TRACK_REASON.crossesPiece && this.sitsOnLaid(track, held, snap, aim);
      this.held = { ...held, prefer, snap, blocked, onLaid, aim };
    }
    this.showGhost(
      this.held?.onLaid
        ? null
        : track.arrangementGhost(
            held.arrangement,
            snap.placement,
            snap.yPlates,
            blocked !== null,
            snap.replaces,
          ),
    );
    const joinable =
      snap.end !== null && blocked === null
        ? null
        : this.joinableEnd(track, held, latticeX, latticeZ);
    this.targetTrackEnds(this.snapTargetsOf(snap), snap.misses, this.joinablesOf(joinable));
    return this.view();
  }

  private fittedToLaid(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
  ): HeldPiece {
    const wanted = held.wanted ?? held.source;
    if (held.sized || wanted.kind !== "blueprint" || BLUEPRINT_SIZES[wanted.blueprint] === null) {
      return held;
    }
    const asked = wanted === held.source ? held : this.resized(track, held, wanted, wanted);
    if (!asked) return held;
    const snap = this.snapHeld(track, asked, latticeX, latticeZ);
    if (snap.replaces.size > 0 || snap.shortfall?.kind !== "short") return asked;
    const through = track.laidPieceUnder(latticeX, latticeZ);
    if (through === null) return asked;
    const shorter = this.shorterCuts(track, wanted, through);
    if (shorter[0]?.arrangement === held.arrangement) {
      const kept = this.snapHeld(track, held, latticeX, latticeZ);
      if (kept.replaces.size > 0 && this.snapBlock(track, held, kept) === null) return held;
    }
    for (const candidate of shorter) {
      const tried = this.resized(track, held, candidate.source, wanted);
      if (!tried) continue;
      const triedSnap = this.snapHeld(track, tried, latticeX, latticeZ);
      if (triedSnap.replaces.size > 0 && this.snapBlock(track, tried, triedSnap) === null) {
        return tried;
      }
    }
    return asked;
  }

  private shorterCuts(
    track: TrackDrawing,
    wanted: BlueprintSource,
    through: number,
  ): ReadonlyArray<ShorterCut> {
    const known = this.shorterCutCache;
    if (
      known &&
      known.version === track.version &&
      known.through === through &&
      known.wanted.blueprint === wanted.blueprint &&
      known.wanted.system === wanted.system &&
      known.wanted.size === wanted.size &&
      known.wanted.hand === wanted.hand
    ) {
      return known.cuts;
    }
    const shorter: ShorterCut[] = [];
    for (let size = wanted.size - 1; size >= 0; size--) {
      const source = { ...wanted, size };
      const arrangement = this.arrangementOf(track, source);
      if (arrangement) shorter.push({ source, arrangement });
    }
    const cutIns = track.cutInsOnto(
      through,
      shorter.map(({ arrangement }) => arrangement),
    );
    const cuts = shorter.filter((_unused, k) => (cutIns[k]?.length ?? 0) > 0);
    this.shorterCutCache = { version: track.version, through, wanted, cuts };
    return cuts;
  }

  private resized(
    track: TrackDrawing,
    held: HeldPiece,
    source: HeldSource,
    wanted: HeldSource,
  ): HeldPiece | null {
    const arrangement = this.arrangementOf(track, source);
    if (!arrangement) return null;
    if (held.arrangement === arrangement) return held;
    return { ...held, source, arrangement, wanted, snap: null, blocked: null, onLaid: false };
  }

  private sitsOnLaid(track: TrackDrawing, held: HeldPiece, snap: PieceSnap, aim: HeldAim): boolean {
    if (this.laidPieces.size === 0) return false;
    if (track.laidVersion !== this.laidVersion) {
      this.laidPieces = NO_LAID;
      return false;
    }
    const under = track.laidPieceUnder(aim.latticeX, aim.latticeZ);
    if (under !== null && this.laidPieces.has(under)) return true;
    if (snap.replaces.size === 0) {
      return track.clearOfAllBut(held.arrangement, snap.placement, snap.yPlates, this.laidPieces);
    }
    return this.dropClearOfLaid(track, held, snap);
  }

  private dropClearOfLaid(track: TrackDrawing, held: HeldPiece, snap: PieceSnap): boolean {
    if (track.bandsVersion !== this.laidVerdictsBands) {
      this.laidVerdicts = new WeakMap();
      this.laidVerdictsBands = track.bandsVersion;
    }
    const known = this.laidVerdicts.get(snap.placement);
    if (known !== undefined) return known;
    const passable = new Set(this.laidPieces);
    for (const piece of snap.replaces) passable.add(piece);
    const clear =
      track.arrangementBlock(held.arrangement, snap.placement, snap.yPlates, passable) === null;
    this.laidVerdicts.set(snap.placement, clear);
    return clear;
  }

  private joinableEnd(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
  ): number | null {
    const { arrangement } = held;
    const ends = arrangement.ends.length;
    if (ends === 0) return null;
    const connector = normalized(held.connector, ends);
    this.trackWorld.ensureObstacles();
    const layers = this.layers.table();
    if (
      arrangement !== this.verdictsArrangement ||
      connector !== this.verdictsConnector ||
      track.version !== this.verdictsVersion ||
      track.bandsVersion !== this.verdictsBands ||
      layers !== this.verdictsLayers
    ) {
      if (this.verdicts.length < track.endCount) this.verdicts = new Uint8Array(track.endCount);
      this.verdicts.fill(VERDICT_UNKNOWN);
      this.verdictsArrangement = arrangement;
      this.verdictsConnector = connector;
      this.verdictsVersion = track.version;
      this.verdictsBands = track.bandsVersion;
      this.verdictsLayers = layers;
    }
    const count = this.aimAt(
      track,
      held,
      latticeX,
      latticeZ,
      JOINABLE_REACH_LDU,
      JOINABLE_REACH_LDU,
    );
    const words = this.candidateWords;
    for (let i = 0; i < count; i++) {
      const at = i * CANDIDATE_WORDS;
      const end = track.openEndAt(
        words[at + CANDIDATE_PLACEMENT] ?? -1,
        words[at + CANDIDATE_TARGET] ?? -1,
      );
      if (end === null) continue;
      if (this.verdicts[end] === VERDICT_UNKNOWN) {
        const joint = this.jointOf(words, i, end, true);
        this.verdicts[end] = this.jointFits(track, held, joint) ? VERDICT_JOINS : VERDICT_REFUSED;
      }
      if (this.verdicts[end] === VERDICT_JOINS) return end;
    }
    return null;
  }

  private heldConnectorsOf(arrangement: TrackArrangement): HeldConnectors {
    const known = this.heldConnectors.get(arrangement);
    if (known) return known;
    const held = new HeldConnectors(
      "track",
      arrangement.ends.map((pose) => ({ pose, yPlates: 0 })),
    );
    this.heldConnectors.set(arrangement, held);
    return held;
  }

  private aimAt(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
    reachLdu: number,
    behindLdu: number,
    pinned: SnapPreference | null = null,
    risePlates = Number.POSITIVE_INFINITY,
  ): number {
    const ends = held.arrangement.ends.length;
    if (ends === 0) return 0;
    const aim = this.aim;
    aim.risePlates = risePlates;
    aim.targetPlacement = pinned ? pinned.placement : NO_TARGET;
    aim.target = pinned ? pinned.target : NO_TARGET;
    aim.xLdu = latticeX;
    aim.zLdu = latticeZ;
    aim.yPlates = track.drawingPlates;
    aim.heading = held.heading;
    aim.anchor = normalized(held.connector, ends);
    aim.reachLdu = reachLdu;
    aim.behindLdu = behindLdu;
    aim.screen = track.snapScreen;
    const found = this.connectorSnap.aim(track, this.heldConnectorsOf(held.arrangement), aim);
    return this.joinableCandidates(track, found);
  }

  private joinableCandidates(track: TrackDrawing, count: number): number {
    const found = this.connectorSnap.candidates();
    if (this.candidateWords.length < count * CANDIDATE_WORDS) {
      this.candidateWords = new Int32Array(count * CANDIDATE_WORDS);
    }
    const kept = this.candidateWords;
    let joinable = 0;
    for (let i = 0; i < count; i++) {
      const at = i * CANDIDATE_WORDS;
      const end = track.openEndAt(
        found[at + CANDIDATE_PLACEMENT] ?? -1,
        found[at + CANDIDATE_TARGET] ?? -1,
      );
      if (end !== null && !track.endMayJoin(end)) continue;
      const to = joinable * CANDIDATE_WORDS;
      for (let word = 0; word < CANDIDATE_WORDS; word++) kept[to + word] = found[at + word] ?? 0;
      joinable++;
    }
    return joinable;
  }

  private jointOf(
    words: Int32Array,
    index: number,
    end: number,
    atCursor: boolean,
  ): SnapJoint | null {
    const placement = candidatePose16(words, index);
    if (placement === null) return null;
    return {
      end,
      connector: words[index * CANDIDATE_WORDS + CANDIDATE_HELD] ?? 0,
      placement,
      yPlates: candidateYPlates(words, index),
      atCursor,
    };
  }

  private jointNear(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
  ): SnapJoint | null {
    const reach = track.endReachLdu;
    const anchor = normalized(held.connector, held.arrangement.ends.length);
    let count = this.aimAt(track, held, latticeX, latticeZ, reach, END_PICK_FLOOR_LDU, null, 0);
    let words = this.candidateWords;
    if (count === 0) {
      count = this.aimAt(track, held, latticeX, latticeZ, reach, END_PICK_FLOOR_LDU);
      words = this.candidateWords;
      if (count > 0 && words[CANDIDATE_HELD] !== anchor) count = 0;
    }
    const { prefer } = held;
    const turned =
      prefer !== null && count > 0 && candidateOn(words, 0, prefer.placement, prefer.target);
    this.jointUnder = !turned && this.bodyAimedOver(track, held, latticeX, latticeZ, count);
    if (this.jointUnder) {
      count = this.bodyCount;
      words = this.bodyWords;
    }
    const atCursor = !this.jointUnder && count > 0 && words[CANDIDATE_HELD] === anchor;
    if (prefer && count > 0 && candidateOn(words, 0, prefer.placement, prefer.target)) {
      count = this.aimAt(track, held, latticeX, latticeZ, reach, END_PICK_FLOOR_LDU, prefer);
      words = this.candidateWords;
    }
    const chosen = chosenCandidate(words, count, prefer);
    if (chosen < 0) {
      this.joint = null;
      return null;
    }
    if (
      this.joint !== null &&
      this.joint.atCursor === atCursor &&
      this.jointTrack === track &&
      this.jointVersion === track.version &&
      sameCandidate(words, chosen, this.jointWords, 0)
    ) {
      return this.joint;
    }
    const at = chosen * CANDIDATE_WORDS;
    const end = track.openEndAt(
      words[at + CANDIDATE_PLACEMENT] ?? -1,
      words[at + CANDIDATE_TARGET] ?? -1,
    );
    this.joint = end === null ? null : this.jointOf(words, chosen, end, atCursor);
    this.jointTrack = track;
    this.jointVersion = track.version;
    keepCandidate(words, chosen, this.jointWords, 0);
    return this.joint;
  }

  private bodyAimedOver(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
    near: number,
  ): boolean {
    const nearJoins = near === 0 ? 0 : (this.candidateWords[CANDIDATE_JOINS] ?? 0);
    if (nearJoins >= CLOSED_JOINS) return false;
    const count = this.aimBody(track, held, latticeX, latticeZ);
    if (count === 0) return false;
    if (near === 0) return true;
    const level = this.bodyWords[CANDIDATE_HEIGHT] === this.candidateWords[CANDIDATE_HEIGHT];
    return level && (this.bodyWords[CANDIDATE_JOINS] ?? 0) >= CLOSED_JOINS;
  }

  private aimBody(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
  ): number {
    this.bodyCount = 0;
    const { arrangement } = held;
    if (arrangement.ends.length === 0) return 0;
    const connectors = this.heldConnectorsOf(arrangement);
    const kernel = this.connectorSnap.synced(track, connectors);
    if (!kernel) return 0;
    let body = this.heldBodies.get(arrangement);
    if (!body) {
      body = track.bodyOf(arrangement);
      this.heldBodies.set(arrangement, body);
    }
    const aim = this.overAim;
    aim.xSixteenths = latticeX * SIXTEENTHS_PER_LDU;
    aim.zSixteenths = latticeZ * SIXTEENTHS_PER_LDU;
    aim.heightSixteenths = track.drawingPlates * PLATE_SIXTEENTHS;
    aim.heading = held.heading;
    aim.anchor = normalized(held.connector, arrangement.ends.length);
    const found = kernel.trackSnapOver(aim, body);
    const words = this.connectorSnap.candidates();
    for (let w = 0; w < found * CANDIDATE_WORDS; w++) this.bodyWords[w] = words[w] ?? 0;
    this.bodyCount = this.clearBodies(track, held, found);
    return this.bodyCount;
  }

  private clearBodies(track: TrackDrawing, held: HeldPiece, count: number): number {
    const words = this.bodyWords;
    const layers = this.layers.table();
    const { arrangement } = held;
    if (
      arrangement !== this.bodiesArrangement ||
      track.version !== this.bodiesVersion ||
      track.bandsVersion !== this.bodiesBands ||
      layers !== this.bodiesLayers
    ) {
      this.bodyVerdicts.clear();
      this.bodiesArrangement = arrangement;
      this.bodiesVersion = track.version;
      this.bodiesBands = track.bandsVersion;
      this.bodiesLayers = layers;
    }
    let clear = 0;
    for (let i = 0; i < count; i++) {
      const at = i * CANDIDATE_WORDS;
      const end = track.openEndAt(
        words[at + CANDIDATE_PLACEMENT] ?? -1,
        words[at + CANDIDATE_TARGET] ?? -1,
      );
      if (end === null || !track.endMayJoin(end)) continue;
      const key = end * arrangement.ends.length + (words[at + CANDIDATE_HELD] ?? 0);
      let fits = this.bodyVerdicts.get(key);
      if (fits === undefined) {
        fits = this.jointFits(track, held, this.jointOf(words, i, end, false));
        this.bodyVerdicts.set(key, fits);
      }
      if (!fits) continue;
      words.copyWithin(clear * CANDIDATE_WORDS, at, at + CANDIDATE_WORDS);
      clear++;
    }
    return clear;
  }

  private nextPreference(
    track: TrackDrawing,
    held: HeldPiece,
    direction: TurnDirection,
  ): SnapPreference | null {
    const { aim } = held;
    if (!aim) return held.prefer;
    const shownJoint = held.snap?.connector ?? 0;
    const under = this.jointUnder;
    const near = under
      ? this.bodyCount
      : this.aimAt(track, held, aim.latticeX, aim.latticeZ, track.endReachLdu, END_PICK_FLOOR_LDU);
    const nearWords = under ? this.bodyWords : this.candidateWords;
    const shown = chosenCandidate(nearWords, near, held.prefer);
    if (shown < 0) return held.prefer;
    const at = shown * CANDIDATE_WORDS;
    const on: SnapPreference = {
      placement: nearWords[at + CANDIDATE_PLACEMENT] ?? -1,
      target: nearWords[at + CANDIDATE_TARGET] ?? -1,
      held: shownJoint,
    };
    const count = this.aimAt(
      track,
      held,
      aim.latticeX,
      aim.latticeZ,
      track.endReachLdu,
      END_PICK_FLOOR_LDU,
      on,
    );
    const words = this.candidateWords;
    const ownEnds: number[] = [];
    for (let i = 0; i < count; i++) ownEnds.push(words[i * CANDIDATE_WORDS + CANDIDATE_HELD] ?? 0);
    ownEnds.sort((a, b) => a - b);
    const next = ownEnds[normalized(ownEnds.indexOf(shownJoint) + direction, ownEnds.length)];
    return next === undefined ? held.prefer : { ...on, held: next };
  }

  private joinablesOf(end: number | null): ReadonlyArray<number> {
    if (end !== this.joinableShown) {
      this.joinableShown = end;
      this.joinableEnds = end === null ? NO_ENDS : [end];
    }
    return this.joinableEnds;
  }

  refreshPreview(
    trackMode: boolean,
    hovering: boolean,
    hitX: number,
    hitZ: number,
  ): TrackEditView | null {
    const track = this.trackWorld.drawing();
    if (!track || !trackMode || this.held || track.isDragging()) return null;
    const { extension } = track;
    const readOnly = worldReadOnly(this.worldSession.view());
    if (readOnly) extension.drop();
    const hovered = hovering ? track.endNear(hitX, hitZ, null) : null;
    extension.focusOn(readOnly ? null : hovered);
    this.aimTables(track);
    return this.paint(track);
  }

  refreshDragPreview(trackMode: boolean): TrackEditView | null {
    const track = this.trackWorld.drawing();
    if (!track || !trackMode || !track.isDragging()) return null;
    return this.dragShown(track);
  }

  repaint(trackMode: boolean, hovering: boolean, hitX: number, hitZ: number): TrackEditView | null {
    this.previewVersion = null;
    this.loopsVersion = null;
    this.previewTables = null;
    return this.refreshPreview(trackMode, hovering, hitX, hitZ);
  }

  beginDrag(
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
    thirdParty: boolean,
  ): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    if (track.graphSettling) throw LAYOUT_PENDING;
    this.trackWorld.setObstacles();
    track.setSmart(this.smartOn);
    track.beginDrag(hitX, hitZ, latticeX, latticeZ, {
      liftRefusal: (piece) => this.lockedOn(piece) ?? this.trainBlock(piece),
      thirdParty,
    });
    this.trackPress = { x: latticeX, z: latticeZ };
    this.dragUnshown = false;
    this.clearLayOutcome();
    try {
      this.showGhost(null);
      this.showTrackEnds(NO_ENDS, NO_ENDS);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
    }
  }

  moveDrag(hitX: number, hitZ: number): TrackEditView {
    const track = this.trackWorld.drawing();
    if (!track) return this.view();
    track.moveDrag(hitX, hitZ);
    return this.dragShown(track);
  }

  continueClosure(deadlineMs: number): TrackEditView | null {
    const track = this.trackWorld.drawing();
    if (!track?.isDragging()) return null;
    if (!track.continueDragClosure(deadlineMs) && !this.dragUnshown) return null;
    return this.dragShown(track);
  }

  private dragShown(track: TrackDrawing): TrackEditView {
    this.dragUnshown = true;
    this.aimTables(track);
    this.showTrackGhost(track);
    const target = track.dragTarget();
    if (target !== this.dragEndsFor) {
      this.dragEndsFor = target;
      this.dragTargets = target?.joins ? [target.end] : NO_ENDS;
      this.dragMisses = target && !target.joins ? [target.end] : NO_ENDS;
    }
    this.targetTrackEnds(this.dragTargets, this.dragMisses);
    const view = this.view();
    this.dragUnshown = false;
    return view;
  }

  endDrag(
    hit: boolean,
    hitX: number,
    hitZ: number,
    latticeX: number,
    latticeZ: number,
  ): TrackDragEnd {
    const track = this.trackWorld.drawing();
    if (track?.isDragging()) {
      if (hit) track.moveDrag(hitX, hitZ);
      track.settleDragSearch();
    }
    const press = this.trackPress;
    this.trackPress = null;
    if (!track?.isDragging()) return { kind: "idle" };
    const stayed = (track.dragView()?.pieces ?? 0) === 0;
    const unmoved = press !== null && press.x === latticeX && press.z === latticeZ;
    const pulledIn = stayed && track.dragLaidAny();
    const outcome = track.endDrag();
    try {
      this.showGhost(null);
      this.showTrackEnds(NO_ENDS, NO_ENDS);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
    }
    const clicked = unmoved || (outcome.refusal === null && outcome.withheld === null);
    if (hit && stayed && clicked && !pulledIn) return { kind: "click" };
    if (outcome.refusal) {
      this.lastCommit = `refused-${outcome.refusal}`;
    } else if (outcome.change.lay.length > 0) {
      return {
        kind: "lay",
        lay: {
          change: outcome.change,
          sample: { item: trackToolId(track.activeTool), rot: 0, x: latticeX, z: latticeZ },
          origin: {
            kind: "drag",
            mismatched: outcome.mismatched,
            goal: outcome.goal,
            smartSkip: outcome.smartSkip,
            end: outcome.end,
            blocked: outcome.blocked,
            withheld: outcome.withheld,
            noFit: outcome.noFit,
            fitMiss: outcome.fitMiss,
          },
        },
      };
    }
    this.lastBlock = outcome.blocked;
    this.lastWithheld = outcome.withheld;
    this.lastNoFit = outcome.noFit;
    this.lastFitMiss = outcome.fitMiss;
    this.lastSmartSkip = outcome.smartSkip;
    return { kind: "settled" };
  }

  onExtension(hitX: number, hitZ: number): boolean {
    return this.trackWorld.drawing()?.onExtension(hitX, hitZ) ?? false;
  }

  extend(turn: ExtensionTurn | null): ExtensionAttempt {
    const track = this.trackWorld.drawing();
    if (!track) return NOTHING;
    if (turn !== null && !track.extension.choose(turn)) return NOTHING;
    const plan = track.extensionPlan();
    if (!plan) return NOTHING;
    this.clearLayOutcome();
    if (plan.run.choice.blocked !== null) {
      this.lastBlock = plan.run.choice.blocked;
      return { kind: "blocked" };
    }
    return {
      kind: "lay",
      lay: {
        change: plan.change,
        sample: null,
        origin: {
          kind: "extension",
          mismatched: plan.mismatched,
          goal: plan.goal,
          run: plan.run,
          end: plan.end,
        },
      },
    };
  }

  appendPiece(id: string): ExtensionAttempt {
    const track = this.trackWorld.drawing();
    if (!track || this.held || this.placingPiers || track.isDragging()) return NOTHING;
    if (worldReadOnly(this.worldSession.view())) return NOTHING;
    const pieceIndex = this.trackPieceIndex(track, id);
    if (pieceIndex === null) return NOTHING;
    if (!track.extension.append(track.pieceByIndex(pieceIndex).def)) return NOTHING;
    const attempt = this.extend(null);
    if (attempt.kind === "blocked") this.paint(track);
    return attempt;
  }

  nextPreviewEnd(): boolean {
    const track = this.trackWorld.drawing();
    if (!track || this.held || track.isDragging()) return false;
    const { extension } = track;
    if (!extension.nextEntry() && !extension.nextEnd()) return false;
    this.clearLayOutcome();
    return true;
  }

  armNear(xLdu: number, zLdu: number): boolean {
    const track = this.trackWorld.drawing();
    if (!track || this.held || track.isDragging() || worldReadOnly(this.worldSession.view())) {
      return false;
    }
    return track.extension.armNear(xLdu, zLdu);
  }

  cycleChoice(step: 1 | -1): boolean {
    const track = this.trackWorld.drawing();
    if (!track || this.held || track.isDragging() || !track.extension.cycle(step)) return false;
    this.clearLayOutcome();
    return true;
  }

  selectChoice(index: number): boolean {
    const track = this.trackWorld.drawing();
    if (!track || this.held || track.isDragging() || !track.extension.select(index)) return false;
    this.clearLayOutcome();
    return true;
  }

  paintPreview(): TrackEditView | null {
    const track = this.trackWorld.drawing();
    return track ? (this.paint(track) ?? this.view()) : null;
  }

  selectDescent(): boolean {
    const track = this.trackWorld.drawing();
    if (!track || this.held || track.isDragging()) return false;
    return track.extension.chooseDescent();
  }

  dropExtension(): boolean {
    this.lastMismatched = NO_MISMATCHES;
    return this.trackWorld.drawing()?.extension.drop() ?? false;
  }

  edited({ step, track, kind }: Pick<AppliedEdit, "step" | "track" | "kind">): void {
    if (step === "do") {
      this.lastMismatched = NO_MISMATCHES;
      return;
    }
    if (kind === "replace") return;
    this.clearLayOutcome();
    const redone = step === "redo" ? this.layOutcomes.get(track) : undefined;
    if (redone) Object.assign(this, redone);
  }

  private loopScanUnpublished = false;

  advanceLoops(deadlineMs: number): void {
    const track = this.trackWorld.drawing();
    if (
      track?.closer.scanning &&
      !track.graphSettling &&
      !track.isDragging() &&
      !worldReadOnly(this.worldSession.view())
    ) {
      this.trackWorld.ensureObstacles();
      if (track.closer.advance(deadlineMs)) this.loopScanUnpublished = true;
    }
  }

  scanLoops(deadlineMs: number): TrackEditView | null {
    const track = this.trackWorld.drawing();
    if (!track) return null;
    this.advanceLoops(deadlineMs);
    if (!this.loopScanUnpublished) return null;
    const view = this.paint(track) ?? this.view();
    this.loopScanUnpublished = false;
    return view;
  }

  previewLoop(key: string | null): boolean {
    const track = this.trackWorld.drawing();
    if (!track || (key !== null && (this.held || track.isDragging()))) return false;
    track.closer.preview(key);
    return true;
  }

  closeLoop(key: string | null): TrackLayRequest | null {
    const track = this.trackWorld.drawing();
    if (!track || this.held || worldReadOnly(this.worldSession.view())) return null;
    const plan = track.loopPlan(key);
    if (!plan) return null;
    track.closer.preview(null);
    this.clearLayOutcome();
    return {
      change: plan.change,
      sample: null,
      origin: { kind: "loop", goal: plan.closure.goal, mismatched: plan.mismatched },
    };
  }

  placeHeld(latticeX: number, latticeZ: number): HeldPlacement {
    const track = this.trackWorld.drawing();
    const held = this.held;
    const snap = held?.snap;
    if (!track || !held || !snap || this.placingPiers) return NOTHING;
    this.trackWorld.setObstacles();
    const block = this.snapBlock(track, held, snap);
    this.clearLayOutcome();
    if (block) {
      const subject = this.heldLabel(track, held);
      this.lastBlock = block;
      return {
        kind: "refused",
        refusal: {
          item: trackToolId(track.activeTool),
          x: latticeX,
          z: latticeZ,
          cause: block,
          subject,
        },
      };
    }
    if (track.graphSettling) throw LAYOUT_PENDING;
    const joinsBefore = track.joinedPairs();

    const change = track.arrangementChange(
      held.arrangement,
      snap.placement,
      snap.yPlates,
      snap.replaces,
    );
    return {
      kind: "lay",
      lay: {
        change,
        sample: null,
        origin: {
          kind: "held",
          joinsBefore,
          mismatched: track.heldMixedRails(held.arrangement, snap),
        },
      },
    };
  }

  throwSwitchAt(hitX: number, hitZ: number): SwitchAttempt {
    const placement = this.trackWorld.drawing()?.switchAt(hitX, hitZ, this.layers.table()) ?? null;
    return placement === null ? NOTHING : this.throwSwitch(placement, hitX, hitZ);
  }

  private throwSwitch(piece: number, hitX: number, hitZ: number): SwitchAttempt {
    const track = this.trackWorld.drawing();
    if (!track || worldReadOnly(this.worldSession.view())) return NOTHING;
    const refusal = this.switchRefusal(piece, hitX, hitZ);
    if (refusal) return { kind: "refused", refusal };
    const thrown = track.switchThrow(piece);
    if (!thrown) return NOTHING;
    return {
      kind: "throw",
      thrown: {
        change: thrown.change,
        sample: { item: `switch #${piece + 1}`, rot: 0, x: Math.round(hitX), z: Math.round(hitZ) },
        lever: thrown.lever,
      },
    };
  }

  throwSwitches(pieces: ReadonlyArray<number>): SwitchAttempt {
    const track = this.trackWorld.drawing();
    if (!track) return NOTHING;
    const levers = track.switchLevers();
    const attempts: SwitchThrowRequest[] = [];
    for (const lever of levers) {
      if (!pieces.includes(lever.placement)) continue;
      const attempt = this.throwSwitch(lever.placement, lever.xLdu, lever.zLdu);
      if (attempt.kind === "refused") return attempt;
      if (attempt.kind === "throw") attempts.push(attempt.thrown);
    }
    const [first] = attempts;
    if (first === undefined) return NOTHING;
    return {
      kind: "throw",
      thrown: {
        change: {
          lift: attempts.flatMap((thrown) => thrown.change.lift),
          lay: attempts.flatMap((thrown) => thrown.change.lay),
        },
        sample: first.sample,
        lever: first.lever,
      },
    };
  }

  swapSwitchHand(pieces: ReadonlyArray<number>): HandSwapAttempt {
    const track = this.trackWorld.drawing();
    if (!track || worldReadOnly(this.worldSession.view())) return NOTHING;
    this.trackWorld.setObstacles();
    const swaps = pieces.flatMap((piece) => {
      const swap = track.switchSwap(piece);
      return swap ? [{ piece, swap }] : [];
    });
    const [only] = swaps;
    if (!only || swaps.length > 1) return NOTHING;
    const { xLdu, zLdu } = track.laidPieceView(only.piece);
    const refusal = this.switchRefusal(only.piece, xLdu, zLdu);
    if (refusal) return { kind: "refused", refusal };
    const { change, label, block } = only.swap;
    if (block === null) return { kind: "swap", change };
    if (block.code === TRACK_REASON.runsInto && this.trackWorld.solidsAwaited()) {
      return SHAPES_AWAITED;
    }
    return {
      kind: "refused",
      refusal: {
        item: trackToolId(track.activeTool),
        x: Math.round(xLdu),
        z: Math.round(zLdu),
        cause: block,
        subject: label,
      },
    };
  }

  replacePieces(from: string, to: string): TrackReplacement | null {
    const track = this.trackWorld.drawing();
    if (!track || worldReadOnly(this.worldSession.view())) return null;
    const laid = this.trackPieceIndex(track, from);
    const fresh = this.trackPieceIndex(track, to);
    if (laid === null || fresh === null || laid === fresh) return null;
    this.trackWorld.ensureObstacles();
    const label = track.pieceSet.label(fresh);
    const lift: TrackPieceAt[] = [];
    const lay: TrackPieceAt[] = [];
    const kept: KeptTrackPiece[] = [];
    for (const swap of track.swaps(laid, fresh, (p) => this.lockedOn(p) ?? this.trainBlock(p))) {
      if (swap.kind === "swap") {
        lift.push(swap.before);
        lay.push(swap.after);
        continue;
      }
      const { label: was, xLdu, zLdu } = track.laidPieceView(swap.before.index);
      const reason =
        swap.kind === "unmatched"
          ? `${label} has no pose whose ends land exactly on this piece's ends`
          : reasonText(swap.block);
      kept.push({ label: was, x: xLdu, z: zLdu, reason });
    }
    return { change: { lift, lay }, kept };
  }

  switchRefusal(piece: number, x: number, z: number): TrackClickRefusal | null {
    const track = this.trackWorld.drawing();
    if (!track) return null;
    const item = trackToolId(track.activeTool);
    const cause = this.lockedOn(piece) ?? this.trainBlock(piece);
    if (cause === null) return null;
    return { item, x: Math.round(x), z: Math.round(z), cause, subject: null };
  }

  private trainOn(piece: number): string | null {
    const standing = this.railYard.standingOn(piece);
    if (!standing) return null;
    return trainLabel(standing.pose, (refId) => {
      const vehicle = this.catalog.placeables()[refId];
      if (!vehicle) throw new Error(`no catalog item has ref id ${refId}`);
      return vehicle.label;
    });
  }

  private lockedOn(piece: number): TrackBlock | null {
    const track = this.trackWorld.drawing();
    if (!track) return null;
    const id = track.pieceLayer(piece);
    const layer = this.layers.table().layer(id);
    if (!layer?.locked) return null;
    return {
      code: REASON.trackLocked,
      subjects: [layerSubject(id, layer.name)],
      remedies: [{ code: REMEDY.unlockLayer, subjects: [] }],
    };
  }

  private trainBlock(piece: number): TrackBlock | null {
    const train = this.trainOn(piece);
    if (train === null) return null;
    return {
      code: TRACK_REASON.trainOnPiece,
      subjects: [trainSubject(train)],
      remedies: [{ code: TRACK_REMEDY.moveTrainOff, subjects: [] }],
    };
  }

  finishLay(lay: TrackLayRequest, change: TrackChange): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    const { origin } = lay;
    this.aimTables(track);
    const overhangs = track.overhangingLaid(lay.change);
    const commit = commitOf(track, origin);
    this.lastMismatched = origin.mismatched;
    this.lastOverhangs = overhangs;
    const laid = new Set(lay.change.lay.map((at) => at.index));
    this.outcomePieces = laid;
    this.lastCommit = commit;
    this.settlingCommit = track.graphSettling ? { origin, shown: this.lastCommit } : null;
    switch (origin.kind) {
      case "drag":
        track.extension.continueFrom(origin.end);
        this.lastUnsupported = this.trackWorld.unsupportedAmong(laid);
        this.lastLow = this.trackWorld.lowClearanceAmong(laid);
        break;
      case "extension":
        this.lastUnsupported = this.trackWorld.unsupportedAmong(laid);
        this.lastLow = this.trackWorld.lowClearanceAmong(laid);
        track.extension.laid(origin.run, origin.end);
        if (origin.run.choice.kind === "descent") track.setDrawingPlates(0);
        break;
      case "loop":
        this.lastUnsupported = this.trackWorld.unsupportedAmong(laid);
        this.lastLow = this.trackWorld.lowClearanceAmong(laid);
        break;
      case "held":
        this.lastUnsupported = this.trackWorld.unsupportedAmong(laid);
        this.lastLow = this.trackWorld.lowClearanceAmong(laid);
        this.laidPieces = laid;
        this.laidVersion = track.laidVersion;
        this.laidVerdicts = new WeakMap();
        break;
      default: {
        const unhandled: never = origin;
        throw new Error(`unhandled lay origin ${String(unhandled)}`);
      }
    }
    const drag = origin.kind === "drag" ? origin : null;
    this.layOutcomes.set(change, {
      lastCommit: this.lastCommit,
      lastBlock: drag ? drag.blocked : this.lastBlock,
      lastWithheld: drag ? drag.withheld : this.lastWithheld,
      lastNoFit: drag ? drag.noFit : this.lastNoFit,
      lastFitMiss: drag ? drag.fitMiss : this.lastFitMiss,
      lastUnsupported: this.lastUnsupported,
      lastPiers: this.lastPiers,
      lastOverhangs: this.lastOverhangs,
      lastLow: this.lastLow,
      lastSmartSkip: drag ? drag.smartSkip : this.lastSmartSkip,
      lastMismatched: this.lastMismatched,
    });
  }

  graphSettled(): void {
    const settling = this.settlingCommit;
    const track = this.trackWorld.drawing();
    if (track && !track.graphSettling) {
      const shown = this.endsShown;
      if (shown) this.showTrackEnds(shown.targets, shown.misses, shown.joinables);
      else this.showTrackEnds(NO_ENDS, NO_ENDS);
    }
    if (!settling || !track || track.graphSettling) return;
    this.settlingCommit = null;
    if (this.lastCommit === settling.shown) this.lastCommit = commitOf(track, settling.origin);
  }

  settleLay(lay: TrackLayRequest): void {
    const { origin } = lay;
    switch (origin.kind) {
      case "drag":
        this.lastBlock = origin.blocked;
        this.lastWithheld = origin.withheld;
        this.lastNoFit = origin.noFit;
        this.lastFitMiss = origin.fitMiss;
        this.lastSmartSkip = origin.smartSkip;
        return;
      case "extension":
      case "loop":
        return;
      case "held": {
        const held = this.held;
        if (held) this.held = { ...held, snap: null, onLaid: false };
        return;
      }
      default: {
        const unhandled: never = origin;
        throw new Error(`unhandled lay origin ${String(unhandled)}`);
      }
    }
  }

  piering(): boolean {
    return this.placingPiers;
  }

  setPiering(on: boolean): void {
    this.placingPiers = on;
  }

  notePiers(count: number): void {
    this.lastPiers = count;
  }

  buildsPiers(): boolean {
    return this.buildPiers;
  }

  setBuildPiers(on: boolean): void {
    this.buildPiers = on;
  }

  abandonLay(): void {
    this.lastCommit = "refused-changed";
  }

  refuseOnLayer(reason: LayerReason): void {
    this.lastCommit = "refused-layer";
    this.lastBlock = reason;
  }

  refuseWithoutPiers(): void {
    this.lastCommit = "refused-piers";
  }

  raise(plates: number, target?: number): number | null {
    const track = this.trackWorld.drawing();
    if (!track || worldReadOnly(this.worldSession.view())) return null;
    const height = target ?? Math.max(0, track.drawingPlates + plates);
    if (target === undefined && height === track.drawingPlates) return null;
    track.setDrawingPlates(height);
    return height;
  }

  drawingPlates(): number {
    return this.trackWorld.drawing()?.drawingPlates ?? 0;
  }

  setRampPlates(plates: number): boolean {
    const track = this.trackWorld.drawing();
    if (!track || worldReadOnly(this.worldSession.view())) return false;
    track.setRampPlates(plates);
    return true;
  }

  finishThrow(thrown: SwitchThrowRequest): void {
    this.lastCommit = thrown.lever === "straight" ? "switch-straight" : "switch-branching";
  }

  interruptDrag(): void {
    const track = this.trackWorld.drawing();
    if (!track?.isDragging()) return;
    track.cancelDrag();
    this.showGhost(null);
  }

  clearEnds(): void {
    this.showTrackEnds(NO_ENDS, NO_ENDS);
  }

  layersChanged(): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    const shown = this.endsShown;
    this.endMarkers.layersChanged(track, this.layers.table());
    if (shown) this.showTrackEnds(shown.targets, shown.misses, shown.joinables);
    else this.showTrackEnds(NO_ENDS, NO_ENDS);
  }

  resetWorld(): void {
    this.clearLayOutcome();
    this.layOutcomes = new WeakMap();
    this.clearEnds();
  }

  layOutcome(): number {
    return this.outcomeGeneration;
  }

  private outcomeGeneration = 0;
  private outcomePieces: ReadonlySet<number> | null = null;

  refreshLaySupport(): void {
    const laid = this.outcomePieces;
    if (laid === null) return;
    const unsupported = this.trackWorld.unsupportedAmong(laid);
    const low = this.trackWorld.lowClearanceAmong(laid);
    const previous = this.lastUnsupported;
    if (
      unsupported === null || previous === null
        ? unsupported !== previous
        : unsupported.pieces !== previous.pieces ||
          unsupported.block !== previous.block ||
          unsupported.tilted !== previous.tilted
    )
      this.lastUnsupported = unsupported;
    const previousLow = this.lastLow;
    if (
      low === null || previousLow === null
        ? low !== previousLow
        : low.pieces !== previousLow.pieces ||
          low.needPlates !== previousLow.needPlates ||
          low.hasPlates !== previousLow.hasPlates ||
          low.train !== previousLow.train
    )
      this.lastLow = low;
  }

  private clearLayOutcome(): void {
    this.outcomeGeneration++;
    this.outcomePieces = null;
    this.lastCommit = null;
    this.lastBlock = null;
    this.lastWithheld = null;
    this.lastNoFit = null;
    this.lastFitMiss = NO_FIT_MISS;
    this.lastUnsupported = null;
    this.lastPiers = 0;
    this.lastOverhangs = 0;
    this.lastLow = null;
    this.lastSmartSkip = null;
    this.lastMismatched = NO_MISMATCHES;
  }

  targetEnds(targets: ReadonlyArray<number>): void {
    this.showTrackEnds(targets, NO_ENDS);
  }

  turnHeld(direction: TurnDirection): void {
    const held = this.held;
    if (!held) return;
    const inserted = held.snap?.ends;
    if (inserted) {
      this.reaim({ ...held, insertEnds: [inserted[1], inserted[0]], connector: 0 });
      return;
    }
    const track = this.trackWorld.drawing();
    if (track && held.snap && held.snap.end !== null) {
      this.reaim({ ...held, prefer: this.nextPreference(track, held, direction) });
      return;
    }
    const free = !held.snap || held.snap.replaces.size === 0;
    this.reaim(
      free
        ? {
            ...held,
            heading: (held.heading + direction * QUARTER_TURN_16 + ZETA16_ORDER) % ZETA16_ORDER,
          }
        : { ...held, connector: held.connector + direction },
    );
  }

  nextConnector(): void {
    const held = this.held;
    if (!held) return;
    this.reaim({ ...held, connector: held.connector + 1 });
  }

  private reaim(current: HeldPiece): void {
    const track = this.trackWorld.drawing();
    const { aim } = current;
    if (!track || !aim || !current.snap) {
      this.held = current;
      return;
    }
    const held = this.besideLaidLoop(track, current, aim.latticeX, aim.latticeZ);
    const snap = this.snapHeld(track, held, aim.latticeX, aim.latticeZ);
    const blocked = this.heldBlock(track, held, snap);
    const onLaid =
      blocked?.code === TRACK_REASON.crossesPiece && this.sitsOnLaid(track, held, snap, aim);
    this.held = { ...held, snap, blocked, onLaid };
  }

  private besideLaidLoop(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
  ): HeldPiece {
    const { source } = held;
    if (source.kind !== "blueprint" || source.blueprint !== "oval") return held;
    if (this.outerSource !== source) {
      this.outerSource = source;
      this.outerSystem = systemOfTool(source.system);
    }
    const outer = track.outerLoop(this.outerSystem, source.hand, latticeX, latticeZ);
    if (outer !== null && outer.arrangement !== null) {
      if (held.arrangement === outer.arrangement && held.outerApart === outer.apart) return held;
      return {
        ...held,
        arrangement: outer.arrangement,
        outerApart: outer.apart,
        outerRefusal: null,
      };
    }
    const arrangement = this.arrangementOf(track, source);
    if (!arrangement) return held;
    const outerRefusal = outer === null ? null : outer.refusal;
    if (
      arrangement === held.arrangement &&
      (held.outerApart ?? null) === null &&
      outerRefusal === (held.outerRefusal ?? null)
    )
      return held;
    return { ...held, arrangement, outerApart: null, outerRefusal };
  }

  private outerSource: HeldSource | null = null;
  private outerSystem = "";

  private snapHeld(
    track: TrackDrawing,
    held: HeldPiece,
    latticeX: number,
    latticeZ: number,
  ): PieceSnap {
    this.trackWorld.ensureObstacles();
    if (held.outerApart != null) {
      return track.outerLoopSnap(held.arrangement, held.connector);
    }
    return track.snapArrangement(
      held.arrangement,
      held.connector,
      this.jointNear(track, held, latticeX, latticeZ),
      latticeX,
      latticeZ,
      held.heading,
      held.insertEnds,
    );
  }

  mirror(): string | null {
    const track = this.trackWorld.drawing();
    const held = this.held;
    if (!track || !held) return null;
    const source = this.mirroredSource(track, held.source);
    const arrangement = source && this.arrangementOf(track, source);
    if (!source || !arrangement) return null;
    this.laidPieces = NO_LAID;
    const wanted =
      held.wanted === null ? null : (this.mirroredSource(track, held.wanted) ?? held.wanted);
    const inserted = held.snap?.ends;
    this.reaim(
      inserted
        ? { ...held, source, arrangement, wanted, insertEnds: inserted, connector: 0 }
        : { ...held, source, arrangement, wanted },
    );
    return this.heldItem(track, source);
  }

  resizeHeld(step: 1 | -1): boolean {
    const track = this.trackWorld.drawing();
    const held = this.held;
    if (!track || held?.source.kind !== "blueprint") return false;
    if (BLUEPRINT_SIZES[held.source.blueprint] === null) return false;
    const source = { ...held.source, size: held.source.size + step };
    const arrangement = source.size < 0 ? null : this.arrangementOf(track, source);
    if (!arrangement) return false;
    this.laidPieces = NO_LAID;
    this.held = {
      ...held,
      source,
      arrangement,
      snap: null,
      blocked: null,
      onLaid: false,
      sized: true,
      wanted: null,
    };
    return true;
  }

  itemLaidInstances(id: string): ChunkInstances | null {
    const track = this.trackWorld.drawing();
    if (!track) return null;
    const source = this.sourceOf(track, id);
    const pieces = (source && this.arrangementOf(track, source)?.pieces) ?? [];
    return pieces.length === 0 ? null : track.pricedLaidInstances(pieces, toolOfRow(id, source));
  }

  itemInstances(id: string): ChunkInstances | null {
    const track = this.trackWorld.drawing();
    if (!track) return null;
    const tool = trackToolSystem(id);
    const source = this.sourceOf(track, id);
    const pieces =
      tool === null
        ? ((source && this.arrangementOf(track, source)?.pieces) ?? [])
        : track.toolPieces(tool);
    if (pieces.length === 0) return null;
    return track.arrangedInstances(pieces, toolOfRow(id, source));
  }

  private sourceOf(track: TrackDrawing, id: string): HeldSource | null {
    const blueprint = blueprintOf(track, id);
    if (blueprint) {
      return {
        kind: "blueprint",
        ...blueprint,
        size: BLUEPRINT_SIZES[blueprint.blueprint] ?? 0,
        hand: 0,
      };
    }
    const pieceIndex = this.trackPieceIndex(track, id);
    return pieceIndex === null ? null : { kind: "piece", catalogIndex: pieceIndex };
  }

  private arrangementOf(track: TrackDrawing, source: HeldSource): TrackArrangement | null {
    switch (source.kind) {
      case "piece":
        return track.arrangementOfPiece(source.catalogIndex);
      case "blueprint":
        return track.blueprint(
          source.blueprint,
          source.size,
          source.hand,
          systemOfTool(source.system),
        );
      default: {
        const unhandled: never = source;
        throw new Error(`unhandled held source ${String(unhandled)}`);
      }
    }
  }

  private mirroredSource(track: TrackDrawing, source: HeldSource): HeldSource | null {
    switch (source.kind) {
      case "piece": {
        const mirror = track.pieceSet.mirrored(source.catalogIndex);
        return mirror === null ? null : { kind: "piece", catalogIndex: mirror };
      }
      case "blueprint":
        return BLUEPRINT_HANDED[source.blueprint] ? { ...source, hand: source.hand + 1 } : null;
      default: {
        const unhandled: never = source;
        throw new Error(`unhandled held source ${String(unhandled)}`);
      }
    }
  }

  private heldItem(track: TrackDrawing, source: HeldSource): string {
    return source.kind === "piece"
      ? `${TRACK_PIECE_PREFIX}${track.pieceByIndex(source.catalogIndex).piece.id}`
      : blueprintId(source.blueprint, source.system);
  }

  private heldLabel(track: TrackDrawing, { source, arrangement, outerApart }: HeldPiece): string {
    if (source.kind !== "piece") {
      return heldBlueprintLabel(track, source, arrangement, outerApart ?? null);
    }
    const { piece } = track.pieceByIndex(source.catalogIndex);
    return partDisplayTitle(piece.part, piece.title);
  }

  private paint(track: TrackDrawing): TrackEditView | null {
    const { extension, closer } = track;
    if (
      extension.version === this.previewVersion &&
      closer.version === this.loopsVersion &&
      track.tablesVersion === this.previewTables
    ) {
      return null;
    }
    const previewVersion = extension.version;
    const loopsVersion = closer.version;
    const previewTables = track.tablesVersion;
    const loop = closer.previewed();
    this.showGhost(track.ghost(), loop === null);
    this.targetTrackEnds(loop ? [loop.from, loop.to] : extension.highlighted());
    const view = this.view();
    this.previewVersion = previewVersion;
    this.loopsVersion = loopsVersion;
    this.previewTables = previewTables;
    return view;
  }

  private aimTables(track: TrackDrawing): void {
    track.aimTables(this.plans.tableRegions());
  }

  private showTrackGhost(track: TrackDrawing): void {
    this.showGhost(track.ghost());
  }

  private showGhost(ghost: PreviewGhost | null, hinted = true): void {
    this.shownOverhangs = hinted ? (ghost?.overhangs ?? 0) : 0;
    this.shownSeams = hinted ? (ghost?.seams ?? 0) : 0;
    const room = hinted && ghost && ghost.room.pieces > 0 ? ghost.room : null;
    const labelled = this.held?.source.kind === "blueprint";
    if (room === null || !labelled) this.shownRoom = room;
    else if (this.shownRoom?.labelled !== true || this.unlabelledRoom !== room) {
      this.shownRoom = { ...room, labelled: true };
    }
    this.unlabelledRoom = room;
    this.backend.setGhost(ghost ? ghost.instances : null, null, ghost ? ghost.glyphs : null);
    if (ghost) this.backend.placeGhost(ghost.x, 0, ghost.z, 0);
  }

  private snapTargetsOf(snap: PieceSnap): ReadonlyArray<number> {
    if (snap.end !== this.snapTargetsEnd) {
      this.snapTargetsEnd = snap.end;
      this.snapTargets = snap.end === null ? NO_ENDS : [snap.end];
    }
    return this.snapTargets;
  }

  private showTrackEnds(
    targets: ReadonlyArray<number>,
    misses: ReadonlyArray<number>,
    joinables: ReadonlyArray<number> = NO_ENDS,
  ): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    const shown = this.endsShown ?? { targets, misses, joinables };
    shown.targets = targets;
    shown.misses = misses;
    shown.joinables = joinables;
    this.endsShown = shown;
    this.endMarkers.setLayers(this.layers.table());
    this.backend.setTrackEnds(
      this.endMarkers.show(track, targets, misses, joinables, this.layers.table()),
      this.endMarkers.shownJoins(),
    );
  }

  private targetTrackEnds(
    targets: ReadonlyArray<number>,
    misses: ReadonlyArray<number> = NO_ENDS,
    joinables: ReadonlyArray<number> = NO_ENDS,
  ): void {
    this.showTrackEnds(targets, misses, joinables);
  }

  private trackPieceIndex(track: TrackDrawing, id: string): number | null {
    if (!id.startsWith(TRACK_PIECE_PREFIX)) return null;
    const pieceId = id.slice(TRACK_PIECE_PREFIX.length);
    const kit = track.pieceParts().find((part) => part.piece.id === pieceId);
    return kit ? kit.catalogIndex : null;
  }

  private trackItem(
    track: TrackDrawing,
    drawing: DrawingTool,
    parts: ReadonlyArray<PartShapeAsset>,
  ): CatalogItemView {
    const { system, tool } = drawing;
    const name = toolLabel(drawing, this.catalog.colors());
    const kit = track.systems().find((candidate) => candidate.system === system);
    if (!kit) throw new Error(`track tool ${name} draws with ${system}, which has no drawing kit`);
    const { straight, curve } = kit;
    const part = parts[straight.partIndex];
    const radius = curveRadiusStuds(curve);
    const label = `Track: ${name} straights${radius === null ? "" : ` and R${radius} curves`}`;
    const id = trackToolId(tool);
    return {
      id,
      label,
      shortLabel: `${name} track`,
      group: id,
      groupLabel: label,
      color: null,
      kind: "track",
      parts: curve ? 2 : 1,
      studsWide: part ? Math.round((part.boundsMax[0] - part.boundsMin[0]) / STUD_LDU) : 0,
      studsDeep: part ? Math.round((part.boundsMax[2] - part.boundsMin[2]) / STUD_LDU) : 0,
      size: NO_SIZE,
      thumbnail: null,
      aliases: [],
      elements: [],
      displayColor: false,
      draggable: false,
      toggleable: true,
      listedUnder: null,
      customParts: 0,
      shelf: null,
      ...(drawing.brush === null ? {} : { trackBrushes: [drawing.brush.key] }),
    };
  }

  private trackPieceItems(
    track: TrackDrawing,
    parts: ReadonlyArray<PartShapeAsset>,
  ): ReadonlyArray<CatalogItemView> {
    return track.pieceSet.palette().map((catalogIndex) => {
      const kit = track.pieceByIndex(catalogIndex);
      const part = parts[kit.partIndex];
      const brushes = track.brushes().filter((brush) => brush.pieces.includes(catalogIndex));
      const drawsWith = pieceToolOf(track, catalogIndex);
      const thrown = track.pieceSet.thrown(catalogIndex);
      const forms = thrown === null ? [kit] : [kit, track.pieceByIndex(thrown)];
      return {
        id: `${TRACK_PIECE_PREFIX}${kit.piece.id}`,
        label: track.pieceSet.label(catalogIndex),
        shortLabel: track.pieceSet.element(catalogIndex).title,
        group: TRACK_PIECE_GROUP,
        groupLabel: TRACK_PIECE_GROUP_LABEL,
        color: null,
        kind: "track",
        parts: 1,
        studsWide: part ? Math.round((part.boundsMax[0] - part.boundsMin[0]) / STUD_LDU) : 0,
        studsDeep: part ? Math.round((part.boundsMax[2] - part.boundsMin[2]) / STUD_LDU) : 0,
        size: trackPieceSize(kit),
        thumbnail: null,
        aliases: PIECE_ALIASES[kit.piece.kind] ?? [],
        elements: [],
        displayColor: false,
        draggable: false,
        toggleable: true,
        listedUnder: drawsWith === null ? null : trackToolId(drawsWith),
        customParts: 0,
        shelf: null,
        ...(kit.piece.thirdParty ? { thirdPartyVendor: kit.piece.thirdParty.vendor } : {}),
        ...(kit.piece.status === "unverified" ? { unverified: true as const } : {}),
        laysParts: forms.map(({ piece }) => piece.part),
        ...(brushes.length > 0 ? { trackBrushes: brushes.map((brush) => brush.key) } : {}),
      };
    });
  }

  private blueprintItems(
    track: TrackDrawing,
    tool: CatalogItemView,
  ): ReadonlyArray<CatalogItemView> {
    const first = drawingTools(track)[0]?.tool;
    const key = trackToolSystem(tool.id) ?? first ?? "";
    const of = key === first ? "" : ` (${tool.shortLabel})`;
    const system = systemOfTool(key);
    return track.blueprints(system).map((blueprint) => {
      const size = BLUEPRINT_SIZES[blueprint] ?? 0;
      const arrangement = track.blueprint(blueprint, size, 0, system);
      const extent = arrangement ? extentLdu(track, arrangement) : null;
      const sketch = arrangement ? track.arrangementSketch(arrangement) : null;
      return {
        id: blueprintId(blueprint, key),
        label: `${BLUEPRINT_LABELS[blueprint]}${of}`,
        shortLabel: BLUEPRINT_LABELS[blueprint],
        group: TRACK_BLUEPRINT_GROUP,
        groupLabel: TRACK_BLUEPRINT_GROUP_LABEL,
        color: null,
        kind: "track",
        parts: arrangement?.pieces.length ?? 0,
        studsWide: extent ? Math.round(extent.wide / STUD_LDU) : 0,
        studsDeep: extent ? Math.round(extent.deep / STUD_LDU) : 0,
        size: extent
          ? { kind: "field", studs: null, reachLdu: [extent.wide, extent.deep] }
          : NO_SIZE,
        thumbnail: null,
        aliases: BLUEPRINT_ALIASES[blueprint],
        elements: [],
        displayColor: false,
        draggable: false,
        toggleable: true,
        listedUnder: trackToolId(key),
        customParts: 0,
        shelf: null,
        ...(tool.trackBrushes === undefined ? {} : { trackBrushes: tool.trackBrushes }),
        ...(sketch === null ? {} : { planSketch: sketch }),
      };
    });
  }

  private heldBlock(track: TrackDrawing, held: HeldPiece, snap: PieceSnap): TrackBlock | null {
    this.trackWorld.ensureObstacles();
    const layers = this.layers.table();
    const outerRefusal = held.outerRefusal ?? null;
    if (
      snap === this.blockedSnap &&
      track.bandsVersion === this.blockedBands &&
      layers === this.blockedLayers &&
      outerRefusal === this.blockedOuter
    ) {
      return this.blockedVerdict;
    }
    const block = this.snapBlock(track, held, snap);
    this.blockedVerdict = block;
    this.blockedOuter = outerRefusal;
    this.blockedSnap = snap;
    this.blockedBands = track.bandsVersion;
    this.blockedLayers = layers;
    return block;
  }

  private jointFits(track: TrackDrawing, held: HeldPiece, joint: SnapJoint | null): boolean {
    if (joint === null) return false;
    const { placement, yPlates } = joint;
    const snap = { placement, yPlates, replaces: NO_LAID, lineUnmet: false };
    return this.snapBlock(track, held, snap) === null;
  }

  private snapBlock(
    track: TrackDrawing,
    held: HeldPiece,
    snap: Pick<PieceSnap, "placement" | "yPlates" | "replaces" | "lineUnmet">,
  ): TrackBlock | null {
    if (held.outerRefusal === "wont-close") return OUTER_LOOP_WONT_CLOSE;
    if (held.outerRefusal === "no-spacing") return OUTER_LOOP_NO_SPACING;
    if (held.outerRefusal === "uneven-side") return OUTER_LOOP_UNEVEN_SIDE;
    if (held.outerRefusal === "off-lattice") return OUTER_LOOP_OFF_LATTICE;
    if (snap.lineUnmet) return NO_SECOND_LINE;
    const { placement, yPlates, replaces } = snap;
    const block = track.arrangementBlock(held.arrangement, placement, yPlates, replaces);
    if (block) return block;
    for (const piece of replaces) {
      const locked = this.lockedOn(piece);
      if (locked !== null) return locked;
    }
    for (const piece of replaces) {
      const train = this.trainBlock(piece);
      if (train !== null) return train;
    }
    return null;
  }

  private heldView(track: TrackDrawing): TrackPieceView | null {
    const held = this.held;
    if (!held) return null;
    const { source } = held;
    const mirror = this.mirroredSource(track, source);
    const count = Math.max(held.arrangement.ends.length, 1);
    const view: TrackPieceView = {
      item:
        source.kind === "piece"
          ? track.pieceByIndex(source.catalogIndex).piece.id
          : blueprintId(source.blueprint, source.system),
      otherBrush: otherBrushText(track, held.arrangement),
      mixedRails:
        held.snap === null ? NO_MISMATCHES : track.heldMixedRails(held.arrangement, held.snap),
      label:
        source.kind === "piece"
          ? track.pieceSet.label(source.catalogIndex)
          : heldBlueprintLabel(track, source, held.arrangement, held.outerApart ?? null),
      resizable: source.kind === "blueprint" && BLUEPRINT_SIZES[source.blueprint] !== null,
      snapped: held.snap?.end !== null && held.snap !== null,
      replaces: held.snap?.replaces.size ?? 0,
      newOpenEnds: held.snap?.newOpenEnds ?? 0,
      joins: held.snap?.joins ?? 0,
      misses: held.snap?.misses.length ?? 0,
      connector: held.snap?.connector ?? normalized(held.connector, count),
      connectors: count,
      mirror:
        mirror === null
          ? null
          : mirror.kind === "piece"
            ? track.pieceSet.element(mirror.catalogIndex).title
            : BLUEPRINT_LABELS[mirror.blueprint],
      blocked: held.blocked,
      offJointStuds: held.snap?.offJointStuds ?? null,
      shortfall: held.snap?.shortfall ?? null,
      spanStuds: spanStuds(held.arrangement),
      noun: source.kind === "piece" ? "piece" : BLUEPRINT_LABELS[source.blueprint].toLowerCase(),
      shorter:
        source.kind === "blueprint" &&
        BLUEPRINT_SIZES[source.blueprint] !== null &&
        source.size > 0,
      onLaid: held.onLaid,
      hangs: held.snap?.hangs ?? 0,
    };
    if (held.snap && held.snap.replaces.size > 0) {
      replacedKindsOfView.set(view, track.replacedKinds(held.snap.replaces));
    }
    return view;
  }

  private heldAim(): HeldTrackAim | null {
    const snap = this.held?.snap;
    if (!snap) return null;
    return {
      degrees: snap.placement.heading * DEGREES_PER_SIXTEENTH,
      end: snap.ends?.[0] ?? snap.connector,
      attachesAt: snap.joinedAt && zeta16ToStuds(snap.joinedAt.position),
    };
  }

  private trackView(): TrackView | null {
    const track = this.trackWorld.drawing();
    if (!track) return null;
    const counts = this.trackWorld.modelCounts();
    const crossings = this.trackWorld.crossingViews();
    const unsupported = this.trackWorld.unsupportedCount();
    const drag = track.dragView();
    const extend = this.held ? null : track.extension.view();
    const extendMixedRails = extend === null ? NO_MISMATCHES : track.extensionMixedRails();
    const loops = track.loops();
    const solve = track.solveStats();
    const lowClearance = this.trackWorld.lowClearanceCount();
    const preview = this.held ? null : track.previewSupport();
    const last = this.lastTrack;
    if (
      last !== null &&
      track === this.trackDrawing &&
      track.version === this.trackVersion &&
      counts === this.trackCounts &&
      crossings === this.trackCrossings &&
      unsupported === this.trackUnsupportedCount &&
      this.held === this.trackHeld &&
      this.lastCommit === this.trackCommit &&
      this.lastBlock === this.trackBlock &&
      this.lastWithheld === this.trackWithheld &&
      this.lastNoFit === this.trackNoFit &&
      this.lastFitMiss === this.trackFitMiss &&
      this.smartOn === this.trackSmart &&
      this.lastUnsupported === this.trackLastUnsupported &&
      this.lastOverhangs === this.trackLastOverhangs &&
      this.lastMismatched === this.trackMismatched &&
      drag === this.trackDrag &&
      extend === this.trackExtend &&
      extendMixedRails === this.trackExtendMixed &&
      this.shownOverhangs === this.trackOverhangs &&
      this.shownSeams === this.trackSeams &&
      this.shownRoom === this.trackRoom &&
      loops === this.trackLoops &&
      solve === this.trackSolve &&
      this.placingPiers === this.trackPiers &&
      lowClearance === this.trackLowCount &&
      this.lastLow === this.trackLastLow &&
      preview === this.trackPreview &&
      this.buildPiers === this.trackBuildPiers &&
      this.lastPiers === this.trackLastPiers &&
      track.drawingPlates === this.trackDrawingPlates &&
      track.rampPlates === this.trackRampPlates &&
      track.tallestTrain === this.trackTallest &&
      this.lastSmartSkip === this.trackSmartSkip
    ) {
      return last;
    }
    const view: TrackView = {
      pieces: track.pieceCount,
      modelPieces: counts.pieces,
      derivedPieces: counts.derived,
      runFramePieces: counts.runFrame,
      offField: counts.offField,
      unanchored: counts.unanchored,
      bom: track.bomLines(),
      openEnds: track.openEnds().length,
      joins: track.joinedPairs(),
      coincidentEndIssues: track.coincidentEndIssues(),
      gaps: track.gaps(),
      switches: track.shownSwitchLevers(),
      held: this.heldView(track),
      heldAim: this.heldAim(),
      drag,
      extend,
      extendMixedRails,
      overhangs: this.shownOverhangs,
      seams: this.shownSeams,
      room: this.shownRoom,
      loops,
      lastCommit: this.lastCommit,
      lastBlock: this.lastBlock,
      lastWithheld: this.lastWithheld,
      lastNoFit: this.lastNoFit,
      lastFitMiss: this.lastFitMiss,
      lastUnsupported: this.lastUnsupported,
      lastOverhangs: this.lastOverhangs,
      lastMismatched: this.lastMismatched,
      unsupported,
      crossings,
      placingPiers: this.placingPiers,
      lowClearance,
      lastLowClearance: this.lastLow,
      height: {
        drawingPlates: track.drawingPlates,
        drawingLdu: track.drawingPlates * PLATE_LDU,
        rampPlates: track.rampPlates,
        rampRates: RAMP_RATES,
        tallestTrain: track.tallestTrain,
        buildPiers: this.buildPiers,
        straightStuds: Number(track.kit.straightStuds),
      },
      solve,
      preview,
      lastPiers: this.lastPiers,
      smart: this.smartOn,
      lastSmartSkip: this.lastSmartSkip,
    };
    this.lastTrack = view;
    this.trackDrawing = track;
    this.trackVersion = track.version;
    this.trackCounts = counts;
    this.trackCrossings = crossings;
    this.trackUnsupportedCount = unsupported;
    this.trackHeld = this.held;
    this.trackCommit = this.lastCommit;
    this.trackBlock = this.lastBlock;
    this.trackWithheld = this.lastWithheld;
    this.trackNoFit = this.lastNoFit;
    this.trackFitMiss = this.lastFitMiss;
    this.trackSmart = this.smartOn;
    this.trackLastUnsupported = this.lastUnsupported;
    this.trackLastOverhangs = this.lastOverhangs;
    this.trackMismatched = this.lastMismatched;
    this.trackDrag = drag;
    this.trackExtend = extend;
    this.trackExtendMixed = extendMixedRails;
    this.trackOverhangs = this.shownOverhangs;
    this.trackSeams = this.shownSeams;
    this.trackRoom = this.shownRoom;
    this.trackLoops = loops;
    this.trackSolve = solve;
    this.trackPiers = this.placingPiers;
    this.trackPreview = preview;
    this.trackBuildPiers = this.buildPiers;
    this.trackLastPiers = this.lastPiers;
    this.trackLowCount = lowClearance;
    this.trackLastLow = this.lastLow;
    this.trackDrawingPlates = track.drawingPlates;
    this.trackRampPlates = track.rampPlates;
    this.trackTallest = track.tallestTrain;
    this.trackSmartSkip = this.lastSmartSkip;
    return view;
  }
}
