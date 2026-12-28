import { rowsOnTables } from "../kernel-track-plan.ts";
import { addRunIssues, runScene, type CarriedRuns } from "./carried-runs.ts";
import { NO_COVERAGE_KERNEL, type CoverageKernel } from "../kernel-cover.ts";
import { type LduRect, type PlanRegion } from "./plan-region.ts";
import { WRITE_ADD, WRITE_UPDATE, type PlanDelta } from "./plan-delta.ts";
import { RUN_ALONE, type MovingRun } from "./run-scopes.ts";
import {
  FACT_CUSTOM_PARTS,
  FACT_FLAGS,
  FACT_NEVER_PRODUCED,
  FACT_OVERLAP_SEGMENT,
  FACT_OVERLAP_SOURCE,
  FACT_ROAD_JOINED,
  FACT_ROAD_MISMATCHED,
  FACT_STRIDE,
  FACT_UNMAPPED_BRICKLINK,
  FACT_UNMAPPED_REBRICKABLE,
  FACT_UNVERIFIABLE_ELEMENTS,
  FACT_EXPLAINED_NEVER_PRODUCED,
  FACT_SET_DRAWN_NEVER_PRODUCED,
  FLAG_HOLD_UNKNOWN,
  FLAG_ROAD_PART_SKIPPED,
  FLAG_UNMEASURED,
  copyFacts,
  type PlacementFacts,
} from "./plan-facts.ts";
import {
  BOX_MAX_X,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Z,
  BOX_STRIDE,
  CoverageScratch,
  bomMappingIssueCount,
  bomMappingIssues,
  laidTrackSeamIssue,
  placementInside,
  placementIssueCount,
  placementIssues,
  regionContext,
  type ConnectionCheck,
  type PlanIssue,
  type PlanPlacement,
  type PlanRegionContext,
  sameTrainClearanceGap,
  trainClearanceGapIssue,
  type TrainClearanceGap,
  type TrainBlock,
} from "./plan-rules.ts";
import type { ElementsDescriber } from "./real-element-issues.ts";
import {
  BOX_PLAN_UNREADABLE,
  CARRIED_TRACK_NOT_HELD,
  HELD,
  HELD_BY_UNHELD,
  NOT_HELD,
  NO_ROW,
  PlanRows,
  RowList,
  SUPPORT_UNMEASURED,
  MODEL_SEGMENT,
  TRACK_SEGMENT,
} from "./plan-rows.ts";
import {
  NO_MEETINGS,
  SEAMS_BUTTED,
  SEAMS_JOINED,
  SEAM_TALLY_INTS,
  tallySeamMeetings,
  type SeamTally,
} from "./seam-meetings.ts";
import { NOTHING_BESIDE } from "./seam-move-text.ts";
import { LAYOUT_RULES, SANDBOX_REGION, WORLD_ORIGIN_REGION } from "./sandbox-region.ts";
import { NO_LOOP } from "./isolated-loops.ts";
import { MARK_CONTINUES, MARK_DEAD_END, NO_MARK } from "./marked-ends.ts";
import {
  TRACK_OPEN_END,
  TRACK_REVERSING,
  TRACK_SIDING_END,
  loopPieces,
  trackIssue,
  TrackIssueRows,
} from "./track-issue-rows.ts";
import {
  leftOutIssuesInRoom,
  pointInRoom,
  unloadedIssuesInRoom,
  type UnloadedPoint,
} from "./unloaded-placements.ts";
import type { TrackOutline } from "./track-outline.ts";
import {
  NO_PARALLEL_TRAINS,
  parallelTrackIssue,
  parallelTrackRows,
  type ParallelTrackState,
} from "./parallel-tracks.ts";
import type { PlanCrossing } from "./crossing-issues.ts";

type RunOf = (row: number) => MovingRun | null;
type ScopeOf = (row: number) => number;

export interface PlanContents {
  readonly placements: number;
  readonly models: number;
  readonly trackPieces: number;
  readonly trackCarriers: number;
  readonly raisedTrack: number;
  readonly tables: number;
  readonly rooms: number;
  readonly seams: number;
  readonly roadCells: number;
  readonly roadPartSkippedModels: number;
  readonly holdUnknownModels: number;
  readonly trackOverRoad: number;
  readonly crossingsChecked: boolean;
  readonly unmeasured: number;
  readonly reachMeasured: boolean;
  readonly clearanceMeasured: boolean;
  readonly trains: number;
  readonly trainsChecked: boolean;
  readonly trainsBeingChecked: boolean;
  readonly parallelTracks: ParallelTrackState["kind"];
  readonly parallelTracksGap: string | null;
}

const BOM_SUMS = 2;
const SANDBOX = regionContext(SANDBOX_REGION, NO_COVERAGE_KERNEL);
const NO_ISSUES: ReadonlyArray<PlanIssue> = [];

function asWarning(issue: PlanIssue): PlanIssue {
  return issue.severity === "warning" ? issue : { ...issue, severity: "warning" };
}

function sandboxFlagged(rows: PlanRows, row: number): boolean {
  const at = row * FACT_STRIDE;
  return (
    rows.unsupported[row] !== HELD ||
    (rows.clearanceNeed[row] ?? 0) > 0 ||
    (rows.facts[at + FACT_OVERLAP_SEGMENT] ?? -1) >= 0 ||
    (rows.facts[at + FACT_ROAD_MISMATCHED] ?? 0) > 0
  );
}
const NO_RUN = -1;
const NO_RUNS = new Int32Array(0);
const NO_SOURCES: ReadonlySet<number> = new Set();

interface UnsupportedSources {
  readonly itself: ReadonlySet<number>;
  readonly carriedTrack: ReadonlySet<number>;
  readonly unmeasured: ReadonlySet<number>;
  readonly heldByUnheld: ReadonlySet<number>;
}

function unmeasuredRow(rows: PlanRows, row: number): number {
  const flagged = ((rows.facts[row * FACT_STRIDE + FACT_FLAGS] ?? 0) & FLAG_UNMEASURED) !== 0;
  return flagged || rows.unsupported[row] === SUPPORT_UNMEASURED ? 1 : 0;
}

const NO_RUN_MODELS: ReadonlyMap<number, number> = new Map();

function sameTrackAlone(a: MovingRun, b: MovingRun): boolean {
  return (
    a.models.length + b.models.length === 0 &&
    a.outlines.length === b.outlines.length &&
    a.outlines.every((outline, i) => outline === b.outlines[i])
  );
}

function sameMembers(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const member of b) if (!a.has(member)) return false;
  return true;
}

const NO_TRACK_ISSUES = new TrackIssueRows();

function grownUint32(array: Uint32Array<ArrayBuffer>, length: number): Uint32Array<ArrayBuffer> {
  const grown = new Uint32Array(length);
  grown.set(array);
  return grown;
}

function grownUint8(array: Uint8Array<ArrayBuffer>, length: number): Uint8Array<ArrayBuffer> {
  const grown = new Uint8Array(length);
  grown.set(array);
  return grown;
}

function roomUint8(array: Uint8Array<ArrayBuffer>, length: number): Uint8Array<ArrayBuffer> {
  return array.length >= length ? array : new Uint8Array(Math.max(length, array.length * 2));
}

interface RowIssues {
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly written: number;
}

class RegionState {
  inside: Uint8Array<ArrayBuffer>;
  issues: Uint32Array<ArrayBuffer>;
  readonly flagged: RowList;
  insideCount = 0;
  rowIssueCount = 0;
  trackInside = new Uint8Array(0);
  nextTrackInside = new Uint8Array(0);
  markMatched = new Uint8Array(0);
  nextMarkMatched = new Uint8Array(0);
  loopMatched = new Uint8Array(0);
  nextLoopMatched = new Uint8Array(0);
  trackCount = 0;
  issueVersion = 0;
  seamVersion = 0;
  roadJoined = 0;
  roadMismatched = 0;
  unmeasured = 0;
  unmappedRebrickable = 0;
  unmappedBrickLink = 0;
  customParts = 0;
  trackPieces = 0;
  trackCarriers = 0;
  raisedTrack = 0;
  roadPartSkippedModels = 0;
  holdUnknownModels = 0;
  readonly seams = new Int32Array(SEAM_TALLY_INTS);
  ctx: PlanRegionContext;
  private cached: ReadonlyArray<PlanIssue> = [];
  private cachedAt = -1;
  private rowIssues = new Map<number, RowIssues>();
  private rowIssuesCtx: PlanRegionContext | null = null;
  private rowIssuesDescribe: ElementsDescriber | null = null;
  private seamsAt = -1;
  private readonly seamIssues: number[] = [];
  private readonly seamRows: number[] = [];
  readonly staleSeamRows = new Set<number>();
  readonly waitingRows = new Set<number>();
  everyRowWaits = false;
  footprintWaits = false;
  listWaits = false;

  constructor(ctx: PlanRegionContext, capacity: number) {
    this.ctx = ctx;
    this.inside = new Uint8Array(capacity);
    this.issues = new Uint32Array(capacity);
    this.flagged = new RowList(capacity);
  }

  grow(capacity: number): void {
    if (this.inside.length >= capacity) return;
    this.inside = grownUint8(this.inside, capacity);
    this.issues = grownUint32(this.issues, capacity);
    this.flagged.grow(capacity);
  }

  forgetWaits(): void {
    this.waitingRows.clear();
    this.everyRowWaits = false;
  }

  clearSums(): void {
    this.roadJoined = 0;
    this.roadMismatched = 0;
    this.unmeasured = 0;
    this.unmappedRebrickable = 0;
    this.unmappedBrickLink = 0;
    this.customParts = 0;
    this.trackPieces = 0;
    this.trackCarriers = 0;
    this.raisedTrack = 0;
    this.roadPartSkippedModels = 0;
    this.holdUnknownModels = 0;
    this.seams.fill(0);
  }

  addSums(rows: PlanRows, row: number, sign: number): void {
    const { facts } = rows;
    const at = row * FACT_STRIDE;
    tallySeamMeetings(this.ctx.seams.edges, rows.meetings[row] ?? NO_MEETINGS, sign, this.seams);
    this.roadJoined += sign * (facts[at + FACT_ROAD_JOINED] ?? 0);
    this.roadMismatched += sign * (facts[at + FACT_ROAD_MISMATCHED] ?? 0);
    this.unmeasured += sign * unmeasuredRow(rows, row);
    this.unmappedRebrickable += sign * (facts[at + FACT_UNMAPPED_REBRICKABLE] ?? 0);
    this.unmappedBrickLink += sign * (facts[at + FACT_UNMAPPED_BRICKLINK] ?? 0);
    this.customParts += sign * (facts[at + FACT_CUSTOM_PARTS] ?? 0);
    if (rows.segment[row] === TRACK_SEGMENT) this.trackPieces += sign;
    else if ((rows.carried[row] ?? null) !== null) this.trackCarriers += sign;
    this.raisedTrack += sign * (rows.raisedPieces[row] ?? 0);
    if (((facts[at + FACT_FLAGS] ?? 0) & FLAG_ROAD_PART_SKIPPED) !== 0)
      this.roadPartSkippedModels += sign;
    if (((facts[at + FACT_FLAGS] ?? 0) & FLAG_HOLD_UNKNOWN) !== 0) this.holdUnknownModels += sign;
  }

  contents(): Omit<
    PlanContents,
    | "clearanceMeasured"
    | "trackOverRoad"
    | "crossingsChecked"
    | "trains"
    | "trainsChecked"
    | "trainsBeingChecked"
    | "parallelTracks"
    | "parallelTracksGap"
  > {
    return {
      placements: this.insideCount,
      models: this.insideCount - this.trackPieces,
      trackPieces: this.trackPieces,
      trackCarriers: this.trackCarriers,
      raisedTrack: this.raisedTrack,
      tables: this.ctx.tables.length,
      rooms: this.ctx.region.footprint.rooms.length,
      seams: this.ctx.seams.pairs.length,
      roadCells: this.roadJoined + this.roadMismatched,
      roadPartSkippedModels: this.roadPartSkippedModels,
      holdUnknownModels: this.holdUnknownModels,
      unmeasured: this.unmeasured,
      reachMeasured: this.ctx.reach !== null,
    };
  }

  bomIssueCount(): number {
    return bomMappingIssueCount(this.unmappedRebrickable, this.unmappedBrickLink);
  }

  currentIssues(): ReadonlyArray<PlanIssue> | null {
    return this.cachedAt === this.issueVersion && this.seamsAt === this.seamVersion
      ? this.cached
      : null;
  }

  issueList(
    rows: PlanRows,
    track: TrackIssueRows,
    runOf: RunOf,
    scopeOf: ScopeOf,
    rowWrites: Uint32Array,
    connections: ConnectionCheck | null,
    describe: ElementsDescriber | null,
    unloaded: ReadonlyArray<UnloadedPoint>,
    trainGap: TrainClearanceGap | null,
    leftOut: ReadonlyArray<UnloadedPoint>,
  ): ReadonlyArray<PlanIssue> {
    if (this.cachedAt === this.issueVersion && this.seamsAt === this.seamVersion) {
      return this.cached;
    }
    if (
      this.cachedAt === this.issueVersion &&
      this.refreshSeams(rows, runOf, scopeOf, connections)
    ) {
      return this.cached;
    }
    if (this.rowIssuesCtx !== this.ctx || this.rowIssuesDescribe !== describe) {
      this.rowIssues = new Map();
      this.rowIssuesCtx = this.ctx;
      this.rowIssuesDescribe = describe;
    }
    const issues = [...this.ctx.footprintIssues];
    if (trainGap !== null) issues.push(trainClearanceGapIssue(trainGap));
    unloadedIssuesInRoom(this.ctx.room, unloaded, issues, this.ctx.region, rows);
    leftOutIssuesInRoom(this.ctx.room, leftOut, issues, this.ctx.region, rows);
    bomMappingIssues(this.unmappedRebrickable, this.unmappedBrickLink, issues);
    this.staleSeamRows.clear();
    this.seamIssues.length = 0;
    this.seamRows.length = 0;
    const kept = new Map<number, RowIssues>();
    for (let row = this.flagged.first(); row !== NO_ROW; row = this.flagged.after(rows, row)) {
      if (!dependsOnOtherRows(rows, row)) {
        const entry = this.issuesOfRow(rows, rowWrites, connections, describe, row);
        kept.set(row, entry);
        for (const rowIssue of entry.issues) issues.push(rowIssue);
        continue;
      }
      const before = issues.length;
      const placement = placementOf(
        rows,
        row,
        runOf(row),
        scopeOf(row),
        connections,
        describe,
        regionList(this.ctx.region),
      );
      runScene(this.ctx);
      placementIssues(this.ctx, placement, issues);
      addRunIssues(this.ctx, placement, issues);
      if (rows.segment[row] !== TRACK_SEGMENT || (rows.outline[row] ?? null) === null) continue;
      for (let k = before; k < issues.length; k++) {
        if (issues[k]?.rule !== "trackSeam") continue;
        this.seamIssues.push(k);
        this.seamRows.push(row);
      }
    }
    this.rowIssues = kept;
    for (let i = 0; i < track.count; i++) {
      if (this.trackInside[i] !== TRACK_LISTED) continue;
      issues.push(trackIssue(this.ctx.region, track, i, isolatedLoop(this.ctx, track, i), rows));
    }
    this.cached = issues;
    this.cachedAt = this.issueVersion;
    this.seamsAt = this.seamVersion;
    return issues;
  }

  private refreshSeams(
    rows: PlanRows,
    runOf: RunOf,
    scopeOf: ScopeOf,
    connections: ConnectionCheck | null,
  ): boolean {
    const issues = [...this.cached];
    for (let k = 0; k < this.seamIssues.length; k++) {
      const row = this.seamRows[k] ?? NO_ROW;
      if (!this.staleSeamRows.has(row)) continue;
      const outline = rows.outline[row] ?? null;
      const at = this.seamIssues[k] ?? 0;
      if (outline === null) return false;
      const placement = placementOf(
        rows,
        row,
        runOf(row),
        scopeOf(row),
        connections,
        null,
        regionList(this.ctx.region),
      );
      const crossing = laidTrackSeamIssue(this.ctx, placement, outline);
      if (crossing === null) return false;
      issues[at] = crossing;
    }
    this.cached = issues;
    this.seamsAt = this.seamVersion;
    this.staleSeamRows.clear();
    return true;
  }

  forgetRowIssues(): void {
    this.rowIssues = new Map();
  }

  private issuesOfRow(
    rows: PlanRows,
    rowWrites: Uint32Array,
    connections: ConnectionCheck | null,
    describe: ElementsDescriber | null,
    row: number,
  ): RowIssues {
    const written = rowWrites[row] ?? 0;
    const known = this.rowIssues.get(row);
    if (known?.written === written && this.ctx.tables.length > 0) return known;
    const issues: PlanIssue[] = [];
    const placement = placementOf(
      rows,
      row,
      null,
      RUN_ALONE,
      connections,
      describe,
      regionList(this.ctx.region),
    );
    runScene(this.ctx);
    placementIssues(this.ctx, placement, issues);
    addRunIssues(this.ctx, placement, issues);
    return { issues, written };
  }
}

function dependsOnOtherRows(rows: PlanRows, row: number): boolean {
  return (
    rows.segment[row] === TRACK_SEGMENT ||
    (rows.carried[row] ?? null) !== null ||
    (rows.facts[row * FACT_STRIDE + FACT_OVERLAP_SEGMENT] ?? -1) >= 0
  );
}

const REGION_LISTS = new WeakMap<PlanRegion, ReadonlyArray<PlanRegion>>();

function regionList(region: PlanRegion): ReadonlyArray<PlanRegion> {
  let list = REGION_LISTS.get(region);
  if (list === undefined) {
    list = [region];
    REGION_LISTS.set(region, list);
  }
  return list;
}

function rowLabel(rows: PlanRows, row: number, regions: ReadonlyArray<PlanRegion> | null): string {
  return regions === null ? rows.labelOf(row) : rows.locatedLabelOf(row, regions);
}

function factsOf(
  rows: PlanRows,
  row: number,
  region: ReadonlyArray<PlanRegion> | null,
): PlacementFacts {
  const { facts } = rows;
  const at = row * FACT_STRIDE;
  const segment = facts[at + FACT_OVERLAP_SEGMENT] ?? -1;
  const partner = segment < 0 ? NO_ROW : rows.find(segment, facts[at + FACT_OVERLAP_SOURCE] ?? -1);
  return {
    unmeasured: unmeasuredRow(rows, row) === 1,
    overlapWith:
      segment < 0
        ? null
        : partner === NO_ROW
          ? "another placement"
          : rowLabel(rows, partner, region),
    roadJoinedCells: facts[at + FACT_ROAD_JOINED] ?? 0,
    roadMismatchedCells: facts[at + FACT_ROAD_MISMATCHED] ?? 0,
    unmappedRebrickable: facts[at + FACT_UNMAPPED_REBRICKABLE] ?? 0,
    unmappedBrickLink: facts[at + FACT_UNMAPPED_BRICKLINK] ?? 0,
    neverProduced: facts[at + FACT_NEVER_PRODUCED] ?? 0,
    setDrawnNeverProduced: facts[at + FACT_SET_DRAWN_NEVER_PRODUCED] ?? 0,
    explainedNeverProduced: facts[at + FACT_EXPLAINED_NEVER_PRODUCED] ?? 0,
    unverifiableElements: facts[at + FACT_UNVERIFIABLE_ELEMENTS] ?? 0,
  };
}

export interface PlateHeights {
  readonly needPlates: number;
  readonly hasPlates: number;
}

const NO_LOW_CLEARANCE = 0;
const TRACK_OUTSIDE = 0;
const TRACK_LISTED = 1;
const TRACK_ACCEPTED = 2;

function lowClearanceOf(rows: PlanRows, row: number): Pick<PlanPlacement, "lowClearance"> {
  const needPlates = rows.clearanceNeed[row] ?? NO_LOW_CLEARANCE;
  if (needPlates === NO_LOW_CLEARANCE) return {};
  const hasPlates = rows.clearanceHas[row] ?? NO_LOW_CLEARANCE;
  return { lowClearance: { train: rows.clearanceTrain, needPlates, hasPlates } };
}

function trainBlockOf(rows: PlanRows, row: number): Pick<PlanPlacement, "trainBlock"> {
  const block = rows.trainBlock[row] ?? null;
  return block ? { trainBlock: block } : {};
}

function sameBlock(a: TrainBlock | null, b: TrainBlock | null): boolean {
  if (a === null || b === null) return a === b;
  return a.train === b.train && a.piece === b.piece && a.proved === b.proved;
}

function boxRect(box: Float64Array, offset: number): LduRect {
  return {
    minX: box[offset + BOX_MIN_X] ?? Number.NaN,
    minZ: box[offset + BOX_MIN_Z] ?? Number.NaN,
    maxX: box[offset + BOX_MAX_X] ?? Number.NaN,
    maxZ: box[offset + BOX_MAX_Z] ?? Number.NaN,
  };
}

function placementOf(
  rows: PlanRows,
  row: number,
  run: MovingRun | null,
  runScope: number,
  connections: ConnectionCheck | null,
  describe: ElementsDescriber | null,
  region: ReadonlyArray<PlanRegion> | null = null,
): PlanPlacement {
  const key = rows.keyOf(row);
  const carried = rows.carried[row] ?? null;
  const ref = rows.refOf(row);
  return {
    key,
    ref,
    label: rowLabel(rows, row, region),
    unsupported: rows.unsupported[row] === NOT_HELD,
    carriedTrackUnsupported: rows.unsupported[row] === CARRIED_TRACK_NOT_HELD,
    heldByUnheld: rows.unsupported[row] === HELD_BY_UNHELD,
    ...lowClearanceOf(rows, row),
    ...trainBlockOf(rows, row),
    shape: rows.shapeOf(row),
    outline: rows.outline[row] ?? null,
    run,
    runScope,
    carried,
    keepsConnections:
      connections === null || carried === null
        ? null
        : (dxLdu, dzLdu) => connections(key, dxLdu, dzLdu),
    anchor: { x: rows.labelA[row] ?? 0, z: rows.labelB[row] ?? 0 },
    facts: factsOf(rows, row, region),
    source: rows.source[row] ?? NO_ROW,
    beside: rows.beside[row] ?? NOTHING_BESIDE,
    realElements: describe === null ? null : describe(ref),
    box: boxRect(rows.box, row * BOX_STRIDE),
  };
}

function sameCounts(
  known: ReadonlyMap<number, number> | undefined,
  wanted: ReadonlyMap<number, number>,
): boolean {
  if ((known?.size ?? 0) !== wanted.size) return false;
  for (const [source, count] of wanted) if (known?.get(source) !== count) return false;
  return true;
}

function sameHeights(
  known: ReadonlyMap<number, PlateHeights> | undefined,
  wanted: ReadonlyMap<number, PlateHeights>,
): boolean {
  if ((known?.size ?? 0) !== wanted.size) return false;
  for (const [source, heights] of wanted) {
    const was = known?.get(source);
    if (was?.needPlates !== heights.needPlates || was.hasPlates !== heights.hasPlates) return false;
  }
  return true;
}

export interface MarkedEndCounts {
  readonly continues: number;
  readonly deadEnds: number;
}

function endMarkable(kind: number | undefined): boolean {
  return kind === TRACK_OPEN_END || kind === TRACK_SIDING_END;
}

function isolatedLoop(ctx: PlanRegionContext, track: TrackIssueRows, issue: number): boolean {
  if (ctx.loops.count === 0 || track.kind[issue] !== TRACK_REVERSING) return false;
  return ctx.loops.find(loopPieces(track, issue)) !== NO_LOOP;
}

function sameMatches(a: Uint8Array, b: Uint8Array, count: number): boolean {
  for (let m = 0; m < count; m++) if (a[m] !== b[m]) return false;
  return true;
}

export class PlanEvaluation {
  readonly rows = new PlanRows();
  version = 0;
  sandboxCount = 0;
  planUnreadableCount = 0;
  firstPlanUnreadable = NO_ROW;
  flaggedMembershipChanged = false;
  flaggedBoxChanged = false;
  uncheckedChanged = false;
  trackIssuesChanged = false;
  private currentTrackIssues = new TrackIssueRows();
  private spareTrackIssues = new TrackIssueRows();
  private trackRegionsIn = new Uint32Array(0);
  private readonly regions: RegionState[] = [];
  private capacity = 0;
  private regionsIn = new Uint32Array(0);
  private flagged = new Uint32Array(0);
  private readonly flaggedRows = new RowList(0);
  private readonly unsupportedRows = new Set<number>();
  private readonly unsupportedSources = new Map<number, UnsupportedSources>();
  private readonly lowClearanceRows = new Set<number>();
  private readonly lowClearanceSources = new Map<number, ReadonlyMap<number, PlateHeights>>();
  private readonly raisedRows = new Set<number>();
  private readonly raisedSources = new Map<number, ReadonlyMap<number, number>>();
  private readonly trainBlockRows = new Set<number>();
  private readonly trainBlockSources = new Map<number, ReadonlyMap<number, TrainBlock>>();
  private trainGap: TrainClearanceGap | null = null;
  private trains = 0;
  private parallelTracks: ParallelTrackState = NO_PARALLEL_TRAINS;
  private readonly parallelLists = new WeakMap<
    RegionState,
    {
      readonly base: ReadonlyArray<PlanIssue>;
      readonly version: number;
      readonly issues: ReadonlyArray<PlanIssue>;
    }
  >();
  private parallelVersion = 0;
  private readonly trackOverRoad = new Map<number, ReadonlySet<number>>();
  private crossings: ReadonlyArray<PlanCrossing> | null = null;
  private crossingVersion = 0;
  private readonly crossingCache = new WeakMap<
    RegionState,
    {
      readonly base: ReadonlyArray<PlanIssue>;
      readonly crossing: ReadonlyArray<PlanIssue>;
      readonly issues: ReadonlyArray<PlanIssue>;
    }
  >();
  private readonly crossingRegionCache = new WeakMap<
    RegionState,
    { readonly version: number; readonly issues: ReadonlyArray<PlanIssue> }
  >();
  private before = new Uint32Array(4);
  private bomBefore = new Float64Array(4 * BOM_SUMS);
  private readonly scratch = new CoverageScratch();
  private readonly recheckedRows = new Set<number>();
  private writesWait = false;
  private flaggedBefore = 0;
  private trackRuns = new Int32Array(0);
  private trackRunScopes = new Uint8Array(0);
  private trackRunCount = 0;
  private changedRuns = new Uint8Array(0);
  private runModels: ReadonlyMap<number, number> = NO_RUN_MODELS;
  private runBodies: Map<number, MovingRun> | null = null;
  private readonly runsByFirst = new WeakMap<TrackOutline, MovingRun>();
  private readonly soleRuns = new WeakMap<TrackOutline, MovingRun>();
  private rowWrites = new Uint32Array(0);
  private connections: ConnectionCheck | null = null;
  private sandbox: ReadonlyArray<PlanIssue> = NO_ISSUES;
  private sandboxAt = -1;
  private describe: ElementsDescriber | null = null;
  private unloaded: ReadonlyArray<UnloadedPoint> = [];
  private leftOut: ReadonlyArray<UnloadedPoint> = [];

  private kernel: CoverageKernel;

  constructor(kernel: CoverageKernel) {
    this.kernel = kernel;
    this.fit();
  }

  coverageUnsettled(): boolean {
    return this.kernel.remote?.unsettled === true;
  }

  private unanswered(): number {
    return this.kernel.remote?.unanswered ?? 0;
  }

  recheckCoverage(): boolean {
    const waiting = this.recheckedRows;
    waiting.clear();
    let before = 0;
    for (const state of this.regions) {
      before += state.issueVersion;
      if (state.footprintWaits) state.ctx = regionContext(state.ctx.region, this.kernel);
      if (state.footprintWaits || state.listWaits || state.everyRowWaits) {
        state.footprintWaits = false;
        state.listWaits = false;
        state.forgetRowIssues();
        state.issueVersion++;
      }
      if (state.everyRowWaits) {
        this.withdrawRegion(state);
        this.evaluateRegion(state);
        this.rebuildLists(state);
      } else for (const row of state.waitingRows) waiting.add(row);
    }
    for (const row of waiting) this.endRewrite(row, this.beginRewrite(row));
    waiting.clear();
    this.version++;
    let after = 0;
    for (const state of this.regions) after += state.issueVersion;
    return after !== before;
  }

  checkConnectionsWith(connections: ConnectionCheck | null): void {
    this.connections = connections;
    for (const state of this.regions) state.issueVersion++;
    this.version++;
  }

  describeElementsWith(describe: ElementsDescriber | null): void {
    this.describe = describe;
    for (const state of this.regions) state.issueVersion++;
    this.version++;
  }

  get regionCount(): number {
    return this.regions.length;
  }

  get trackIssues(): TrackIssueRows {
    return this.currentTrackIssues;
  }

  context(region: number): PlanRegionContext {
    return this.state(region).ctx;
  }

  tablesOfRows(
    region: number,
    asked: ReadonlyArray<number>,
    carrying: boolean,
  ): ReadonlyArray<ReadonlyArray<string>> {
    const ctx = this.context(region);
    return rowsOnTables(ctx.coverage, this.rows, asked, ctx.seams.slackLdu, carrying).map(
      (tables) =>
        tables.flatMap((index) => {
          const table = ctx.tables[index];
          return table ? [table.id] : [];
        }),
    );
  }

  unchecked(): boolean {
    return this.planUnreadableCount > 0;
  }

  insideCount(region: number): number {
    return this.state(region).insideCount;
  }

  issueCount(region: number): number {
    const state = this.state(region);
    return (
      this.unloadedCount(region) +
      this.leftOutCount(region) +
      this.footprintIssueCount(state) +
      (this.trainGap === null ? 0 : 1) +
      state.bomIssueCount() +
      state.rowIssueCount +
      state.trackCount +
      this.parallelIssues(region).length +
      this.crossingIssues(region).length
    );
  }

  private footprintIssueCount(state: RegionState): number {
    const asked = this.unanswered();
    const count = state.ctx.footprintIssues.length;
    if (this.unanswered() !== asked) state.footprintWaits = true;
    return count;
  }

  joinedRoadCells(region: number): number {
    return this.state(region).roadJoined;
  }

  unmeasuredCount(region: number): number {
    return this.state(region).unmeasured;
  }

  customParts(region: number): number {
    return this.state(region).customParts;
  }

  contents(region: number): PlanContents {
    return {
      ...this.state(region).contents(),
      clearanceMeasured: this.rows.clearanceTrain !== "",
      trackOverRoad:
        this.countTrackOverRoad(region, TRACK_SEGMENT) +
        this.countTrackOverRoad(region, MODEL_SEGMENT),
      crossingsChecked: this.crossings !== null,
      trains: this.trains,
      trainsChecked: this.trainGap === null,
      trainsBeingChecked: this.trainGap?.kind === "checking",
      parallelTracks: this.parallelTracks.kind,
      parallelTracksGap:
        this.parallelTracks.kind === "failed"
          ? this.parallelTracks.reason
          : this.parallelTracks.kind === "checked"
            ? this.parallelTracks.gap
            : null,
    };
  }

  private countTrackOverRoad(region: number, segment: number): number {
    let count = 0;
    for (const source of this.trackOverRoad.get(segment) ?? NO_SOURCES) {
      const row = this.rows.find(segment, source);
      if (row !== NO_ROW && this.isInside(region, row)) count++;
    }
    return count;
  }

  seamTally(region: number): SeamTally {
    const { seams } = this.state(region);
    return { joined: seams[SEAMS_JOINED] ?? 0, butted: seams[SEAMS_BUTTED] ?? 0 };
  }

  issueVersion(region: number): number {
    const state = this.state(region);
    return state.issueVersion + state.seamVersion + this.parallelVersion + this.crossingVersion;
  }

  issues(region: number): ReadonlyArray<PlanIssue> {
    const base = this.baseIssues(region);
    const state = this.state(region);
    const crossing = this.crossingIssues(region);
    if (crossing.length === 0) {
      this.crossingCache.delete(state);
      return base;
    }
    const cached = this.crossingCache.get(state);
    if (cached && cached.base === base && cached.crossing === crossing) return cached.issues;
    const issues = [...base, ...crossing];
    this.crossingCache.set(state, { base, crossing, issues });
    return issues;
  }

  private crossingIssues(region: number | null): ReadonlyArray<PlanIssue> {
    if (this.crossings === null || this.crossings.length === 0) return NO_ISSUES;
    if (region === null) return this.buildCrossingIssues(null);
    const state = this.state(region);
    const cached = this.crossingRegionCache.get(state);
    if (cached && cached.version === this.version) return cached.issues;
    const issues = this.buildCrossingIssues(region);
    this.crossingRegionCache.set(state, { version: this.version, issues });
    return issues;
  }

  private buildCrossingIssues(region: number | null): ReadonlyArray<PlanIssue> {
    const out: PlanIssue[] = [];
    for (const crossing of this.crossings ?? []) {
      if (crossing.missing.length === 0) continue;
      const rows: number[] = [];
      for (const owner of crossing.owners) {
        const row = this.rows.find(owner.segment, owner.source);
        if (row !== NO_ROW) rows.push(row);
      }
      const included =
        region === null
          ? rows.length > 0 && rows.every((row) => (this.regionsIn[row] ?? 0) === 0)
          : rows.some((row) => this.isInside(region, row));
      if (!included) continue;
      const placements = rows.map((row) => this.rows.keyOf(row));
      for (const message of crossing.missing) {
        out.push({
          rule: "crossingParts",
          severity: region === null ? "warning" : "error",
          placements,
          message,
          overhangMm: 0,
          overhangShownMm: 0,
          nearestTableMm: 0,
          entirelyOffTables: false,
          offTableMm2: 0,
        });
      }
    }
    return out;
  }

  private baseIssues(region: number): ReadonlyArray<PlanIssue> {
    const state = this.state(region);
    this.footprintIssueCount(state);
    let base = state.currentIssues();
    if (base === null) {
      const asked = this.unanswered();
      base = state.issueList(
        this.rows,
        this.trackIssues,
        this.runOf,
        this.scopeOf,
        this.rowWrites,
        this.connections,
        this.describe,
        this.unloaded,
        this.trainGap,
        this.leftOut,
      );
      if (this.unanswered() !== asked) state.listWaits = true;
    }
    if (this.parallelTracks.kind !== "checked" || this.parallelTracks.groups.length === 0) {
      return base;
    }
    const cached = this.parallelLists.get(state);
    if (cached && cached.base === base && cached.version === this.parallelVersion) {
      return cached.issues;
    }
    const parallel = this.parallelIssues(region);
    const issues = parallel.length === 0 ? base : [...base, ...parallel];
    this.parallelLists.set(state, { base, version: this.parallelVersion, issues });
    return issues;
  }

  private readonly parallelRegionCache = new WeakMap<
    RegionState,
    { readonly version: number; readonly issues: ReadonlyArray<PlanIssue> }
  >();

  private parallelIssues(region: number): ReadonlyArray<PlanIssue> {
    if (this.parallelTracks.kind !== "checked" || this.parallelTracks.groups.length === 0) {
      return NO_ISSUES;
    }
    const state = this.state(region);
    const cached = this.parallelRegionCache.get(state);
    if (cached && cached.version === this.version) return cached.issues;
    const found: PlanIssue[] = [];
    for (const group of this.parallelTracks.groups) {
      const rows = parallelTrackRows(this.rows, group);
      if (!rows.some((row) => this.isInside(region, row))) continue;
      const issue = parallelTrackIssue(this.rows, group);
      if (issue) found.push(issue);
    }
    this.parallelRegionCache.set(state, { version: this.version, issues: found });
    return found;
  }

  setParallelTracks(next: ParallelTrackState): boolean {
    if (this.parallelTracks === next) return false;
    this.parallelTracks = next;
    this.invalidateParallelTracks();
    this.version++;
    return true;
  }

  private invalidateParallelTracks(): void {
    this.parallelVersion++;
  }

  unloadedCount(region: number): number {
    const { room } = this.state(region).ctx;
    const unloaded = this.unloaded;
    let count = 0;
    for (let i = 0; i < unloaded.length; i++) {
      const point = unloaded[i];
      if (point !== undefined && pointInRoom(room, point.x, point.z)) count++;
    }
    return count;
  }

  unloadedOn(region: number, tableId: string): boolean {
    const table = this.context(region).tables.find(({ id }) => id === tableId);
    return (
      table !== undefined && this.unloaded.some(({ x, z }) => pointInRoom(table.surface, x, z))
    );
  }

  leftOutCount(region: number): number {
    const { room } = this.state(region).ctx;
    const leftOut = this.leftOut;
    let count = 0;
    for (let i = 0; i < leftOut.length; i++) {
      const point = leftOut[i];
      if (point !== undefined && pointInRoom(room, point.x, point.z)) count++;
    }
    return count;
  }

  setUnloaded(points: ReadonlyArray<UnloadedPoint>): void {
    if (points.length === 0 && this.unloaded.length === 0) return;
    this.unloaded = points;
    for (const state of this.regions) state.issueVersion++;
    this.version++;
  }

  sandboxIssues(): ReadonlyArray<PlanIssue> {
    if (this.sandboxAt === this.version) return this.sandbox;
    const rows = this.rows;
    const found: PlanIssue[] = [];
    const locationRegions =
      this.regions.length === 0
        ? regionList(SANDBOX_REGION)
        : this.regions.map((state) => state.ctx.region);
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      if (rows.boxState[row] === BOX_PLAN_UNREADABLE || (this.regionsIn[row] ?? 0) > 0) continue;
      if (!sandboxFlagged(rows, row)) continue;
      placementIssues(
        SANDBOX,
        placementOf(rows, row, null, RUN_ALONE, null, null, locationRegions),
        found,
      );
    }
    const track = this.trackIssues;
    for (let i = 0; i < track.count; i++) {
      if (!this.trackIssueInRegions(i))
        found.push(
          trackIssue(
            WORLD_ORIGIN_REGION,
            track,
            i,
            false,
            rows,
            this.regions.length === 0 ? regionList(WORLD_ORIGIN_REGION) : locationRegions,
          ),
        );
    }
    const kept = found.filter((issue) => LAYOUT_RULES.has(issue.rule)).map(asWarning);
    if (this.parallelTracks.kind === "checked") {
      for (const group of this.parallelTracks.groups) {
        const groupRows = parallelTrackRows(this.rows, group);
        if (groupRows.some((row) => (this.regionsIn[row] ?? 0) > 0)) continue;
        const issue = parallelTrackIssue(this.rows, group);
        if (issue) kept.push(issue);
      }
    }
    kept.push(...this.crossingIssues(null));
    this.sandbox = kept.length === 0 ? NO_ISSUES : kept;
    this.sandboxAt = this.version;
    return this.sandbox;
  }

  setLeftOut(points: ReadonlyArray<UnloadedPoint>): void {
    if (points.length === 0 && this.leftOut.length === 0) return;
    this.leftOut = points;
    for (const state of this.regions) state.issueVersion++;
    this.version++;
  }

  private readonly runOf: RunOf = (row) => {
    const rows = this.rows;
    const outline = rows.outline[row] ?? null;
    if (rows.segment[row] !== TRACK_SEGMENT || outline === null) return null;
    const source = rows.source[row] ?? 0;
    if (source >= this.trackRunCount) return this.soleRun(outline);
    const run = this.trackRuns[source] ?? source;
    const known = (this.runBodies ??= new Map());
    if (!known.has(run)) this.fillRunBodies(known);
    return known.get(run) ?? this.soleRun(outline);
  };

  private readonly scopeOf: ScopeOf = (row) => {
    const source = this.rows.source[row] ?? 0;
    return source < this.trackRunCount ? (this.trackRunScopes[source] ?? RUN_ALONE) : RUN_ALONE;
  };

  private soleRun(outline: TrackOutline): MovingRun {
    const known = this.soleRuns.get(outline);
    if (known) return known;
    const run = { outlines: [outline], models: [] };
    this.soleRuns.set(outline, run);
    return run;
  }

  private runOfRow(row: number): number {
    const source = this.rows.source[row] ?? 0;
    if (this.rows.segment[row] !== TRACK_SEGMENT) return this.runModels.get(source) ?? NO_RUN;
    return source < this.trackRunCount ? (this.trackRuns[source] ?? source) : NO_RUN;
  }

  private fillRunBodies(known: Map<number, MovingRun>): void {
    const rows = this.rows;
    const fresh = new Map<number, { outlines: TrackOutline[]; models: PlanPlacement[] }>();
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      const run = this.runOfRow(row);
      if (run === NO_RUN || known.has(run)) continue;
      const members = fresh.get(run) ?? { outlines: [], models: [] };
      fresh.set(run, members);
      const outline = rows.outline[row] ?? null;
      if (outline !== null) members.outlines.push(outline);
      if (rows.segment[row] === TRACK_SEGMENT) continue;
      members.outlines.push(...(rows.carried[row]?.outlines ?? []));
      members.models.push(placementOf(rows, row, null, RUN_ALONE, null, null));
    }
    for (const [run, members] of fresh) {
      const first = members.outlines[0];
      if (first === undefined) continue;
      const before = this.runsByFirst.get(first);
      const body = before && sameTrackAlone(before, members) ? before : members;
      known.set(run, body);
      this.runsByFirst.set(first, body);
    }
  }

  markedEndCounts(region: number): MarkedEndCounts {
    const { ctx, markMatched } = this.state(region);
    let continues = 0;
    let deadEnds = 0;
    for (let m = 0; m < ctx.marks.count; m++) {
      if (markMatched[m] !== 1) continue;
      const kind = ctx.marks.kind[m];
      if (kind === MARK_CONTINUES) continues++;
      else if (kind === MARK_DEAD_END) deadEnds++;
    }
    return { continues, deadEnds };
  }

  markMatches(region: number, mark: number): boolean {
    return this.state(region).markMatched[mark] === 1;
  }

  isolatedLoopMatches(region: number, loop: number): boolean {
    return this.state(region).loopMatched[loop] === 1;
  }

  trackIssueListed(issue: number): boolean {
    return this.regions.some(({ trackInside }) => trackInside[issue] === TRACK_LISTED);
  }

  private trackIssueInRegions(issue: number): boolean {
    return (this.trackRegionsIn[issue] ?? 0) > 0;
  }

  isInside(region: number, row: number): boolean {
    return this.state(region).inside[row] === 1;
  }

  regionsInOf(row: number): number {
    return this.regionsIn[row] ?? 0;
  }

  flaggedOf(row: number): number {
    return this.flagged[row] ?? 0;
  }

  firstFlagged(): number {
    return this.flaggedRows.first();
  }

  nextFlagged(row: number): number {
    return this.flaggedRows.after(this.rows, row);
  }

  resetChanges(): void {
    this.flaggedMembershipChanged = false;
    this.flaggedBoxChanged = false;
    this.uncheckedChanged = false;
    this.trackIssuesChanged = false;
  }

  apply(delta: PlanDelta): void {
    this.recordBomSums();
    if (delta.cleared) this.clearRows();
    for (let k = 0; k < delta.removalCount; k++) {
      const row = this.rows.find(delta.removalSegment[k] ?? 0, delta.removalSource[k] ?? 0);
      if (row === NO_ROW) throw new Error("plan delta removes a row that isn't there");
      this.removeRow(row);
    }
    const batched = delta.writeCount > 1 && this.regions.length > 0;
    if (!batched) this.scratch.dropPrefetch();
    try {
      const asked = this.unanswered();
      if (batched) this.scratch.prefetchDelta(this.regions, this.rows, delta);
      this.writesWait = this.unanswered() !== asked;
      for (let e = 0; e < delta.writeCount; e++) {
        if (delta.writeKind[e] === WRITE_ADD) this.addRow(delta, e);
      }
      for (let e = 0; e < delta.writeCount; e++) {
        if (delta.writeKind[e] === WRITE_UPDATE) this.updateRow(delta, e);
      }
    } finally {
      this.writesWait = false;
      if (batched) this.scratch.dropPrefetch();
    }
    this.bumpChangedBomSums();
    if (delta.trackIssuesWritten) this.replaceTrackIssues(delta.trackIssues);
    else if (delta.cleared) this.replaceTrackIssues(NO_TRACK_ISSUES);
    if (delta.cleared || delta.removalCount > 0 || delta.writeCount > 0) {
      this.runBodies = null;
      for (const state of this.regions) {
        if (state.ctx.tables.length === 0) state.issueVersion++;
      }
    }
    if (delta.trackRunsWritten) this.replaceTrackRuns(delta, delta.trackRuns, delta.trackRunCount);
    else if (delta.cleared) this.replaceTrackRuns(delta, NO_RUNS, 0);
    else if (this.runModels.size > 0) this.refreshRunsOfModels(delta);
    if (
      this.parallelTracks.kind === "checked" &&
      this.parallelTracks.groups.length > 0 &&
      (delta.cleared || delta.removalCount > 0 || delta.writeCount > 0)
    ) {
      this.invalidateParallelTracks();
    }
    this.version++;
  }

  private replaceTrackRuns(delta: PlanDelta, next: Int32Array, nextCount: number): void {
    const before = this.trackRuns;
    const beforeCount = this.trackRunCount;
    const size = Math.max(beforeCount, nextCount);
    const changed = this.noRunsChanged(size);
    for (let piece = 0; piece < size; piece++) {
      const was = piece < beforeCount ? (before[piece] ?? NO_RUN) : NO_RUN;
      const now = piece < nextCount ? (next[piece] ?? NO_RUN) : NO_RUN;
      if (was === now) continue;
      if (now !== NO_RUN) changed[now] = 1;
      if (was !== NO_RUN) changed[was] = 1;
    }
    if (this.runModels.size + delta.trackRunModels.size > 0) this.replaceRunModels(delta, changed);
    for (let e = 0; e < delta.writeCount; e++) {
      const source = delta.writeSource[e] ?? 0;
      if (delta.writeSegment[e] === TRACK_SEGMENT && source < nextCount) {
        changed[next[source] ?? source] = 1;
      }
    }
    if (this.trackRuns.length < nextCount) {
      this.trackRuns = new Int32Array(nextCount * 2);
      this.trackRunScopes = new Uint8Array(nextCount * 2);
    }
    const runs = this.trackRuns;
    const scopes = this.trackRunScopes;
    for (let piece = 0; piece < nextCount; piece++) {
      runs[piece] = next[piece] ?? NO_RUN;
      const scope = delta.trackRunScopes[piece] ?? RUN_ALONE;
      if (scopes[piece] !== scope) {
        scopes[piece] = scope;
        changed[runs[piece] ?? piece] = 1;
      }
    }
    this.trackRunCount = nextCount;
    this.staleRuns(changed, size);
  }

  private replaceRunModels(delta: PlanDelta, changed: Uint8Array): void {
    const models = new Map(delta.trackRunModels);
    for (const [model, run] of this.runModels) if (models.get(model) !== run) changed[run] = 1;
    for (const [model, run] of models) if (this.runModels.get(model) !== run) changed[run] = 1;
    this.runModels = models;
    this.markRunsOfModels(delta, changed);
  }

  private noRunsChanged(size: number): Uint8Array {
    if (this.changedRuns.length < size) this.changedRuns = new Uint8Array(size * 2);
    return this.changedRuns.fill(0, 0, size);
  }

  private markRunsOfModels(delta: PlanDelta, changed: Uint8Array): boolean {
    let any = false;
    const mark = (segment: number | undefined, source: number | undefined): void => {
      const run = segment === TRACK_SEGMENT ? undefined : this.runModels.get(source ?? NO_ROW);
      if (run === undefined) return;
      changed[run] = 1;
      any = true;
    };
    for (let k = 0; k < delta.removalCount; k++) {
      mark(delta.removalSegment[k], delta.removalSource[k]);
    }
    for (let e = 0; e < delta.writeCount; e++) mark(delta.writeSegment[e], delta.writeSource[e]);
    return any;
  }

  private refreshRunsOfModels(delta: PlanDelta): void {
    const changed = this.noRunsChanged(this.trackRunCount);
    if (this.markRunsOfModels(delta, changed)) this.staleRuns(changed, this.trackRunCount);
  }

  private staleRuns(changed: Uint8Array, size: number): void {
    const known = this.runBodies;
    if (known) for (let run = 0; run < size; run++) if (changed[run] === 1) known.delete(run);
    const nextCount = this.trackRunCount;
    const rows = this.rows;
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      let stale = false;
      for (let row = state.flagged.first(); row !== NO_ROW; row = state.flagged.after(rows, row)) {
        const source = rows.source[row] ?? 0;
        if (rows.segment[row] !== TRACK_SEGMENT || source >= nextCount) continue;
        if (changed[this.trackRuns[source] ?? source] !== 1) continue;
        state.staleSeamRows.add(row);
        stale = true;
      }
      if (stale) state.seamVersion++;
    }
  }

  private recordBomSums(): void {
    const regions = this.regions;
    if (this.bomBefore.length < regions.length * BOM_SUMS) {
      this.bomBefore = new Float64Array(regions.length * BOM_SUMS * 2);
    }
    for (let r = 0; r < regions.length; r++) {
      const state = regions[r];
      this.bomBefore[r * BOM_SUMS] = state?.unmappedRebrickable ?? 0;
      this.bomBefore[r * BOM_SUMS + 1] = state?.unmappedBrickLink ?? 0;
    }
  }

  private bumpChangedBomSums(): void {
    const regions = this.regions;
    for (let r = 0; r < regions.length; r++) {
      const state = regions[r];
      if (!state) continue;
      if (
        this.bomBefore[r * BOM_SUMS] !== state.unmappedRebrickable ||
        this.bomBefore[r * BOM_SUMS + 1] !== state.unmappedBrickLink
      ) {
        state.issueVersion++;
      }
    }
  }

  setUnsupported(
    segment: number,
    itself: ReadonlySet<number>,
    carriedTrack: ReadonlySet<number>,
    unmeasured: ReadonlySet<number>,
    heldByUnheld: ReadonlySet<number> = NO_SOURCES,
  ): boolean {
    const known = this.unsupportedSources.get(segment);
    if (
      sameMembers(known?.itself ?? NO_SOURCES, itself) &&
      sameMembers(known?.carriedTrack ?? NO_SOURCES, carriedTrack) &&
      sameMembers(known?.unmeasured ?? NO_SOURCES, unmeasured) &&
      sameMembers(known?.heldByUnheld ?? NO_SOURCES, heldByUnheld)
    ) {
      return false;
    }
    this.unsupportedSources.set(segment, {
      itself: new Set(itself),
      carriedTrack: new Set(carriedTrack),
      unmeasured: new Set(unmeasured),
      heldByUnheld: new Set(heldByUnheld),
    });
    const rows = this.rows;
    const wanted = new Map<number, number>();
    for (const source of unmeasured) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, SUPPORT_UNMEASURED);
    }
    for (const source of carriedTrack) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, CARRIED_TRACK_NOT_HELD);
    }
    for (const source of heldByUnheld) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, HELD_BY_UNHELD);
    }
    for (const source of itself) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, NOT_HELD);
    }
    for (const row of this.unsupportedRows) {
      if (rows.segment[row] !== segment || wanted.has(row)) continue;
      this.reflag(row, HELD);
    }
    for (const [row, held] of wanted) {
      if (rows.unsupported[row] !== held) this.reflag(row, held);
    }
    this.version++;
    return true;
  }

  setLowClearance(
    segment: number,
    sources: ReadonlyMap<number, PlateHeights>,
    train: string,
  ): boolean {
    const rows = this.rows;
    const renamed = rows.clearanceTrain !== train;
    if (!renamed && sameHeights(this.lowClearanceSources.get(segment), sources)) return false;
    rows.clearanceTrain = train;
    this.lowClearanceSources.set(segment, new Map(sources));
    const wanted = new Map<number, PlateHeights>();
    for (const [source, heights] of sources) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, heights);
    }
    for (const row of this.lowClearanceRows) {
      if (rows.segment[row] === segment && !wanted.has(row)) this.rewriteClearance(row, null);
      else if (renamed && !wanted.has(row)) this.rewriteClearance(row, this.heightsOf(row));
    }
    for (const [row, heights] of wanted) {
      const same =
        rows.clearanceNeed[row] === heights.needPlates &&
        rows.clearanceHas[row] === heights.hasPlates;
      if (renamed || !same) this.rewriteClearance(row, heights);
    }
    this.version++;
    return true;
  }

  setTrainClearance(segment: number, sources: ReadonlyMap<number, TrainBlock>): boolean {
    const known = this.trainBlockSources.get(segment);
    if (known && known.size === sources.size) {
      let same = true;
      for (const [source, block] of sources) {
        if (!sameBlock(known.get(source) ?? null, block)) {
          same = false;
          break;
        }
      }
      if (same) return false;
    }
    this.trainBlockSources.set(segment, new Map(sources));
    const rows = this.rows;
    const wanted = new Map<number, TrainBlock>();
    for (const [source, block] of sources) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, block);
    }
    for (const row of this.trainBlockRows) {
      if (rows.segment[row] === segment && !wanted.has(row)) this.rewriteTrainBlock(row, null);
    }
    for (const [row, block] of wanted) {
      if (!sameBlock(rows.trainBlock[row] ?? null, block)) this.rewriteTrainBlock(row, block);
    }
    this.version++;
    return true;
  }

  setTrains(count: number): boolean {
    if (this.trains === count) return false;
    this.trains = count;
    this.version++;
    return true;
  }

  setTrackOverRoad(segment: number, sources: ReadonlySet<number>): boolean {
    if (sameMembers(this.trackOverRoad.get(segment) ?? NO_SOURCES, sources)) return false;
    this.trackOverRoad.set(segment, new Set(sources));
    this.version++;
    return true;
  }

  setCrossings(crossings: ReadonlyArray<PlanCrossing> | null): boolean {
    if (JSON.stringify(this.crossings) === JSON.stringify(crossings)) return false;
    this.crossings = crossings;
    this.crossingVersion++;
    this.version++;
    return true;
  }

  setTrainClearanceGap(gap: TrainClearanceGap | null): boolean {
    if (sameTrainClearanceGap(this.trainGap, gap)) return false;
    this.trainGap = gap;
    for (const state of this.regions) state.issueVersion++;
    this.version++;
    return true;
  }

  private rewriteTrainBlock(row: number, block: TrainBlock | null): void {
    if (block) this.trainBlockRows.add(row);
    else this.trainBlockRows.delete(row);
    const wasUnreadable = this.beginRewrite(row);
    this.rows.trainBlock[row] = block;
    this.endRewrite(row, wasUnreadable);
  }

  private heightsOf(row: number): PlateHeights {
    return {
      needPlates: this.rows.clearanceNeed[row] ?? NO_LOW_CLEARANCE,
      hasPlates: this.rows.clearanceHas[row] ?? NO_LOW_CLEARANCE,
    };
  }

  setRaisedTrack(segment: number, sources: ReadonlyMap<number, number>): boolean {
    if (sameCounts(this.raisedSources.get(segment), sources)) return false;
    this.raisedSources.set(segment, new Map(sources));
    const rows = this.rows;
    const wanted = new Map<number, number>();
    for (const [source, count] of sources) {
      const row = rows.find(segment, source);
      if (row !== NO_ROW) wanted.set(row, count);
    }
    for (const row of this.raisedRows) {
      if (rows.segment[row] === segment && !wanted.has(row)) this.rewriteRaised(row, 0);
    }
    for (const [row, count] of wanted) {
      if (rows.raisedPieces[row] !== count) this.rewriteRaised(row, count);
    }
    this.version++;
    return true;
  }

  private rewriteRaised(row: number, count: number): void {
    if (count > 0) this.raisedRows.add(row);
    else this.raisedRows.delete(row);
    const wasUnreadable = this.beginRewrite(row);
    this.rows.raisedPieces[row] = count;
    this.endRewrite(row, wasUnreadable);
  }

  private rewriteClearance(row: number, heights: PlateHeights | null): void {
    if (heights) this.lowClearanceRows.add(row);
    else this.lowClearanceRows.delete(row);
    const wasUnreadable = this.beginRewrite(row);
    this.rows.clearanceNeed[row] = heights?.needPlates ?? NO_LOW_CLEARANCE;
    this.rows.clearanceHas[row] = heights?.hasPlates ?? NO_LOW_CLEARANCE;
    this.endRewrite(row, wasUnreadable);
  }

  private unsupportedOf(segment: number, source: number): number {
    const sources = this.unsupportedSources.get(segment);
    if (!sources) return HELD;
    if (sources.itself.has(source)) return NOT_HELD;
    if (sources.heldByUnheld.has(source)) return HELD_BY_UNHELD;
    if (sources.carriedTrack.has(source)) return CARRIED_TRACK_NOT_HELD;
    return sources.unmeasured.has(source) ? SUPPORT_UNMEASURED : HELD;
  }

  private reflag(row: number, unsupported: number): void {
    if (unsupported === HELD) this.unsupportedRows.delete(row);
    else this.unsupportedRows.add(row);
    const wasUnreadable = this.beginRewrite(row);
    this.rows.unsupported[row] = unsupported;
    this.endRewrite(row, wasUnreadable);
  }

  addRegion(region: PlanRegion): void {
    const state = new RegionState(regionContext(region, this.kernel), this.capacity);
    this.regions.push(state);
    if (this.before.length < this.regions.length)
      this.before = new Uint32Array(this.before.length * 2);
    this.evaluateRegion(state);
    this.evaluateTrack(state);
    this.rebuildLists(state);
    state.issueVersion++;
    this.version++;
  }

  replaceRegion(index: number, region: PlanRegion): void {
    const state = this.state(index);
    this.withdrawRegion(state);
    this.withdrawTrack(state);
    state.ctx = regionContext(region, this.kernel);
    this.evaluateRegion(state);
    this.evaluateTrack(state);
    this.rebuildLists(state);
    state.issueVersion++;
    this.version++;
  }

  renameRegion(index: number, region: PlanRegion): void {
    const state = this.state(index);
    state.ctx = regionContext(region, this.kernel);
    state.issueVersion++;
    this.version++;
  }

  removeRegion(index: number): void {
    const state = this.state(index);
    this.withdrawRegion(state);
    this.withdrawTrack(state);
    this.regions.splice(index, 1);
    this.rebuildLists(null);
    this.version++;
  }

  private replaceTrackIssues(next: TrackIssueRows): void {
    const before = this.currentTrackIssues;
    if (before.sameAs(next)) return;
    const after = this.spareTrackIssues;
    after.copyFrom(next);
    if (this.trackRegionsIn.length < after.count) {
      this.trackRegionsIn = new Uint32Array(Math.max(after.count, this.trackRegionsIn.length * 2));
    }
    this.trackRegionsIn.fill(0, 0, Math.max(before.count, after.count));
    let shown = false;
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      const marks = state.ctx.marks.count;
      const loops = state.ctx.loops.count;
      state.nextTrackInside = roomUint8(state.nextTrackInside, after.count);
      state.nextMarkMatched = roomUint8(state.nextMarkMatched, marks);
      state.nextLoopMatched = roomUint8(state.nextLoopMatched, loops);
      const count = this.insideTrack(
        state.ctx,
        after,
        state.nextTrackInside,
        state.nextMarkMatched,
        state.nextLoopMatched,
      );
      if (this.trackSubsetChanged(state, before, after, count)) {
        state.issueVersion++;
        shown = true;
      } else if (
        !sameMatches(state.markMatched, state.nextMarkMatched, marks) ||
        !sameMatches(state.loopMatched, state.nextLoopMatched, loops)
      ) {
        state.issueVersion++;
      }
      const swap = state.trackInside;
      state.trackInside = state.nextTrackInside;
      state.nextTrackInside = swap;
      const swapMatched = state.markMatched;
      state.markMatched = state.nextMarkMatched;
      state.nextMarkMatched = swapMatched;
      const swapLoops = state.loopMatched;
      state.loopMatched = state.nextLoopMatched;
      state.nextLoopMatched = swapLoops;
      state.trackCount = count;
    }
    this.currentTrackIssues = after;
    this.spareTrackIssues = before;
    if (shown) this.trackIssuesChanged = true;
  }

  private trackSubsetChanged(
    state: RegionState,
    before: TrackIssueRows,
    after: TrackIssueRows,
    count: number,
  ): boolean {
    if (count !== state.trackCount) return true;
    let j = 0;
    for (let i = 0; i < before.count; i++) {
      if (state.trackInside[i] !== TRACK_LISTED) continue;
      while (j < after.count && state.nextTrackInside[j] !== TRACK_LISTED) j++;
      if (j === after.count || !before.sameIssue(i, after, j)) return true;
      j++;
    }
    return false;
  }

  private insideTrack(
    ctx: PlanRegionContext,
    track: TrackIssueRows,
    inside: Uint8Array,
    matched: Uint8Array,
    loopsMatched: Uint8Array,
  ): number {
    const { marks, loops } = ctx;
    matched.fill(0, 0, marks.count);
    loopsMatched.fill(0, 0, loops.count);
    let count = 0;
    for (let i = 0; i < track.count; i++) {
      let holds = false;
      const last = track.ownerStart[i + 1] ?? 0;
      for (let owner = track.ownerStart[i] ?? 0; owner < last && !holds; owner++) {
        holds = placementInside(ctx, track.ownerBox, owner * BOX_STRIDE);
      }
      const mark =
        holds && marks.count > 0 && endMarkable(track.kind[i])
          ? marks.find(track.x[i] ?? Number.NaN, track.z[i] ?? Number.NaN)
          : NO_MARK;
      if (mark !== NO_MARK) matched[mark] = 1;
      if (holds) this.trackRegionsIn[i] = (this.trackRegionsIn[i] ?? 0) + 1;
      inside[i] = !holds ? TRACK_OUTSIDE : mark === NO_MARK ? TRACK_LISTED : TRACK_ACCEPTED;
      if (inside[i] !== TRACK_LISTED) continue;
      const loop =
        loops.count > 0 && track.kind[i] === TRACK_REVERSING
          ? loops.find(loopPieces(track, i))
          : NO_LOOP;
      if (loop !== NO_LOOP) loopsMatched[loop] = 1;
      count++;
    }
    return count;
  }

  private evaluateTrack(state: RegionState): void {
    const track = this.currentTrackIssues;
    state.trackInside = roomUint8(state.trackInside, track.count);
    state.markMatched = roomUint8(state.markMatched, state.ctx.marks.count);
    state.loopMatched = roomUint8(state.loopMatched, state.ctx.loops.count);
    state.trackCount = this.insideTrack(
      state.ctx,
      track,
      state.trackInside,
      state.markMatched,
      state.loopMatched,
    );
  }

  private withdrawTrack(state: RegionState): void {
    const track = this.currentTrackIssues;
    for (let i = 0; i < track.count; i++) {
      if (state.trackInside[i] === TRACK_OUTSIDE) continue;
      state.trackInside[i] = TRACK_OUTSIDE;
      this.trackRegionsIn[i] = (this.trackRegionsIn[i] ?? 0) - 1;
    }
    state.markMatched.fill(0);
    state.loopMatched.fill(0);
    state.trackCount = 0;
  }

  private state(region: number): RegionState {
    const state = this.regions[region];
    if (!state) throw new Error(`no plan region at ${region}`);
    return state;
  }

  private fit(): void {
    const capacity = this.rows.capacity;
    if (capacity === this.capacity) return;
    this.regionsIn = grownUint32(this.regionsIn, capacity);
    this.flagged = grownUint32(this.flagged, capacity);
    this.rowWrites = grownUint32(this.rowWrites, capacity);
    this.flaggedRows.grow(capacity);
    for (let r = 0; r < this.regions.length; r++) this.regions[r]?.grow(capacity);
    this.capacity = capacity;
  }

  private clearRows(): void {
    this.rows.clear();
    this.unsupportedRows.clear();
    this.lowClearanceRows.clear();
    this.raisedRows.clear();
    this.trainBlockRows.clear();
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      state.insideCount = 0;
      state.rowIssueCount = 0;
      state.forgetWaits();
      state.clearSums();
      state.flagged.clear();
      state.issueVersion++;
    }
    if (this.flaggedRows.first() !== NO_ROW) this.flaggedMembershipChanged = true;
    this.flaggedRows.clear();
    this.sandboxCount = 0;
    this.planUnreadableCount = 0;
    this.refreshFirstUnreadable();
  }

  private copyRow(delta: PlanDelta, entry: number, row: number): void {
    this.noteWritten(row);
    const rows = this.rows;
    rows.write(
      row,
      delta.slot[entry] ?? 0,
      delta.ref[entry] ?? "",
      delta.labelKind[entry] ?? 0,
      delta.labelBase[entry] ?? "",
    );
    rows.chunkKey[row] = delta.chunkKey[entry] ?? 0;
    rows.labelA[row] = delta.labelA[entry] ?? 0;
    rows.labelB[row] = delta.labelB[entry] ?? 0;
    const from = entry * BOX_STRIDE;
    const to = row * BOX_STRIDE;
    for (let k = 0; k < BOX_STRIDE; k++) rows.box[to + k] = delta.box[from + k] ?? 0;
    rows.boxState[row] = delta.boxState[entry] ?? 0;
    rows.shape[row] = rows.shapes.intern(delta.shape[entry] ?? null);
    rows.outline[row] = delta.outline[entry] ?? null;
    rows.carried[row] = delta.carried[entry] ?? null;
    rows.meetings[row] = delta.meetings[entry] ?? NO_MEETINGS;
    rows.beside[row] = delta.beside[entry] ?? NOTHING_BESIDE;
    copyFacts(delta.facts, entry * FACT_STRIDE, rows.facts, row * FACT_STRIDE);
  }

  private addRow(delta: PlanDelta, entry: number): void {
    const segment = delta.writeSegment[entry] ?? 0;
    const source = delta.writeSource[entry] ?? 0;
    const row = this.rows.add(segment, source, delta.writeRank[entry] ?? source);
    this.fit();
    this.copyRow(delta, entry, row);
    this.scratch.deltaEntryOf(row, entry, this.rows.box);
    const held = this.unsupportedOf(segment, source);
    if (held !== HELD) {
      this.rows.unsupported[row] = held;
      this.unsupportedRows.add(row);
    }
    const raised = this.raisedSources.get(segment)?.get(source) ?? 0;
    if (raised > 0) {
      this.rows.raisedPieces[row] = raised;
      this.raisedRows.add(row);
    }
    const low = this.lowClearanceSources.get(segment)?.get(source);
    if (low) {
      this.rows.clearanceNeed[row] = low.needPlates;
      this.rows.clearanceHas[row] = low.hasPlates;
      this.lowClearanceRows.add(row);
    }
    const block = this.trainBlockSources.get(segment)?.get(source);
    if (block) {
      this.rows.trainBlock[row] = block;
      this.trainBlockRows.add(row);
    }
    this.regionsIn[row] = 0;
    this.flagged[row] = 0;
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      state.inside[row] = 0;
      state.issues[row] = 0;
    }
    if (this.rows.boxState[row] === BOX_PLAN_UNREADABLE) {
      this.planUnreadableCount++;
      this.refreshFirstUnreadable();
      return;
    }
    this.contribute(row);
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      if ((state.issues[row] ?? 0) > 0) state.flagged.link(this.rows, row);
    }
    if ((this.flagged[row] ?? 0) > 0) {
      this.flaggedRows.link(this.rows, row);
      this.flaggedMembershipChanged = true;
    }
  }

  private removeRow(row: number): void {
    this.noteWritten(row);
    this.lowClearanceRows.delete(row);
    this.trainBlockRows.delete(row);
    if (this.rows.boxState[row] === BOX_PLAN_UNREADABLE) {
      this.planUnreadableCount--;
      this.rows.remove(row);
      this.refreshFirstUnreadable();
      return;
    }
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      if ((state.issues[row] ?? 0) > 0) state.flagged.unlink(this.rows, row);
    }
    if ((this.flagged[row] ?? 0) > 0) {
      this.flaggedRows.unlink(this.rows, row);
      this.flaggedMembershipChanged = true;
    }
    this.withdraw(row);
    this.unsupportedRows.delete(row);
    this.raisedRows.delete(row);
    this.rows.remove(row);
  }

  private updateRow(delta: PlanDelta, entry: number): void {
    const row = this.rows.find(delta.writeSegment[entry] ?? 0, delta.writeSource[entry] ?? 0);
    if (row === NO_ROW) throw new Error("plan delta updates a row that isn't there");
    const wasUnreadable = this.beginRewrite(row);
    this.copyRow(delta, entry, row);
    this.scratch.deltaEntryOf(row, entry, this.rows.box);
    this.endRewrite(row, wasUnreadable);
  }

  private noteWritten(row: number): void {
    this.rowWrites[row] = (this.rowWrites[row] ?? 0) + 1;
  }

  private beginRewrite(row: number): boolean {
    this.noteWritten(row);
    const wasUnreadable = this.rows.boxState[row] === BOX_PLAN_UNREADABLE;
    for (let r = 0; r < this.regions.length; r++) {
      this.before[r] = this.regions[r]?.issues[row] ?? 0;
    }
    this.flaggedBefore = this.flagged[row] ?? 0;
    if (wasUnreadable) this.planUnreadableCount--;
    else this.withdraw(row);
    return wasUnreadable;
  }

  private endRewrite(row: number, wasUnreadable: boolean): void {
    const flaggedBefore = this.flaggedBefore;
    const isUnreadable = this.rows.boxState[row] === BOX_PLAN_UNREADABLE;
    if (isUnreadable) this.planUnreadableCount++;
    else this.contribute(row);
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      const was = this.before[r] ?? 0;
      const now = state.issues[row] ?? 0;
      if (was > 0 && now === 0) state.flagged.unlink(this.rows, row);
      else if (was === 0 && now > 0) state.flagged.link(this.rows, row);
      if (was > 0 || now > 0) state.issueVersion++;
    }
    const flaggedNow = this.flagged[row] ?? 0;
    if (flaggedBefore > 0 && flaggedNow === 0) {
      this.flaggedRows.unlink(this.rows, row);
      this.flaggedMembershipChanged = true;
    } else if (flaggedBefore === 0 && flaggedNow > 0) {
      this.flaggedRows.link(this.rows, row);
      this.flaggedMembershipChanged = true;
    } else if (flaggedBefore > 0) {
      this.flaggedBoxChanged = true;
    }
    if (wasUnreadable || isUnreadable) this.refreshFirstUnreadable();
  }

  private contribute(row: number): void {
    const box = this.rows.box;
    const at = row * BOX_STRIDE;
    let regionsIn = 0;
    let flagged = 0;
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      if (!placementInside(state.ctx, box, at)) continue;
      state.inside[row] = 1;
      state.insideCount++;
      state.addSums(this.rows, row, 1);
      regionsIn++;
      const asked = this.unanswered();
      const count = this.issueCountOf(state, row);
      if (this.writesWait || this.unanswered() !== asked) state.waitingRows.add(row);
      if (count === 0) continue;
      state.issues[row] = count;
      state.rowIssueCount += count;
      state.issueVersion++;
      flagged += count;
    }
    this.regionsIn[row] = regionsIn;
    this.flagged[row] = flagged;
    if (regionsIn === 0) this.sandboxCount++;
  }

  recountRuns(): boolean {
    let changed = false;
    for (let row = this.rows.first(); row !== NO_ROW; row = this.rows.after(row)) {
      if ((this.rows.carried[row] ?? null)?.runs == null) continue;
      const wasUnreadable = this.beginRewrite(row);
      this.endRewrite(row, wasUnreadable);
      changed = true;
    }
    if (changed) this.version++;
    return changed;
  }

  pendingRuns(region: number): number {
    const { inside, ctx } = this.state(region);
    let pending = 0;
    for (let row = this.rows.first(); row !== NO_ROW; row = this.rows.after(row)) {
      if (inside[row] !== 1) continue;
      const runs = (this.rows.carried[row] ?? null)?.runs as CarriedRuns | null | undefined;
      if (!runs) continue;
      if (runs.lookup === null || runs.lookup.verdict(runScene(ctx), []) === null) pending++;
    }
    return pending;
  }

  private issueCountOf(state: RegionState, row: number): number {
    const count = placementIssueCount(state.ctx, this.rows, row, this.scratch);
    if ((this.rows.carried[row] ?? null)?.runs == null) return count;
    const placement = placementOf(this.rows, row, null, RUN_ALONE, null, null);
    const issues: PlanIssue[] = [];
    placementIssues(state.ctx, placement, issues);
    const exact = issues.length;
    addRunIssues(state.ctx, placement, issues);
    return count + issues.length - exact;
  }

  private withdraw(row: number): void {
    for (let r = 0; r < this.regions.length; r++) {
      const state = this.state(r);
      state.waitingRows.delete(row);
      if (state.inside[row] === 1) {
        state.inside[row] = 0;
        state.insideCount--;
        state.addSums(this.rows, row, -1);
      }
      const count = state.issues[row] ?? 0;
      if (count > 0) {
        state.issues[row] = 0;
        state.rowIssueCount -= count;
        state.issueVersion++;
      }
    }
    if (this.regionsIn[row] === 0) this.sandboxCount--;
    this.regionsIn[row] = 0;
    this.flagged[row] = 0;
  }

  private evaluateRegion(state: RegionState): void {
    const rows = this.rows;
    const box = rows.box;
    try {
      const before = this.unanswered();
      this.scratch.prefetch(state.ctx, rows);
      state.everyRowWaits = this.unanswered() !== before;
      for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
        if (rows.boxState[row] === BOX_PLAN_UNREADABLE) continue;
        const at = row * BOX_STRIDE;
        if (!placementInside(state.ctx, box, at)) continue;
        state.inside[row] = 1;
        state.insideCount++;
        state.addSums(rows, row, 1);
        const regionsIn = this.regionsIn[row] ?? 0;
        if (regionsIn === 0) this.sandboxCount--;
        this.regionsIn[row] = regionsIn + 1;
        const asked = this.unanswered();
        const count = this.issueCountOf(state, row);
        if (this.unanswered() !== asked) state.waitingRows.add(row);
        if (count === 0) continue;
        state.issues[row] = count;
        state.rowIssueCount += count;
        this.flagged[row] = (this.flagged[row] ?? 0) + count;
      }
    } finally {
      this.scratch.dropPrefetch();
    }
  }

  private withdrawRegion(state: RegionState): void {
    const rows = this.rows;
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      if (rows.boxState[row] === BOX_PLAN_UNREADABLE) continue;
      if (state.inside[row] === 1) {
        state.inside[row] = 0;
        const regionsIn = (this.regionsIn[row] ?? 0) - 1;
        this.regionsIn[row] = regionsIn;
        if (regionsIn === 0) this.sandboxCount++;
      }
      const count = state.issues[row] ?? 0;
      if (count > 0) {
        state.issues[row] = 0;
        this.flagged[row] = (this.flagged[row] ?? 0) - count;
      }
    }
    state.insideCount = 0;
    state.rowIssueCount = 0;
    state.forgetWaits();
    state.clearSums();
  }

  private rebuildLists(state: RegionState | null): void {
    const rows = this.rows;
    state?.flagged.clear();
    this.flaggedRows.clear();
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      if (state && (state.issues[row] ?? 0) > 0) state.flagged.link(rows, row);
      if ((this.flagged[row] ?? 0) > 0) this.flaggedRows.link(rows, row);
    }
    this.flaggedMembershipChanged = true;
  }

  private refreshFirstUnreadable(): void {
    const previous = this.firstPlanUnreadable;
    let first = NO_ROW;
    if (this.planUnreadableCount > 0) {
      const rows = this.rows;
      for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
        if (rows.boxState[row] === BOX_PLAN_UNREADABLE) {
          first = row;
          break;
        }
      }
    }
    this.firstPlanUnreadable = first;
    if (first === NO_ROW && previous === NO_ROW) return;
    for (let r = 0; r < this.regions.length; r++) this.state(r).issueVersion++;
    if ((previous === NO_ROW) !== (first === NO_ROW)) this.uncheckedChanged = true;
  }
}
