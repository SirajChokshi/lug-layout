import type { Pose16 } from "@brr/math";
import {
  attachCoverage,
  CoverageEngineMissing,
  coverageKernelOf,
  type CoverageRemote,
  type RequiredTrackPlan,
} from "./kernel-cover.ts";
import {
  packTrackPlan,
  type TrackPlanStaging,
  NETWORK_POSE_WORDS,
  PLAN_ASK_MARKS,
  PLAN_ASK_TABLES,
  PLAN_ASK_FINDINGS,
  PLAN_ASK_PLACE,
  PLAN_ASK_REACH,
  PLAN_ASK_CURVE_SEAM,
  PLAN_ASK_RUN_MOVES,
  PLAN_TRACK_CROSSES_PLAN_EDGE,
  PLAN_ASK_SEAMS,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  PLAN_RECT_FLOATS,
  PLAN_TRACK_CROSSES_SEAM,
  PLAN_TRACK_MEETS_OR_OFF,
  PLAN_TRACK_OFF_TABLES,
  PLAN_TRACK_OVERHANGS,
  PLAN_MEETS_TABLE,
  type KernelPlanOutline,
  type KernelPlanRegion,
  writeNetworkPose,
  type LayoutKernel,
} from "./layout-kernel.ts";
import { engineBoundsMeetSeam, seamsMovedBack, type TableSeams } from "./plan/plan-table-edges.ts";
import type { PlanRows } from "./plan/plan-rows.ts";
import type { TrackOutline } from "./plan/track-outline.ts";

type PlanCoverage = KernelPlanRegion["coverage"];

const outlines: KernelPlanOutline[] = [];
const region = {
  room: { minX: -1e300, minZ: -1e300, maxX: 1e300, maxZ: 1e300 },
  walls: null as PlanCoverage | null,
  obstacleEdges: new Float64Array(0),
  coverage: { surfaceEdges: new Float64Array(0), reachLdu: 0 } as KernelPlanRegion["coverage"],
  seams: { edges: new Float64Array(0) as Float64Array<ArrayBufferLike> },
  reach: null as KernelPlanRegion["reach"],
};
const EMPTY = new Float64Array(0);
const NO_TABLES = { surfaceEdges: EMPTY, reachLdu: 0 };
const regions: KernelPlanRegion[] = [region];
interface TrackPlanEngine extends RequiredTrackPlan {
  curveOutlineCrossesSeam(): boolean;
}

class RemoteTrackPlan implements TrackPlanEngine {
  trackPlanWords: Uint32Array = new Uint32Array(64);
  trackPlanFloats: Float64Array = new Float64Array(64);
  trackPlanPieceWord = 0;
  trackPlanPieceFloat = 0;
  trackPlanTailWord = 0;
  trackPlanTailFloat = 0;
  private readonly staging: TrackPlanStaging;

  constructor(private readonly remote: CoverageRemote) {
    this.staging = {
      words: this.trackPlanWords,
      floats: this.trackPlanFloats,
      cursor: new Int32Array(4),
      pieceWord: 0,
      pieceFloat: 0,
      tailWord: 0,
      tailFloat: 0,
      wordCount: 0,
      floatCount: 0,
      reserve: (words, floats) => {
        const staging = this.staging;
        if (staging.words.length < words) staging.words = new Uint32Array(words * 2);
        if (staging.floats.length < floats) staging.floats = new Float64Array(floats * 2);
        staging.words.fill(0, 0, words);
        staging.floats.fill(0, 0, floats);
        this.trackPlanWords = staging.words;
        this.trackPlanFloats = staging.floats;
      },
    };
  }

  trackPlanOpen(
    givenOutlines: ReadonlyArray<KernelPlanOutline | undefined>,
    outlineCount: number,
    pieceCount: number,
    givenRegions: ReadonlyArray<KernelPlanRegion>,
    ask: number,
    extraWords = 0,
    extraFloats = 0,
  ): void {
    packTrackPlan(
      this.staging,
      givenOutlines,
      outlineCount,
      pieceCount,
      givenRegions,
      ask,
      extraWords,
      extraFloats,
    );
    this.trackPlanPieceWord = this.staging.pieceWord;
    this.trackPlanPieceFloat = this.staging.pieceFloat;
    this.trackPlanTailWord = this.staging.tailWord;
    this.trackPlanTailFloat = this.staging.tailFloat;
  }

  trackPlanRun(): Int32Array {
    return this.remote.trackPlan(
      this.trackPlanWords,
      this.staging.wordCount,
      this.trackPlanFloats,
      this.staging.floatCount,
    );
  }

  curveOutlineCrossesSeam(): boolean {
    this.trackPlanWords[3] = PLAN_ASK_CURVE_SEAM;
    return this.trackPlanRun()[0] === 1;
  }
}

const remotePlans = new WeakMap<CoverageRemote, RemoteTrackPlan>();

function trackPlanEngine(coverage: PlanCoverage): TrackPlanEngine {
  const holder = coverageKernelOf(coverage);
  const kernel: LayoutKernel | null = holder.kernel;
  if (kernel !== null) return kernel;
  const remote = holder.remote;
  if (remote === undefined || !remote.installed) throw new CoverageEngineMissing();
  let plan = remotePlans.get(remote);
  if (plan === undefined) {
    plan = new RemoteTrackPlan(remote);
    remotePlans.set(remote, plan);
  }
  return plan;
}

function regionOf(
  coverage: KernelPlanRegion["coverage"],
  seams: Float64Array,
  reach: KernelPlanRegion["reach"],
  walls: PlanCoverage | null = null,
): ReadonlyArray<KernelPlanRegion> {
  region.coverage = coverage;
  region.seams.edges = seams;
  region.reach = reach;
  region.walls = walls;
  return regions;
}

function runOutline(
  kernel: TrackPlanEngine,
  outline: TrackOutline,
  asked: ReadonlyArray<KernelPlanRegion>,
  ask: number,
  box: Float64Array | null = null,
): Int32Array {
  outlines[0] = outline.kernelOutline();
  kernel.trackPlanOpen(outlines, 1, 1, asked, ask);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  if (box !== null) {
    for (let k = 0; k < PLAN_PIECE_FLOATS; k++) {
      kernel.trackPlanFloats[kernel.trackPlanPieceFloat + k] = box[k] ?? Number.NaN;
    }
  }
  return kernel.trackPlanRun();
}

export function outlinePlanFindings(
  outline: TrackOutline,
  coverage: PlanCoverage,
  seams: Float64Array,
): number {
  const asked = regionOf(coverage, seams, null);
  const found = runOutline(trackPlanEngine(coverage), outline, asked, PLAN_ASK_FINDINGS);
  return (found[0] ?? 0) & PLAN_TRACK_MEETS_OR_OFF;
}

export function outlineCrossesWalls(outline: TrackOutline, walls: PlanCoverage): boolean {
  const asked = regionOf(NO_TABLES, EMPTY, null, walls);
  const found = runOutline(trackPlanEngine(walls), outline, asked, PLAN_ASK_FINDINGS);
  return ((found[0] ?? 0) & PLAN_TRACK_CROSSES_PLAN_EDGE) !== 0;
}

const carriedBounds = new Float64Array(6);

function carriedTrackCrossesSeam(
  trackAtOrigin: ReadonlyArray<TrackOutline>,
  coverage: PlanCoverage,
  { edges }: TableSeams,
  x: number,
  z: number,
): boolean {
  if (edges.length === 0) return false;
  const seams = seamsMovedBack(edges, x, z);
  for (let k = 0; k < trackAtOrigin.length; k++) {
    const outline = trackAtOrigin[k];
    if (outline === undefined) continue;
    carriedBounds[0] = outline.minX;
    carriedBounds[2] = outline.minZ;
    carriedBounds[3] = outline.maxX;
    carriedBounds[5] = outline.maxZ;
    if (!engineBoundsMeetSeam(seams, carriedBounds, 0)) continue;
    const found = outlinePlanFindings(outline, coverage, seams);
    if ((found & PLAN_TRACK_CROSSES_SEAM) !== 0) return true;
  }
  return false;
}

export function outlineSeamFindings(
  outline: TrackOutline,
  coverage: PlanCoverage,
  seams: Float64Array,
): Int32Array {
  const asked = regionOf(coverage, seams, null);
  return runOutline(trackPlanEngine(coverage), outline, asked, PLAN_ASK_SEAMS);
}

const rowOutlines: KernelPlanOutline[] = [];
const rowOutlineAt = new Map<TrackOutline["edges"], number>();
const NO_SEAM_FINDINGS = new Int32Array(0);

function samePoses(a: ReadonlyArray<Pose16>, b: ReadonlyArray<Pose16>): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((pose, k) => {
        const other = b[k];
        return (
          other !== undefined &&
          pose.heading === other.heading &&
          pose.position.every((coefficient, power) => coefficient === other.position[power])
        );
      }))
  );
}

function rowOutlineIndex(outline: TrackOutline): number {
  const known = rowOutlineAt.get(outline.edges);
  const shared = known === undefined ? undefined : rowOutlines[known];
  if (known !== undefined && shared !== undefined && samePoses(shared.ends, outline.ends)) {
    return known;
  }
  const index = rowOutlines.push(outline.kernelOutline()) - 1;
  rowOutlineAt.set(outline.edges, index);
  return index;
}

function openRun(
  kernel: TrackPlanEngine,
  row: ReadonlyArray<TrackOutline>,
  asked: ReadonlyArray<KernelPlanRegion>,
  ask: number,
  extraWords = 0,
  extraFloats = 0,
): void {
  rowOutlines.length = 0;
  rowOutlineAt.clear();
  const indexes = row.map(rowOutlineIndex);
  kernel.trackPlanOpen(
    rowOutlines,
    rowOutlines.length,
    row.length,
    asked,
    ask,
    extraWords,
    extraFloats,
  );
  row.forEach((outline, i) => {
    const wordAt = kernel.trackPlanPieceWord + i * PLAN_PIECE_WORDS;
    outline.writeKernelPiece(
      kernel.trackPlanWords,
      wordAt,
      kernel.trackPlanFloats,
      kernel.trackPlanPieceFloat + i * PLAN_PIECE_FLOATS,
    );
    kernel.trackPlanWords[wordAt] = indexes[i] ?? 0;
  });
}

function runOutlines(
  kernel: TrackPlanEngine,
  row: ReadonlyArray<TrackOutline>,
  asked: ReadonlyArray<KernelPlanRegion>,
  ask: number,
): Int32Array {
  openRun(kernel, row, asked, ask);
  return kernel.trackPlanRun();
}

interface MovedCoverage {
  readonly surfaceEdges: Float64Array;
  reachLdu: number;
}

const coveragesMovedBack = new WeakMap<Float64Array, MovedCoverage>();

function coverageMovedBack(coverage: PlanCoverage, x: number, z: number): PlanCoverage {
  const { surfaceEdges, reachLdu } = coverage;
  const moved = coveragesMovedBack.get(surfaceEdges) ?? {
    surfaceEdges: new Float64Array(surfaceEdges.length),
    reachLdu,
  };
  coveragesMovedBack.set(surfaceEdges, moved);
  moved.reachLdu = reachLdu;
  for (let k = 0; k < surfaceEdges.length; k++) {
    moved.surfaceEdges[k] = (surfaceEdges[k] ?? Number.NaN) - (k % 2 === 0 ? x : z);
  }
  return moved;
}

const OFF_EVERY_TABLE = PLAN_TRACK_OVERHANGS | PLAN_TRACK_OFF_TABLES;
const nearTableEdges: TrackOutline[] = [];

function findingsByBounds(
  outline: TrackOutline,
  { surfaceEdges, reachLdu }: PlanCoverage,
  x: number,
  z: number,
): number {
  const minX = outline.minX + x;
  const maxX = outline.maxX + x;
  const minZ = outline.minZ + z;
  const maxZ = outline.maxZ + z;
  let found = OFF_EVERY_TABLE;
  for (let k = 0; k < surfaceEdges.length; k += PLAN_RECT_FLOATS) {
    const left = surfaceEdges[k] ?? Number.NaN;
    const back = surfaceEdges[k + 1] ?? Number.NaN;
    const right = surfaceEdges[k + 2] ?? Number.NaN;
    const front = surfaceEdges[k + 3] ?? Number.NaN;
    if (minX >= left && maxX <= right && minZ >= back && maxZ <= front) return PLAN_MEETS_TABLE;
    const pastX = minX > right + reachLdu || maxX < left - reachLdu;
    const pastZ = minZ > front + reachLdu || maxZ < back - reachLdu;
    if (!pastX && !pastZ) found = 0;
  }
  return found;
}

function carriedTrackOffTables(
  trackAtOrigin: ReadonlyArray<TrackOutline>,
  coverage: PlanCoverage,
  x: number,
  z: number,
): number {
  let seen = 0;
  nearTableEdges.length = 0;
  for (let k = 0; k < trackAtOrigin.length; k++) {
    const outline = trackAtOrigin[k];
    if (outline === undefined) continue;
    const found = findingsByBounds(outline, coverage, x, z);
    if (found === 0) nearTableEdges.push(outline);
    seen |= found;
  }
  const settled = (seen & PLAN_TRACK_OVERHANGS) !== 0 && (seen & PLAN_MEETS_TABLE) !== 0;
  if (!settled && nearTableEdges.length > 0) {
    const asked = regionOf(coverageMovedBack(coverage, x, z), EMPTY, null);
    const found = runOutlines(trackPlanEngine(coverage), nearTableEdges, asked, PLAN_ASK_FINDINGS);
    if (found.length < nearTableEdges.length) return 0;
    for (let k = 0; k < nearTableEdges.length; k++) seen |= found[k] ?? 0;
  }
  if ((seen & OFF_EVERY_TABLE) === 0) return 0;
  return (seen & PLAN_MEETS_TABLE) === 0 ? PLAN_TRACK_OFF_TABLES : PLAN_TRACK_OVERHANGS;
}

export interface HeldTrackFacts {
  offTables: boolean;
  overhangShownMm: number;
  trackOverhang: boolean;
  seam: boolean;
}

export function recordHeldTrack(
  trackAtOrigin: ReadonlyArray<TrackOutline>,
  { coverage, seams }: { readonly coverage: PlanCoverage; readonly seams: TableSeams },
  x: number,
  z: number,
  hasBody: boolean,
  measured: boolean,
  out: HeldTrackFacts,
): void {
  if (measured && !out.offTables && out.overhangShownMm === 0) {
    const found = carriedTrackOffTables(trackAtOrigin, coverage, x, z);
    if (found === PLAN_TRACK_OFF_TABLES && !hasBody) out.offTables = true;
    else if (found !== 0) out.trackOverhang = true;
  }
  if (!out.seam) out.seam = carriedTrackCrossesSeam(trackAtOrigin, coverage, seams, x, z);
}

export function outlinesSeamFindings(
  row: ReadonlyArray<TrackOutline>,
  coverage: PlanCoverage,
  seams: Float64Array,
): Int32Array {
  if (row.length === 0 || seams.length === 0) return NO_SEAM_FINDINGS;
  const asked = regionOf(coverage, seams, null);
  return runOutlines(trackPlanEngine(coverage), row, asked, PLAN_ASK_SEAMS);
}

export interface Footprints {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly footings: ReadonlyArray<Float64Array>;
}

export function bodyMoveFindings(
  body: Footprints,
  coverage: PlanCoverage,
  { edges, slackLdu }: TableSeams,
  axis: number,
  moves: ReadonlyArray<number>,
  nearestOnly: boolean,
): Int32Array {
  if (moves.length === 0) return NO_SEAM_FINDINGS;
  const { footings } = body;
  const footingFloats = footings.reduce((floats, footing) => floats + footing.length, 0);
  const kernel = trackPlanEngine(coverage);
  openRun(
    kernel,
    body.outlines,
    regionOf(coverage, edges, null),
    PLAN_ASK_RUN_MOVES,
    2 + footings.length,
    1 + footingFloats + moves.length,
  );
  const words = kernel.trackPlanWords;
  const floats = kernel.trackPlanFloats;
  let wordAt = kernel.trackPlanTailWord;
  let floatAt = kernel.trackPlanTailFloat;
  words[wordAt++] = axis;
  words[wordAt++] = nearestOnly ? 1 : 0;
  floats[floatAt++] = slackLdu;
  for (const footing of footings) {
    words[wordAt++] = footing.length / 4;
    floats.set(footing, floatAt);
    floatAt += footing.length;
  }
  floats.set(moves, floatAt);
  return kernel.trackPlanRun().slice(0, moves.length);
}

const oneSeam = new Float64Array(5);

export function curveOutlineCrossesSeam(
  coverage: PlanCoverage,
  seams: Float64Array,
  seam: number,
  row: ReadonlyArray<TrackOutline>,
): boolean {
  for (let k = 0; k < 5; k++) oneSeam[k] = seams[seam + k] ?? Number.NaN;
  const kernel = trackPlanEngine(coverage);
  openRun(kernel, row, regionOf(coverage, oneSeam, null), PLAN_ASK_SEAMS);
  return kernel.curveOutlineCrossesSeam();
}

export function outlineOutOfReach(
  coverage: PlanCoverage,
  reach: NonNullable<KernelPlanRegion["reach"]>,
  outline: TrackOutline,
  box: Float64Array,
): boolean {
  const asked = regionOf(coverage, EMPTY, reach);
  const kernel = trackPlanEngine(coverage);
  return (runOutline(kernel, outline, asked, PLAN_ASK_REACH, box)[0] ?? 0) !== 0;
}

export function rectsOutOfReach(
  coverage: PlanCoverage,
  reach: NonNullable<KernelPlanRegion["reach"]>,
  rects: Float64Array,
  count: number,
): boolean {
  if (count === 0) return false;
  const kernel = trackPlanEngine(coverage);
  kernel.trackPlanOpen(outlines, 0, count, regionOf(coverage, EMPTY, reach), PLAN_ASK_REACH);
  const words = kernel.trackPlanWords;
  const floats = kernel.trackPlanFloats;
  let wordAt = kernel.trackPlanPieceWord;
  let floatAt = kernel.trackPlanPieceFloat;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < PLAN_PIECE_WORDS; k++) words[wordAt + k] = 0;
    for (let k = 0; k < PLAN_PIECE_FLOATS; k++)
      floats[floatAt + k] = rects[i * 4 + k] ?? Number.NaN;
    wordAt += PLAN_PIECE_WORDS;
    floatAt += PLAN_PIECE_FLOATS;
  }
  const found = kernel.trackPlanRun();
  for (let i = 0; i < count; i++) if ((found[i] ?? 0) !== 0) return true;
  return false;
}

const ON_TABLE = 1;
const OVER_OBSTACLE = 2;
const NO_EDGES = new Float64Array(0);
const placeTable = new Float64Array(4);
const tableCoverage = { surfaceEdges: placeTable, reachLdu: 0 };
const obstacleCoverage = { surfaceEdges: NO_EDGES, reachLdu: 0 };
const placeRegion = {
  room: { minX: -1e300, minZ: -1e300, maxX: 1e300, maxZ: 1e300 },
  walls: null,
  obstacleEdges: NO_EDGES,
  coverage: tableCoverage as KernelPlanRegion["coverage"],
  seams: { edges: NO_EDGES as Float64Array<ArrayBufferLike> },
  reach: null as KernelPlanRegion["reach"],
};
const placeRegions: ReadonlyArray<KernelPlanRegion> = [placeRegion];

function outlinePlace(
  engine: PlanCoverage,
  outline: TrackOutline,
  rect: Float64Array,
  at: number,
  asTable: boolean,
): number {
  for (let k = 0; k < 4; k++) placeTable[k] = rect[at + k] ?? Number.NaN;
  placeRegion.coverage = asTable ? tableCoverage : obstacleCoverage;
  placeRegion.obstacleEdges = asTable ? NO_EDGES : placeTable;
  return runOutline(trackPlanEngine(engine), outline, placeRegions, PLAN_ASK_PLACE)[0] ?? 0;
}

export function outlineLiesOn(
  engine: PlanCoverage,
  outline: TrackOutline,
  table: Float64Array,
  at = 0,
): boolean {
  return (outlinePlace(engine, outline, table, at, true) & ON_TABLE) !== 0;
}

export function outlineMeetsObstacle(
  engine: PlanCoverage,
  outline: TrackOutline,
  obstacles: Float64Array,
  at: number,
): boolean {
  return (outlinePlace(engine, outline, obstacles, at, false) & OVER_OBSTACLE) !== 0;
}

const NO_FLOATS = new Float64Array(0);

export function rowsOnTables(
  coverage: PlanCoverage,
  rows: PlanRows,
  asked: ReadonlyArray<number>,
  overhangLdu: number,
  carrying: boolean,
): ReadonlyArray<ReadonlyArray<number>> {
  if (asked.length === 0) return [];
  const holder = coverageKernelOf(coverage);
  const kernel: RequiredTrackPlan | null =
    holder.kernel ?? (holder.remote?.installed ? (holder.remote.trackEngine ?? null) : null);
  if (kernel === null) throw new CoverageEngineMissing();
  const batchOutlines: KernelPlanOutline[] = [];
  const outlineIndex = new Map<TrackOutline, number>();
  const batchPieces: TrackOutline[] = [];
  const tailWords: number[] = [carrying ? 1 : 0, asked.length];
  const tailFloats: number[] = [];
  for (const row of asked) {
    const footing = rows.shapeOf(row)?.footing ?? NO_FLOATS;
    const laid = rows.outline[row] ?? null;
    const carried = rows.carried[row] ?? null;
    const tracks = laid === null ? (carried?.outlines ?? []) : [laid];
    const start = batchPieces.length;
    for (const track of tracks) {
      if (!outlineIndex.has(track)) {
        outlineIndex.set(track, batchOutlines.length);
        batchOutlines.push(track.kernelOutline());
      }
      batchPieces.push(track);
    }
    const body = carried === null ? rows.box : carried.bodyBox;
    const bodyAt = carried === null ? row * 6 : 0;
    tailWords.push(
      footing.length / 4,
      laid !== null ? 1 : carried === null ? 0 : body === null ? 2 : 3,
      start,
      batchPieces.length,
    );
    tailFloats.push(rows.labelA[row] ?? Number.NaN, rows.labelB[row] ?? Number.NaN);
    for (let k = 0; k < footing.length; k++) tailFloats.push(footing[k] ?? Number.NaN);
    for (let k = 0; k < 6; k++) tailFloats.push(body?.[bodyAt + k] ?? Number.NaN);
  }
  const askedRegion = regionOf(
    attachCoverage(
      { surfaceEdges: coverage.surfaceEdges, reachLdu: overhangLdu },
      coverageKernelOf(coverage),
    ),
    EMPTY,
    null,
  );
  kernel.trackPlanOpen(
    batchOutlines,
    batchOutlines.length,
    batchPieces.length,
    askedRegion,
    PLAN_ASK_TABLES,
    tailWords.length,
    tailFloats.length,
  );
  batchPieces.forEach((track, i) => {
    const wordAt = kernel.trackPlanPieceWord + i * PLAN_PIECE_WORDS;
    track.writeKernelPiece(
      kernel.trackPlanWords,
      wordAt,
      kernel.trackPlanFloats,
      kernel.trackPlanPieceFloat + i * PLAN_PIECE_FLOATS,
    );
    kernel.trackPlanWords[wordAt] = outlineIndex.get(track) ?? 0;
  });
  kernel.trackPlanWords.set(tailWords, kernel.trackPlanTailWord);
  kernel.trackPlanFloats.set(tailFloats, kernel.trackPlanTailFloat);
  const found = kernel.trackPlanRun();
  let at = 0;
  return asked.map(() => {
    const count = found[at++] ?? 0;
    const tables = Array.from(found.subarray(at, at + count));
    at += count;
    return tables;
  });
}

export interface KernelEndPiece {
  readonly pose: Pose16;
  readonly connectors: ReadonlyArray<Pose16>;
  readonly frameX: number;
  readonly frameZ: number;
  readonly moving: boolean;
}

export function movedTrackMarks(
  kernel: RequiredTrackPlan,
  marks: ReadonlyArray<{ readonly x: number; readonly z: number }>,
  dx: number,
  dz: number,
  pieces: ReadonlyArray<KernelEndPiece>,
): ReadonlyArray<{ readonly x: number; readonly z: number } | null> {
  if (marks.length === 0) return [];
  const wordCount = pieces.reduce(
    (count, piece) => count + 2 + (1 + piece.connectors.length) * NETWORK_POSE_WORDS,
    1,
  );
  const floatCount = 3 + marks.length * 2 + pieces.length * 2;
  kernel.trackPlanOpen([], 0, 0, [], PLAN_ASK_MARKS, wordCount, floatCount);
  const words = kernel.trackPlanWords;
  const floats = kernel.trackPlanFloats;
  let w = kernel.trackPlanTailWord;
  let f = kernel.trackPlanTailFloat;
  words[w++] = pieces.length;
  floats[f++] = dx;
  floats[f++] = dz;
  floats[f++] = marks.length;
  for (const mark of marks) {
    floats[f++] = mark.x;
    floats[f++] = mark.z;
  }
  for (const piece of pieces) {
    words[w++] = piece.moving ? 1 : 0;
    words[w++] = piece.connectors.length;
    writeNetworkPose(words, w, piece.pose);
    w += NETWORK_POSE_WORDS;
    for (const connector of piece.connectors) {
      writeNetworkPose(words, w, connector);
      w += NETWORK_POSE_WORDS;
    }
    floats[f++] = piece.frameX;
    floats[f++] = piece.frameZ;
  }
  const found = kernel.trackPlanRun();
  const view = new DataView(new ArrayBuffer(8));
  const read = (at: number): number => {
    view.setInt32(0, found[at] ?? 0, true);
    view.setInt32(4, found[at + 1] ?? 0, true);
    return view.getFloat64(0, true);
  };
  return marks.map((_, i) =>
    found[i * 5] === 1 ? { x: read(i * 5 + 1), z: read(i * 5 + 3) } : null,
  );
}
