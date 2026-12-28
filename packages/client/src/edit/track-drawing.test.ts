import {
  closureKernelOf,
  installTestLayoutKernel,
  layoutConfig,
  layoutLinkForTests,
  layoutVolumesOn,
  testRoads,
  trackKernelFor,
} from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IPartBundleLoader,
  type PartAsset,
  type PartBundle,
} from "@brr/catalog";
import {
  CLEAR_QUERY_WORDS,
  CLOSURE_BUDGET,
  ConnectorTable,
  EditHistory,
  KernelClearClosure,
  KitOutlines,
  LayoutKernel,
  LayerTable,
  PlanDelta,
  NO_OBSTACLE,
  NO_STUD,
  TRACK_OPEN_END,
  TRACK_SIDING_END,
  TRACK_UNJOINED_ENDS,
  TrackGraph,
  WORLD_TRACK_FRAME,
  World,
  levelCrossings,
  layMoves,
  runMoves,
  solveClosure,
  TrackClearance,
  beginClosure,
  SnapShapes,
  type ClosureSite,
  type ResumableClearClosure,
  type TrackSegment,
  type TurnSign,
} from "@brr/domain";
import {
  HALF_TURN_16,
  addZeta16,
  attachPose16,
  lduFromMm,
  PLATE_LDU,
  POSE16_IDENTITY,
  pose16,
  STUD_LDU,
  zeta16,
  zeta16Direction,
  zeta16ToStuds,
  rotateZeta16,
  type Pose16,
} from "@brr/math";
import type { TrackShape } from "@brr/schema/bundle";
import {
  INSTANCE_MATRIX_FLOATS,
  SCENE_BACKEND,
  STUD_OF_UNOWNED_PART,
  type WorldBox,
} from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { writeFullRebuild, writeTrackChange, writeTrackLay } from "../plan/plan-producer.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { PLAN_SERVICE, SNAP_SHAPES } from "../tokens.ts";
import {
  builtBundleFetcher,
  fixtureModel,
  fixtureModelChecks,
} from "./fixture-model.test-support.ts";
import { linePoints, studPose, type StudPoint } from "./stroke-corpus.test-support.ts";
import { partPlaceable, type Placeable } from "./placeable.ts";
import { PlacedChunks, type PlacedModel } from "./placed-chunks.ts";
import { NO_HELD_TRACK } from "../connect/held-track-turn.ts";
import {
  heldPieces,
  latticeFrame,
  modelTrackEnds,
  type FramedTrackPiece,
  type ModelTrackEnds,
  type TrackInstances,
} from "../connect/model-track-ends.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import {
  TrackDrawing,
  type ClosureState,
  type LoopClosureView,
  type SolidRects,
  type StudSeatProbe,
  type StudTakeProbe,
  type TrackBlock,
  type TrackCarrier,
  type TrackDragView,
  type TrackEndView,
  type TrackFootprint,
  type SnapJoint,
  type TrackRefusal,
  type TrackRouteView,
} from "./track-drawing.ts";
import { LoopCloser } from "./loop-closer.ts";
import { carrierAtOrigin } from "./track-carrier.test-support.ts";
import {
  EVERY_MODEL,
  NO_TRACK_OBSTACLES,
  cellKey,
  seatsPending,
  studSeats,
  trackObstacles,
  withStanding,
  type ModelReach,
  type StandingOutline,
  type TrackObstacles,
  type TrackPartsOf,
} from "./track-obstacles.ts";
import type { ExtensionTurn } from "./track-extension.ts";
import {
  TrackBands,
  type BandPieces,
  type SupportBand,
  type SupportBandAt,
} from "./track-bands.ts";
import { DragField } from "./track-drag.ts";
import { FRAME_CLOSURE_WORK, FieldClosures } from "./field-closures.ts";
import { heightText } from "./size-labels.ts";
import {
  TrackSupport,
  surfaceStudsOf,
  undersideOf,
  type TrackStuds,
  type TrackUnderside,
} from "./track-support.ts";
import { RecordingPlanScene } from "./plan-scene.test-support.ts";
import { LayoutTrackEngine } from "../layout/layout-link.ts";
import { TRACK_REASON } from "./track-reasons.ts";
import { searchingClosures, settledClosures } from "./closure-search.test-support.ts";
import { lcg as seeded } from "../plan/plan-sync.test-support.ts";

const link = await layoutLinkForTests();
const onKernel = await trackKernelFor();
const workerClosures = closureKernelOf(onKernel[1]);
const settledSearch = settledClosures(workerClosures);
const settledNow = () => settledSearch;

const NO_TRACK_PARTS = (): ReadonlySet<number> => new Set();
const MM_PER_LDU = 1 / lduFromMm(1);
const SHRINK_MM = 2;
const RENDER_FLOAT_LDU = 1e-3;
const SWEEP_TIMEOUT_MS = 60_000;
const CLOSURE_SEARCH_TIMEOUT_MS = 30_000;

interface Extent {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

function emptyExtent(): Extent {
  return {
    minX: Number.POSITIVE_INFINITY,
    minZ: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxZ: Number.NEGATIVE_INFINITY,
  };
}

function grow(extent: Extent, x: number, z: number): void {
  extent.minX = Math.min(extent.minX, x);
  extent.maxX = Math.max(extent.maxX, x);
  extent.minZ = Math.min(extent.minZ, z);
  extent.maxZ = Math.max(extent.maxZ, z);
}

function commitDrag(layout: TrackDrawing) {
  const outcome = layout.endDrag();
  layout.applyTrack(outcome.change);
  return {
    laid: outcome.change.lay.length,
    joined: outcome.goal !== null && layout.joinsAt(outcome.goal),
    refusal: outcome.refusal,
    blocked: outcome.blocked,
    withheld: outcome.withheld,
  };
}

function layPiece(layout: TrackDrawing, catalogIndex: number, placement: Pose16): void {
  layout.applyTrack(
    layout.arrangementChange(layout.arrangementOfPiece(catalogIndex), placement, 0),
  );
}

const container = new Container();
let drawing: TrackDrawing;
let footprints: ReadonlyArray<TrackFootprint>;
let rendered: Extent;
let ovalStrokes: ReadonlyArray<DrawnStroke>;

interface DrawnStroke {
  readonly points: ReadonlyArray<StudPoint>;
  readonly view: TrackDragView | null;
  readonly ghost: ReturnType<TrackDrawing["ghost"]>;
  readonly commit: ReturnType<typeof commitDrag>;
  readonly laid: ReadonlyArray<TrackRouteView>;
}

const POINT_SPACING_STUDS = 1;
const HAND_WOBBLE_STUDS = 1.5;
const HAND_WAVELENGTHS_STUDS = [23, 61] as const;

function arcPoints(centre: StudPoint, radius: number, fromDeg: number, toDeg: number): StudPoint[] {
  const sweep = ((toDeg - fromDeg) * Math.PI) / 180;
  const steps = Math.max(1, Math.ceil((Math.abs(sweep) * radius) / POINT_SPACING_STUDS));
  return Array.from({ length: steps + 1 }, (_v, i): StudPoint => {
    const angle = (fromDeg * Math.PI) / 180 + (sweep * i) / steps;
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
  });
}

function chained(...parts: ReadonlyArray<ReadonlyArray<StudPoint>>): StudPoint[] {
  return parts.flatMap((part, i) => (i === 0 ? part : part.slice(1)));
}

function byHand(points: ReadonlyArray<StudPoint>, phase: number): StudPoint[] {
  let travelled = 0;
  const arcs = points.map((point, i) => {
    const previous = points[i - 1];
    if (previous) travelled += Math.hypot(point[0] - previous[0], point[1] - previous[1]);
    return travelled;
  });
  return points.map((point, i): StudPoint => {
    const previous = points[Math.max(0, i - 1)] ?? point;
    const next = points[Math.min(points.length - 1, i + 1)] ?? point;
    const length = Math.hypot(next[0] - previous[0], next[1] - previous[1]) || 1;
    const s = arcs[i] ?? 0;
    const taper = Math.min(1, s / 8, (travelled - s) / 8);
    const offset =
      HAND_WOBBLE_STUDS *
      taper *
      HAND_WAVELENGTHS_STUDS.reduce(
        (sum, wavelength) => sum + Math.sin((2 * Math.PI * s) / wavelength + phase) / 2,
        0,
      );
    const nx = -(next[1] - previous[1]) / length;
    const nz = (next[0] - previous[0]) / length;
    return [point[0] + offset * nx, point[1] + offset * nz];
  });
}

function drawStroke(layout: TrackDrawing, points: ReadonlyArray<StudPoint>): DrawnStroke {
  const [first, ...rest] = points;
  if (!first) throw new Error("a stroke has at least one point");
  const before = layout.routes().length;
  layout.beginDrag(
    first[0] * STUD_LDU,
    first[1] * STUD_LDU,
    Math.round(first[0]) * STUD_LDU,
    Math.round(first[1]) * STUD_LDU,
  );
  for (const [x, z] of rest) layout.moveDrag(x * STUD_LDU, z * STUD_LDU);
  const view = layout.dragView();
  const ghost = layout.ghost();
  const commit = commitDrag(layout);
  return { points, view, ghost, commit, laid: layout.routes().slice(before) };
}

function distanceToStroke(
  points: ReadonlyArray<StudPoint>,
  xStuds: number,
  zStuds: number,
): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1] ?? [0, 0];
    const [bx, bz] = points[i] ?? [0, 0];
    const length2 = (bx - ax) ** 2 + (bz - az) ** 2;
    const t =
      length2 === 0
        ? 0
        : Math.min(
            1,
            Math.max(0, ((xStuds - ax) * (bx - ax) + (zStuds - az) * (bz - az)) / length2),
          );
    best = Math.min(best, Math.hypot(xStuds - (ax + t * (bx - ax)), zStuds - (az + t * (bz - az))));
  }
  return best;
}

function runEnd(laid: ReadonlyArray<TrackRouteView>): TrackEndView | null {
  const last = laid.at(-1);
  if (!last) return null;
  const previous = laid.at(-2);
  if (!previous) return last.to;
  const joinsPrevious = (end: TrackEndView) =>
    sameEnd(end, previous.from) || sameEnd(end, previous.to);
  return joinsPrevious(last.from) ? last.to : last.from;
}

function furthestFromStroke(stroke: DrawnStroke): number {
  const free = runEnd(stroke.laid);
  let worst = 0;
  for (const route of stroke.laid) {
    for (const end of [route.from, route.to]) {
      if (free && end === free) continue;
      const away = distanceToStroke(stroke.points, end.xLdu / STUD_LDU, end.zLdu / STUD_LDU);
      worst = Math.max(worst, away);
    }
  }
  return worst;
}

function openEndNearest(layout: TrackDrawing, [x, z]: StudPoint): StudPoint {
  const end = layout
    .openEnds()
    .reduce<TrackEndView | null>(
      (best, e) =>
        best &&
        Math.hypot(best.xLdu / STUD_LDU - x, best.zLdu / STUD_LDU - z) <=
          Math.hypot(e.xLdu / STUD_LDU - x, e.zLdu / STUD_LDU - z)
          ? best
          : e,
      null,
    );
  if (!end) throw new Error("the layout has no open end");
  return [end.xLdu / STUD_LDU, end.zLdu / STUD_LDU];
}

function handDrawnOval(layout: TrackDrawing, at: StudPoint): ReadonlyArray<DrawnStroke> {
  const [x, z] = at;
  const out = drawStroke(
    layout,
    byHand(
      chained(
        linePoints([x, z], [x + 64, z]),
        arcPoints([x + 64, z + 40], 40, -90, 90),
        linePoints([x + 64, z + 80], [x, z + 80]),
      ),
      0.4,
    ),
  );
  const from = openEndNearest(layout, [x, z + 80]);
  const back = drawStroke(
    layout,
    byHand(chained([from], arcPoints([x, z + 40], 40, 90, 270), [[x, z]]), 1.9),
  );
  return [out, back];
}

beforeAll(async () => {
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  await installTestLayoutKernel(container);
  const bundle = await trackBundle();
  drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  ovalStrokes = handDrawnOval(drawing, [180, 190]);
  footprints = Array.from({ length: drawing.pieceCount }, (_, p) => drawing.footprintAt(p));
  rendered = emptyExtent();
  for (const key of new Set(footprints.map((f) => f.key.chunkKey))) {
    const chunk = drawing.chunkInstances(key, LayerTable.base);
    if (!chunk) continue;
    for (let i = 0; i < chunk.count; i++) {
      const positions = bundle.parts[chunk.partIndex[i] ?? 0]?.mesh.positions ?? new Float32Array();
      const m = chunk.matrices.subarray(i * INSTANCE_MATRIX_FLOATS);
      for (let v = 0; v < positions.length; v += 3) {
        const px = positions[v] ?? 0;
        const py = positions[v + 1] ?? 0;
        const pz = positions[v + 2] ?? 0;
        const x = (m[0] ?? 0) * px + (m[1] ?? 0) * py + (m[2] ?? 0) * pz + (m[3] ?? 0);
        const z = (m[8] ?? 0) * px + (m[9] ?? 0) * py + (m[10] ?? 0) * pz + (m[11] ?? 0);
        grow(rendered, chunk.originX + x, chunk.originZ + z);
      }
    }
  }
});

function unionOf(boxes: ReadonlyArray<WorldBox>): Extent {
  const extent = emptyExtent();
  for (const box of boxes) {
    grow(extent, box.minX, box.minZ);
    grow(extent, box.maxX, box.maxZ);
  }
  return extent;
}

function planWithTable(plans: IPlanService, name: string): string {
  const planId = plans.createPlan({
    name,
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: -1,
    originChunkZ: -1,
  });
  plans.addTable(planId, {
    name: "Table",
    rect: { x: 0, z: 0, width: 4000, depth: 3000 },
    heightMm: 750,
  });
  return planId;
}

function offTableIssues(table: { x: number; z: number; width: number; depth: number }): number {
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Tight table",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, { name: "Table", rect: table, heightMm: 750 });
  const delta = new PlanDelta();
  writeFullRebuild(delta, [], drawing);
  plans.apply(delta);
  const issues = plans.issues(planId);
  plans.removePlan(planId);
  return issues.filter((issue) => issue.rule === "trackOffTable").length;
}

it("indexes every colour a brush offers, so a piece offered only in its second colour belongs to that brush, through the choice of the colour it's made in", async () => {
  const bundle = await trackBundle();
  const brushes = bundle.trackBrushes ?? [];
  const nineVolt = brushes.find((brush) => brush.systems.includes("ldraw:74746"));
  const [first, second] = nineVolt?.colors ?? [];
  if (!nineVolt || !first || !second) throw new Error("the 9V brush has fewer than two colours");
  const drawn = ["ldraw:74746", "ldraw:74747"];
  const split = {
    ...nineVolt,
    colors: [{ ...first, pieces: first.pieces.filter((piece) => drawn.includes(piece)) }, second],
  };
  const layout = new TrackDrawing(
    { ...bundle, trackBrushes: brushes.map((brush) => (brush === nineVolt ? split : brush)) },
    bundle.parts,
    new ColorTable(bundle),
    ...onKernel,
  );
  const onlyInSecond = second.pieces.find((piece) => !drawn.includes(piece));
  const index = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === onlyInSecond);
  const brush = layout.brushOf(index);

  expect(index).toBeGreaterThanOrEqual(0);
  expect({ brush: brush?.id, color: brush?.color, system: brush?.system }).toEqual({
    brush: nineVolt.id,
    color: second.ldraw,
    system: "ldraw:74746",
  });
});

it("runs trains on the same rails whichever kit is picked up when two kits are laid equally", async () => {
  const bundle = await trackBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const kits = [NINE_VOLT_STRAIGHT, PLASTIC_STRAIGHT];
  for (const [index, kit] of kits.entries()) {
    layPiece(layout, placeableIndex(layout, kit), studPose(0, 32 * index, 0));
  }
  const rails = [...kits, ...kits].map((kit) => {
    expect(layout.useSystem(kit)).toBe(true);
    const { railPart, railTopY, halfWidthLdu } = layout.playTrack();
    return { railPart, railTopY, halfWidthLdu };
  });

  expect(new Set(rails.map((rail) => JSON.stringify(rail))).size).toBe(1);
});

it("ties each stud of laid track to the track part that carries it", () => {
  const owners = new Set<number>();
  const parts = new Set<number>();
  for (const key of new Set(footprints.map((f) => f.key.chunkKey))) {
    const chunk = drawing.chunkInstances(key, LayerTable.base);
    if (!chunk) continue;
    for (let i = 0; i < chunk.count; i++) {
      parts.add((STUD_OF_UNOWNED_PART | (chunk.partIndex[i] ?? 0)) >>> 0);
    }
    for (let s = 0; s < chunk.studs.count; s++) owners.add(chunk.studOwners?.[s] ?? 0);
  }
  expect(owners.size).toBeGreaterThan(0);
  expect([...owners].every((owner) => parts.has(owner))).toBe(true);
});

it("closes an oval drawn by hand in two strokes, every piece within half a straight of the stroke", () => {
  const halfStraight = Number(drawing.kit.straightStuds) / 2;
  expect(ovalStrokes.map((stroke) => stroke.commit.blocked)).toEqual([null, null]);
  expect(ovalStrokes.map((stroke) => stroke.commit.joined)).toEqual([false, true]);
  expect(drawing.openEnds()).toHaveLength(0);
  expect(drawing.joinedPairs()).toBe(drawing.pieceCount);
  for (const stroke of ovalStrokes) {
    expect(furthestFromStroke(stroke)).toBeLessThanOrEqual(halfStraight);
  }
});

it.each([
  { shape: "an oval with 4 straights a side", straights: 64, phase: 0.7 },
  { shape: "an oval with 2 straights a side", straights: 32, phase: 2.3 },
])(
  "closes $shape drawn by hand in one stroke that ends where it began, straights where the stroke runs straight, every piece within half a straight of it",
  async ({ straights, phase }) => {
    const bundle = await trackBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const [x, z] = [0, 0];
    const stroke = drawStroke(
      layout,
      byHand(
        chained(
          linePoints([x, z], [x + straights, z]),
          arcPoints([x + straights, z + 40], 40, -90, 90),
          linePoints([x + straights, z + 80], [x, z + 80]),
          arcPoints([x, z + 40], 40, 90, 270),
        ),
        phase,
      ),
    );
    const halfStraight = Number(layout.kit.straightStuds) / 2;
    const laidStraights = layout
      .records()
      .filter((piece) => piece.ref === NINE_VOLT_STRAIGHT).length;

    expect(stroke.commit.blocked).toBeNull();
    expect(stroke.commit.joined).toBe(true);
    expect(layout.openEnds()).toHaveLength(0);
    expect(layout.joinedPairs()).toBe(layout.pieceCount);
    expect(laidStraights).toBe((2 * straights) / Number(layout.kit.straightStuds));
    expect(furthestFromStroke(stroke)).toBeLessThanOrEqual(halfStraight);
  },
);

function roundedLoop(width: number, deep: number, turn: 1 | -1, from: StudPoint): StudPoint[] {
  const radius = 42;
  const middle = (from[0] + from[1]) / 2;
  const [right, left] = [middle + width / 2 - radius, middle - width / 2 + radius];
  const at = (x: number, z: number): StudPoint => [x, turn * z];
  const arc = (x: number, z: number, fromDeg: number): StudPoint[] =>
    arcPoints([x, z], radius, fromDeg, fromDeg + 90).map(([px, pz]) => at(px, pz));
  const line = (a: StudPoint, b: StudPoint): StudPoint[] =>
    linePoints(a, b).map(([px, pz]) => at(px, pz));
  return chained(
    line([from[0], 0], [right, 0]),
    arc(right, radius, -90),
    line([right + radius, radius], [right + radius, deep - radius]),
    arc(right, deep - radius, 0),
    line([right, deep], [left, deep]),
    arc(left, deep - radius, 90),
    line([left - radius, deep - radius], [left - radius, radius]),
    arc(left, radius, 180),
    line([left, 0], [from[1], 0]),
  );
}

it.each([
  { width: 141, deep: 103, turn: 1, phase: 0.4 },
  { width: 154, deep: 118, turn: -1, phase: 1.3 },
  { width: 187, deep: 94, turn: 1, phase: 2.6 },
  { width: 219, deep: 137, turn: 1, phase: 2.6 },
] as const)(
  "closes a loop $width by $deep studs drawn by hand in one stroke, though its sides are no whole number of straights, along the drawing all the way round",
  async ({ width, deep, turn, phase }) => {
    const bundle = await trackBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const stroke = drawStroke(layout, byHand(roundedLoop(width, deep, turn, [0, 0]), phase));

    expect(stroke.commit.blocked).toBeNull();
    expect(stroke.commit.joined).toBe(true);
    expect(layout.openEnds()).toHaveLength(0);
    expect(layout.joinedPairs()).toBe(layout.pieceCount);
    expect(furthestFromStroke(stroke)).toBeLessThanOrEqual(Number(layout.kit.straightStuds));
  },
);

it.each([
  { straights: 3, width: 183, deep: 131, turn: 1, phase: 0.9, smart: "on" },
  { straights: 3, width: 169, deep: 113, turn: 1, phase: 0.9, smart: "off" },
  { straights: 5, width: 215, deep: 123, turn: -1, phase: 2.1, smart: "on" },
  { straights: 4, width: 201, deep: 109, turn: 1, phase: 1.7, smart: "off" },
] as const)(
  "joins both ends of a line of $straights straights with one stroke drawn round from the first to the second, along the drawing all the way, with Smart track $smart",
  async ({ straights, width, deep, turn, phase, smart }) => {
    const bundle = await trackBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    layout.setSmart(smart === "on");
    const length = straights * Number(layout.kit.straightStuds);
    drawStroke(layout, linePoints([0, 0], [length, 0]));
    const line = layout.pieceCount;
    const stroke = drawStroke(layout, byHand(roundedLoop(width, deep, turn, [length, 0]), phase));

    expect(line).toBe(straights);
    expect(stroke.commit.refusal).toBeNull();
    expect(stroke.commit.joined).toBe(true);
    expect(layout.openEnds()).toHaveLength(0);
    expect(layout.joinedPairs()).toBe(layout.pieceCount);
    expect(furthestFromStroke(stroke)).toBeLessThanOrEqual(Number(layout.kit.straightStuds));
  },
);

it.each([
  { past: 6, width: 154, deep: 118, turn: -1, phase: 1.3 },
  { past: 12, width: 187, deep: 94, turn: 1, phase: 2.6 },
] as const)(
  "closes a loop drawn in one stroke whose last $past studs run on past where it began, over its own first piece",
  async ({ past, width, deep, turn, phase }) => {
    const bundle = await trackBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const stroke = drawStroke(layout, byHand(roundedLoop(width, deep, turn, [0, past]), phase));

    expect(stroke.commit.refusal).toBeNull();
    expect(stroke.commit.joined).toBe(true);
    expect(layout.openEnds()).toHaveLength(0);
    expect(layout.joinedPairs()).toBe(layout.pieceCount);
    expect(furthestFromStroke(stroke)).toBeLessThanOrEqual(Number(layout.kit.straightStuds));
  },
);

it.each([
  { past: 6, width: 183, deep: 131, turn: 1, phase: 0.9, smart: "on" },
  { past: 6, width: 169, deep: 113, turn: 1, phase: 0.9, smart: "off" },
  { past: 25, width: 215, deep: 123, turn: -1, phase: 2.1, smart: "on" },
  { past: 40, width: 201, deep: 109, turn: 1, phase: 1.7, smart: "off" },
] as const)(
  "joins both ends of a line of 4 straights with one stroke that goes in through its second end and runs on $past studs along it, with Smart track $smart",
  async ({ past, width, deep, turn, phase, smart }) => {
    const bundle = await trackBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    layout.setSmart(smart === "on");
    const length = 4 * Number(layout.kit.straightStuds);
    drawStroke(layout, linePoints([0, 0], [length, 0]));
    const line = layout.pieceCount;
    const round = roundedLoop(width, deep, turn, [length, 0]);
    const stroke = drawStroke(layout, byHand(chained(round, linePoints([0, 0], [past, 0])), phase));

    expect(line).toBe(4);
    expect(stroke.commit.refusal).toBeNull();
    expect(stroke.commit.joined).toBe(true);
    expect(layout.openEnds()).toHaveLength(0);
    expect(layout.joinedPairs()).toBe(layout.pieceCount);
    expect(furthestFromStroke(stroke)).toBeLessThanOrEqual(Number(layout.kit.straightStuds));
  },
);

const SQUARED_LOOP = byHand(
  chained(
    linePoints([0, 0], [80, 0]),
    arcPoints([80, 40], 40, -90, 90),
    linePoints([80, 80], [0, 80]),
    linePoints([0, 80], [0, 0]),
  ),
  0.4,
);

it("keeps what a looping stroke laid when it comes back to its start where no exact close exists, as a stroke that ends in open ground does", async () => {
  const bundle = await trackBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const stroke = drawStroke(layout, SQUARED_LOOP);

  expect(stroke.commit.joined).toBe(false);
  expect(stroke.commit.refusal).toBeNull();
  expect(stroke.commit.laid).toBeGreaterThan(0);
});

it("keeps what a looping stroke laid, Smart track's crossing included, when it crosses laid track on the way round and comes back to its start where no exact close exists, its own two ends left open", async () => {
  const bundle = await trackBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  drawStroke(layout, linePoints([40, -56], [40, 40]));
  const lineEnds = layout.openEnds().length;
  layout.setSmart(true);
  const stroke = drawStroke(layout, SQUARED_LOOP);

  expect(stroke.commit.joined).toBe(false);
  expect(stroke.commit.refusal).toBeNull();
  expect(stroke.commit.laid).toBeGreaterThan(0);
  expect(layout.records().filter((piece) => piece.ref === NINE_VOLT_CROSSING)).toHaveLength(1);
  expect(layout.openEnds()).toHaveLength(lineEnds + 2);
});

it("gives the plan the same extent as the rendered geometry of the laid pieces", () => {
  const union = unionOf(footprints.map((f) => f.box));
  expect(union.minX).toBeCloseTo(rendered.minX, -Math.log10(RENDER_FLOAT_LDU));
  expect(union.minZ).toBeCloseTo(rendered.minZ, -Math.log10(RENDER_FLOAT_LDU));
  expect(union.maxX).toBeCloseTo(rendered.maxX, -Math.log10(RENDER_FLOAT_LDU));
  expect(union.maxZ).toBeCloseTo(rendered.maxZ, -Math.log10(RENDER_FLOAT_LDU));
});

it("fits a table cut to the oval's geometry and overhangs one cut two millimetres shorter", () => {
  const x = Math.floor(rendered.minX * MM_PER_LDU);
  const z = Math.floor(rendered.minZ * MM_PER_LDU);
  const width = Math.ceil(rendered.maxX * MM_PER_LDU) - x;
  const depth = Math.ceil(rendered.maxZ * MM_PER_LDU) - z;
  expect(offTableIssues({ x, z, width, depth })).toBe(0);
  expect(offTableIssues({ x, z, width: width - SHRINK_MM, depth })).toBeGreaterThan(0);
  expect(offTableIssues({ x: x + SHRINK_MM, z, width: width - SHRINK_MM, depth })).toBeGreaterThan(
    0,
  );
});

it("marks a drag target as joining only when the closure solver finds an exact join", async () => {
  const bundle = await trackBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const aim = (from: readonly [number, number], to: readonly [number, number]) => {
    layout.beginDrag(
      from[0] * STUD_LDU,
      from[1] * STUD_LDU,
      from[0] * STUD_LDU,
      from[1] * STUD_LDU,
    );
    layout.moveDrag(to[0] * STUD_LDU, to[1] * STUD_LDU);
    const target = layout.dragTarget();
    const closure = layout.dragView()?.closure ?? null;
    layout.cancelDrag();
    return { target, closure };
  };
  drawStroke(layout, [
    [0, 0],
    [48, 0],
  ]);
  drawStroke(layout, [
    [51, 2],
    [99, 2],
  ]);
  drawStroke(layout, [
    [163, 2],
    [211, 2],
  ]);

  const refused = aim([51, 2], [48, 0]);
  expect(refused.closure).toBe("impossible");
  expect(refused.target).toEqual({ end: expect.any(Number), joins: false });

  const exact = aim([99, 2], [163, 2]);
  expect(exact.closure).toBe("exact");
  expect(exact.target).toEqual({ end: expect.any(Number), joins: true });
});

const DRAG_DIRECTIONS = 48;
const DRAG_STUDS = 150;
const QUARTER_TURN_STEPS = 4;

it("starts a run drawn on open ground on the studs, facing a quarter turn, at any drag angle", async () => {
  const bundle = await trackBundle();
  const offGrid: string[] = [];
  for (let i = 0; i < DRAG_DIRECTIONS; i++) {
    const angle = ((i + 0.25) * 2 * Math.PI) / DRAG_DIRECTIONS;
    const run = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    run.beginDrag(0, 0, 0, 0);
    run.moveDrag(Math.cos(angle) * DRAG_STUDS * STUD_LDU, Math.sin(angle) * DRAG_STUDS * STUD_LDU);
    expect(commitDrag(run).laid).toBeGreaterThan(0);
    const start = run.openEnds().find((end) => end.xLdu === 0 && end.zLdu === 0);
    if (start?.heading === undefined || start.heading % QUARTER_TURN_STEPS !== 0) {
      offGrid.push(`${((angle * 180) / Math.PI).toFixed(1)}°: ${JSON.stringify(start)}`);
    }
  }
  expect(offGrid).toEqual([]);
});

const BASEPLATE_STUD_PHASE_LDU = STUD_LDU / 2;

function onStudGrid(ldu: number): boolean {
  return (((ldu - BASEPLATE_STUD_PHASE_LDU) % STUD_LDU) + STUD_LDU) % STUD_LDU === 0;
}

it(
  "puts the studs of straights, switches and the crossing exactly on the baseplate's stud grid, near the origin and a million studs out",
  async () => {
    const bundle = await trackBundle();
    const yard = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const seated = yard.pieceParts().filter((part) => part.piece.kind !== "curve");
    expect(new Set(seated.map((part) => part.piece.kind))).toEqual(
      new Set(["straight", "switch", "crossing"]),
    );
    for (const part of seated) {
      part.def.connectors.forEach((_end, held) => {
        for (const [x, z] of [
          [0, 0],
          [7, -3],
          [1_000_003, -999_999],
        ] as const) {
          for (let heading = 0; heading < 16; heading += QUARTER_TURN_STEPS) {
            const snap = yard.snapArrangement(
              yard.arrangementOfPiece(part.catalogIndex),
              held,
              null,
              x * STUD_LDU,
              z * STUD_LDU,
              heading,
            );
            expect(snap.end).toBeNull();
            layPiece(yard, part.catalogIndex, snap.placement);
          }
        }
      });
    }
    const offGrid: string[] = [];
    let checked = 0;
    for (const key of yard.chunkKeys()) {
      const chunk = yard.chunkInstances(key, LayerTable.base);
      if (!chunk) continue;
      for (let i = 0; i < chunk.count; i++) {
        const part = bundle.parts[chunk.partIndex[i] ?? 0];
        if (!part) continue;
        const m = chunk.matrices.subarray(i * INSTANCE_MATRIX_FLOATS);
        for (let s = 0; s < part.studPrimitiveIndex.length; s++) {
          const stud = part.studMatrices.subarray(s * INSTANCE_MATRIX_FLOATS);
          const px = stud[3] ?? 0;
          const pz = stud[11] ?? 0;
          if (!onStudGrid(px) || !onStudGrid(pz)) continue;
          const x = chunk.originX + (m[0] ?? 0) * px + (m[2] ?? 0) * pz + (m[3] ?? 0);
          const z = chunk.originZ + (m[8] ?? 0) * px + (m[10] ?? 0) * pz + (m[11] ?? 0);
          checked++;
          if (!onStudGrid(x) || !onStudGrid(z)) offGrid.push(`${part.id} stud at ${x}, ${z}`);
        }
      }
    }
    expect(offGrid.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(seated.length * 100);
  },
  SWEEP_TIMEOUT_MS,
);

it("lays a passing siding from the real 9V switches that closes exactly and keeps every join when thrown", async () => {
  const bundle = await trackBundle();
  const siding = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const right = placeableIndex(siding, RIGHT_SWITCH);
  const left = siding.pieceSet.mirrored(right);
  const curve = placeableIndex(siding, NINE_VOLT_CURVE);
  if (left === null) throw new Error("the right switch has no mirror");
  const openEndNear = (xStuds: number, zStuds: number) => {
    const end = siding
      .openEnds()
      .find((e) => Math.hypot(e.xLdu / STUD_LDU - xStuds, e.zLdu / STUD_LDU - zStuds) < 1);
    if (!end) throw new Error(`no open end near ${xStuds}, ${zStuds} studs`);
    return end;
  };

  layPiece(siding, right, studPose(0, 0, 0));
  snapOnto(siding, curve, 1, openEndNear(32.69, 12.96));
  drawStroke(siding, [
    [32, 0],
    [80, 0],
  ]);
  snapOnto(siding, left, 1, openEndNear(80, 0));
  snapOnto(siding, curve, 0, openEndNear(79.31, 12.96));
  expect(
    drawStroke(siding, [
      [48, 16],
      [64, 16],
    ]).commit.joined,
  ).toBe(true);

  expect(siding.pieceCount).toBe(8);
  expect(siding.joinedPairs()).toBe(8);
  expect(siding.openEnds()).toHaveLength(2);
  expect(siding.gaps()).toHaveLength(0);

  for (const lever of siding.switchLevers()) {
    const thrown = siding.switchThrow(lever.placement);
    if (thrown) siding.applyTrack(thrown.change);
  }
  expect(siding.switchLevers().map((s) => s.lever)).toEqual(["branching", "branching"]);
  expect(siding.joinedPairs()).toBe(8);
  expect(siding.openEnds()).toHaveLength(2);

  const reopened = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  expect(reopened.restore(siding.records()).ok).toBe(true);
  expect(reopened.switchLevers().map((s) => s.lever)).toEqual(["branching", "branching"]);
  expect(reopened.joinedPairs()).toBe(8);
  expect(reopened.openEnds()).toHaveLength(2);
});

it("lays the next piece level into a gap in reopened raised track, and ramps it toward a height the builder then sets", async () => {
  const bundle = await trackAndRoadBundle();
  const first = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straight = first.arrangementOfPiece(
    bundle.trackCatalog.pieces.findIndex((piece) => piece.id === "ldraw:74746"),
  );
  for (const x of [-16, 16]) {
    first.applyTrack(first.arrangementChange(straight, studPose(x, 0, 0), 7));
  }
  const reopened = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  expect(reopened.restore(first.records()).ok).toBe(true);
  const from = reopened
    .endPoses()
    .findIndex(({ position, heading }) => position[0] === 0n && heading === 0);
  const joinsAhead = () => reopened.joinedEnd(from, reopened.kit.straight) !== null;

  const untouched = joinsAhead();
  reopened.setDrawingPlates(3);
  reopened.setDrawingPlates(0);
  expect({ untouched, chosenGround: joinsAhead() }).toEqual({
    untouched: true,
    chosenGround: false,
  });
});

const RASTER_CELL_LDU = 2;
const RASTER_KEY_STRIDE = 2 ** 24;
const RASTER_KEY_OFFSET = 2 ** 23;
const COINCIDENT_LDU = 1e-6;
const AREA_EPSILON = 1e-9;
const FULL_TURN_CURVES = 16;

type Run = ReadonlyArray<TrackSegment>;
type Rect = readonly [number, number, number, number];

function piecesIn(run: Run): number {
  return run.reduce((sum, s) => sum + (s.kind === "straight" ? s.count : s.curves), 0);
}

function trackBundle() {
  return container.get(PART_BUNDLE_LOADER).load("standard", (part) => part.role === "track");
}

function trackLayout(bundle: PartBundle, closures?: typeof settledNow): TrackDrawing {
  return new TrackDrawing(
    bundle,
    bundle.parts,
    new ColorTable(bundle),
    onKernel[0],
    closures ?? onKernel[1],
  );
}

async function trackAndRoadBundle() {
  return container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track" || part.role === "road");
}

function layRun(layout: TrackDrawing, start: Pose16, run: Run): Pose16 {
  const moves = runMoves(layout.kit, { segments: run, pieces: piecesIn(run) });
  const { placed, end } = layMoves(start, moves);
  for (const piece of placed) {
    const part = layout.kitParts().find((k) => k.def.id === piece.piece.id);
    if (!part) throw new Error(`${piece.piece.id} is not in the drawing kit`);
    layPiece(layout, part.catalogIndex, piece.placement);
  }
  return end;
}

function rasterKey(ix: number, iz: number): number {
  return (ix + RASTER_KEY_OFFSET) * RASTER_KEY_STRIDE + (iz + RASTER_KEY_OFFSET);
}

function rasterTriangles(
  positions: Float32Array,
  m: Float32Array,
  originX: number,
  originZ: number,
  cells: Set<number>,
): void {
  const xs = [0, 0, 0];
  const zs = [0, 0, 0];
  for (let t = 0; t + 8 < positions.length; t += 9) {
    for (let v = 0; v < 3; v++) {
      const px = positions[t + 3 * v] ?? 0;
      const py = positions[t + 3 * v + 1] ?? 0;
      const pz = positions[t + 3 * v + 2] ?? 0;
      xs[v] = originX + (m[0] ?? 0) * px + (m[1] ?? 0) * py + (m[2] ?? 0) * pz + (m[3] ?? 0);
      zs[v] = originZ + (m[8] ?? 0) * px + (m[9] ?? 0) * py + (m[10] ?? 0) * pz + (m[11] ?? 0);
    }
    const [ax = 0, bx = 0, cx = 0] = xs;
    const [az = 0, bz = 0, cz = 0] = zs;
    const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (Math.abs(area) < AREA_EPSILON) continue;
    const sign = Math.sign(area);
    const edge = (x0: number, z0: number, x1: number, z1: number, x: number, z: number) =>
      sign * ((x1 - x0) * (z - z0) - (z1 - z0) * (x - x0));
    const ix0 = Math.ceil(Math.min(ax, bx, cx) / RASTER_CELL_LDU - 0.5);
    const ix1 = Math.floor(Math.max(ax, bx, cx) / RASTER_CELL_LDU - 0.5);
    const iz0 = Math.ceil(Math.min(az, bz, cz) / RASTER_CELL_LDU - 0.5);
    const iz1 = Math.floor(Math.max(az, bz, cz) / RASTER_CELL_LDU - 0.5);
    for (let ix = ix0; ix <= ix1; ix++) {
      const x = (ix + 0.5) * RASTER_CELL_LDU;
      for (let iz = iz0; iz <= iz1; iz++) {
        const z = (iz + 0.5) * RASTER_CELL_LDU;
        if (
          edge(ax, az, bx, bz, x, z) > AREA_EPSILON &&
          edge(bx, bz, cx, cz, x, z) > AREA_EPSILON &&
          edge(cx, cz, ax, az, x, z) > AREA_EPSILON
        ) {
          cells.add(rasterKey(ix, iz));
        }
      }
    }
  }
}

function laidFootprints(layout: TrackDrawing, parts: ReadonlyArray<PartAsset>): Set<number>[] {
  const cells = Array.from({ length: layout.pieceCount }, () => new Set<number>());
  const byChunk = new Map<number, number[]>();
  for (let p = 0; p < layout.pieceCount; p++) {
    const footprint = layout.footprintAt(p);
    const slots = byChunk.get(footprint.key.chunkKey) ?? [];
    slots.push(footprint.key.slot);
    byChunk.set(footprint.key.chunkKey, slots);
  }
  for (const [key, slots] of byChunk) {
    const chunk = layout.chunkInstances(key, LayerTable.base);
    if (!chunk) throw new Error(`chunk ${key} has footprints but no instances`);
    slots.sort((a, b) => a - b);
    slots.forEach((slot, i) => {
      const positions = parts[chunk.partIndex[i] ?? 0]?.mesh.positions ?? new Float32Array();
      const m = chunk.matrices.subarray(i * INSTANCE_MATRIX_FLOATS);
      rasterTriangles(positions, m, chunk.originX, chunk.originZ, cells[slot] ?? new Set());
    });
  }
  return cells;
}

function endViewsByPiece(layout: TrackDrawing): ReadonlyArray<ReadonlyArray<TrackEndView>> {
  const routes = layout.routes();
  const refs = Array.from({ length: layout.pieceCount }, (_, p) => layout.footprintAt(p).ref);
  let next = 0;
  return refs.map((ref) => {
    const part = layout.pieceParts().find((p) => p.piece.id === ref);
    const count = part?.piece.routes.length ?? 0;
    const own = routes.slice(next, next + count).flatMap((r) => [r.from, r.to]);
    next += count;
    return own;
  });
}

function joined(ends: ReadonlyArray<ReadonlyArray<TrackEndView>>, a: number, b: number): boolean {
  return (ends[a] ?? []).some((p) => (ends[b] ?? []).some((q) => sameEnd(p, q)));
}

function crossings(
  layout: TrackDrawing,
  parts: ReadonlyArray<PartAsset>,
  rects: ReadonlyArray<Rect> = [],
): ReadonlyArray<string> {
  const cells = laidFootprints(layout, parts);
  const ends = endViewsByPiece(layout);
  const found: string[] = [];
  for (let a = 0; a < cells.length; a++) {
    for (let b = a + 1; b < cells.length; b++) {
      if (joined(ends, a, b)) continue;
      const other = cells[b] ?? new Set<number>();
      for (const key of cells[a] ?? []) {
        if (other.has(key)) {
          found.push(`piece ${a} crosses piece ${b}`);
          break;
        }
      }
    }
    rects.forEach(([minX, minZ, maxX, maxZ], r) => {
      for (const key of cells[a] ?? []) {
        const x = (Math.floor(key / RASTER_KEY_STRIDE) - RASTER_KEY_OFFSET + 0.5) * RASTER_CELL_LDU;
        const z = ((key % RASTER_KEY_STRIDE) - RASTER_KEY_OFFSET + 0.5) * RASTER_CELL_LDU;
        if (x > minX && x < maxX && z > minZ && z < maxZ) {
          found.push(`piece ${a} runs over plate ${r}`);
          break;
        }
      }
    });
  }
  return found;
}

function plateRect(parts: ReadonlyArray<PartAsset>, id: string, xStuds: number, zStuds: number) {
  const plate = parts.find((part) => part.id === id);
  if (!plate) throw new Error(`${id} is not in the bundle`);
  const x = xStuds * STUD_LDU;
  const z = zStuds * STUD_LDU;
  return [
    x + plate.boundsMin[0],
    z + plate.boundsMin[2],
    x + plate.boundsMax[0],
    z + plate.boundsMax[2],
  ] as const;
}

function plateObstacles(...rects: ReadonlyArray<Rect>): TrackObstacles {
  return {
    rects: Float64Array.from(rects.flat()),
    owners: new Int32Array(rects.length),
    unseated: new Uint8Array(rects.length),
    outlines: [],
    outlineOwners: new Int32Array(0),
    blockers: [{ kind: "core:placement", id: "road-plate", name: "Road plate" }],
    seats: new Set(),
    flatTops: new Float64Array(0),
    flatTopOwners: new Int32Array(0),
  };
}

function endAt(layout: TrackDrawing, xStuds: number, zStuds: number): TrackEndView {
  const end = layout
    .openEnds()
    .find(
      (e) => Math.abs(e.xLdu - xStuds * STUD_LDU) < 1 && Math.abs(e.zLdu - zStuds * STUD_LDU) < 1,
    );
  if (!end) throw new Error(`no open end at ${xStuds}, ${zStuds} studs`);
  return end;
}

function closeFrom(layout: TrackDrawing, from: TrackEndView, to: TrackEndView) {
  layout.beginDrag(from.xLdu, from.zLdu, from.xLdu, from.zLdu);
  layout.moveDrag(to.xLdu, to.zLdu);
  const view = layout.dragView();
  const target = layout.dragTarget();
  const ghost = layout.ghost();
  const commit = commitDrag(layout);
  return { view, target, ghost, commit };
}

function latticeEndPose(end: TrackEndView): Pose16 {
  return studPose(Math.round(end.xLdu / STUD_LDU), Math.round(end.zLdu / STUD_LDU), end.heading);
}

function unobstructedFewest(layout: TrackDrawing, from: TrackEndView, to: TrackEndView): number {
  const result = solveClosure(layout.kit, latticeEndPose(from), latticeEndPose(to));
  if (result.kind !== "exact") throw new Error(`no unobstructed closure: ${result.kind}`);
  return result.run.pieces;
}

const BALLOON: Run = [
  { kind: "straight", count: 5 },
  { kind: "turn", sign: 1, curves: 4 },
  { kind: "straight", count: 4 },
  { kind: "turn", sign: 1, curves: 8 },
  { kind: "turn", sign: -1, curves: 4 },
];

async function balloonLoop() {
  const bundle = await trackAndRoadBundle();
  const layout = trackLayout(bundle, settledNow);
  const sides: Run = [{ kind: "straight", count: 6 }];
  let end = layRun(layout, studPose(0, 0, 0), sides);
  end = layRun(layout, end, BALLOON);
  layRun(layout, end, sides);
  const top = endAt(layout, 0, 64);
  const bottom = endAt(layout, 0, 0);
  return { bundle, layout, top, bottom };
}

it(
  "closes a loop whose ends sit too close for a half circle without looping back over itself or the user's track",
  async () => {
    const { bundle, layout, top, bottom } = await balloonLoop();
    expect(crossings(layout, bundle.parts)).toEqual([]);
    const before = layout.pieceCount;

    const { view, target, commit } = closeFrom(layout, top, bottom);

    expect(view?.closure).toBe("exact");
    expect(target?.joins).toBe(true);
    expect(commit.joined).toBe(true);
    expect(layout.openEnds()).toHaveLength(0);
    expect(layout.joinedPairs()).toBe(layout.pieceCount);
    expect(crossings(layout, bundle.parts)).toEqual([]);
    expect(layout.pieceCount - before).toBe(unobstructedFewest(layout, top, bottom));
  },
  CLOSURE_SEARCH_TIMEOUT_MS,
);

it("routes a closure around a road plate in its way with no extra loop", async () => {
  const bundle = await trackAndRoadBundle();
  const layout = trackLayout(bundle, settledNow);
  layRun(layout, studPose(0, 0, 0), [
    { kind: "straight", count: 4 },
    { kind: "turn", sign: 1, curves: 8 },
    { kind: "straight", count: 4 },
  ]);
  const plate = plateRect(bundle.parts, "ldraw:69958", -40, 40);
  layout.setBands(everyBand(plateObstacles(plate)));
  const top = endAt(layout, 0, 80);
  const bottom = endAt(layout, 0, 0);
  const fewest = unobstructedFewest(layout, top, bottom);
  const before = layout.pieceCount;

  const { view, commit } = closeFrom(layout, top, bottom);

  expect(view?.closure).toBe("exact");
  expect(commit.joined).toBe(true);
  expect(layout.openEnds()).toHaveLength(0);
  expect(crossings(layout, bundle.parts, [plate])).toEqual([]);
  expect(layout.pieceCount - before).toBeGreaterThan(fewest);
  expect(layout.pieceCount - before).toBeLessThan(fewest + FULL_TURN_CURVES);
});

it("suggests nothing and lays nothing when a road plate leaves no room to reach the open end", async () => {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straights: Run = [{ kind: "straight", count: 3 }];
  layRun(layout, studPose(0, 0, 0), straights);
  layRun(layout, studPose(128, 0, 0), straights);
  layout.setBands(everyBand(plateObstacles(plateRect(bundle.parts, "ldraw:44336p04", 112, 0))));
  const before = layout.pieceCount;

  const { view, target, ghost, commit } = closeFrom(
    layout,
    endAt(layout, 48, 0),
    endAt(layout, 128, 0),
  );

  expect(view?.closure).toBe("blocked");
  expect(target?.joins).toBe(false);
  expect(ghost).toBeNull();
  expect(commit).toMatchObject({ laid: 0, refusal: "blocked" });
  expect(layout.pieceCount).toBe(before);
});

function focusEnd(layout: TrackDrawing, end: TrackEndView): void {
  layout.extension.focusOn(layout.endNear(end.xLdu, end.zLdu, null));
}

function focusAt(layout: TrackDrawing, pose: Pose16): void {
  const { x, z } = zeta16ToStuds(pose.position);
  layout.extension.focusOn(layout.endNear(x * STUD_LDU, z * STUD_LDU, null));
}

function extend(layout: TrackDrawing, turn: ExtensionTurn | null): boolean {
  if (turn !== null && !layout.extension.choose(turn)) throw new Error(`no ${turn} to lay`);
  const plan = layout.extensionPlan();
  if (!plan) throw new Error("no open end to extend");
  layout.applyTrack(plan.change);
  layout.extension.laid(plan.run, plan.end);
  layout.extension.focusOn(null);
  return plan.goal !== null && layout.joinsAt(plan.goal);
}

it("extends an open end one previewed piece at a time and closes the loop through the join it suggests", async () => {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const sides = 4;
  layRun(layout, studPose(0, 0, 0), [{ kind: "straight", count: sides }]);
  focusEnd(layout, endAt(layout, sides * 16, 0));
  const turns: ReadonlyArray<ExtensionTurn> = [
    ...Array<ExtensionTurn>(HALF_TURN_CURVES).fill("left"),
    ...Array<ExtensionTurn>(sides).fill("straight"),
    ...Array<ExtensionTurn>(HALF_TURN_CURVES / 2).fill("left"),
  ];

  const afterEach = turns.map((turn) => {
    extend(layout, turn);
    return [layout.pieceCount, layout.joinedPairs(), layout.openEnds().length];
  });
  const suggested = layout.extension.view();
  const laid = layout.openEnds().filter((end) => end.xLdu !== 0 || end.zLdu !== 0);

  expect(afterEach).toEqual(turns.map((_, i) => [sides + i + 1, sides + i, 2]));
  expect(laid.map((end) => Math.sign(end.zLdu))).toEqual([-1]);
  expect(suggested?.continuing).toBe(true);
  expect(suggested?.choices[suggested.index]).toEqual({
    kind: "join",
    straights: 0,
    curves: HALF_TURN_CURVES / 2,
    joinsEnd: true,
    blocked: null,
  });
  expect(extend(layout, null)).toBe(true);
  expect(layout.openEnds()).toHaveLength(0);
  expect(layout.joinedPairs()).toBe(layout.pieceCount);
  expect(layout.extension.view()).toBeNull();
});

function singlesAt(layout: TrackDrawing, xStuds: number, zStuds: number) {
  focusEnd(layout, endAt(layout, xStuds, zStuds));
  const view = layout.extension.view();
  if (!view) throw new Error("the open end offers nothing");
  return view.choices
    .filter((choice) => choice.kind !== "join")
    .map((choice) => [choice.kind, choice.blocked?.code ?? null]);
}

it("offers each single piece that would run into an obstacle as blocked, and none of them as a lay", async () => {
  const bundle = await trackAndRoadBundle();
  const clear = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const walled = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  for (const layout of [clear, walled]) {
    layRun(layout, studPose(56, 0, 0), [{ kind: "straight", count: 2 }]);
  }
  walled.setBands(everyBand(plateObstacles(plateRect(bundle.parts, ROAD_BASEPLATE_32, 112, 0))));
  expect(singlesAt(clear, 88, 0)).toEqual([
    ["straight", null],
    ["left", null],
    ["right", null],
  ]);
  expect(singlesAt(walled, 88, 0)).toEqual([
    ["straight", TRACK_REASON.runsInto],
    ["left", TRACK_REASON.runsInto],
    ["right", TRACK_REASON.runsInto],
  ]);
  expect(walled.extensionPlan()?.run.choice.blocked).toMatchObject({
    code: TRACK_REASON.runsInto,
    subjects: [{ kind: "core:placement", id: "road-plate", name: "Road plate" }],
  });
});

it.each<
  [
    string,
    ReadonlyArray<readonly [number, number]>,
    (parts: ReadonlyArray<PartAsset>) => Rect | null,
    TrackRefusal,
    number,
  ]
>([
  [
    "one stud off a facing end",
    [
      [0, 0],
      [51, 2],
    ],
    () => null,
    "impossible",
    Math.hypot(3, 2),
  ],
  [
    "a road plate in the way",
    [
      [0, 0],
      [128, 0],
    ],
    (parts) => plateRect(parts, ROAD_BASEPLATE_32, 112, 0),
    "blocked",
    80,
  ],
])(
  "names why the open end ahead can't be joined when it is %s, suggests a single piece instead, and offers no close between the two ends",
  async (_, starts, obstacle, refusal, studs) => {
    const bundle = await trackAndRoadBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    for (const [x, z] of starts)
      layRun(layout, studPose(x, z, 0), [{ kind: "straight", count: 3 }]);
    const rect = obstacle(bundle.parts);
    if (rect) layout.setBands(everyBand(plateObstacles(rect)));
    const [, facing] = starts;
    if (!facing) throw new Error("the case lays no second run");
    const from = endAt(layout, 48, 0);
    const to = endAt(layout, facing[0], facing[1]);
    focusEnd(layout, from);
    layout.closer.advance(Number.POSITIVE_INFINITY);

    const view = layout.extension.view();

    expect(view?.unjoined?.refusal).toBe(refusal);
    expect(view?.unjoined?.studs).toBeCloseTo(studs, 6);
    expect(view?.choices[view.index]?.kind).toBe("straight");
    expect(view?.choices.some((choice) => choice.kind === "join" && choice.curves === 0)).toBe(
      false,
    );
    expect(layout.closer.checked).toBeGreaterThan(0);
    expect(offerBetween(layout, from, to)).toBeUndefined();
  },
);

function offerBetween(
  layout: TrackDrawing,
  a: TrackEndView,
  b: TrackEndView,
): LoopClosureView | undefined {
  return layout
    .loops()
    .closures.find(
      (offer) =>
        (sameEnd(offer.from, a) && sameEnd(offer.to, b)) ||
        (sameEnd(offer.from, b) && sameEnd(offer.to, a)),
    );
}

const GAP_STRAIGHTS = 2;
const STRAIGHT_STUDS = 16;
const EAST = 0;
const WEST = 8;

function uTurn(sign: TurnSign): Run {
  return [
    { kind: "straight", count: 2 },
    { kind: "turn", sign, curves: HALF_TURN_CURVES },
    { kind: "straight", count: 2 },
  ];
}

async function openOval(): Promise<() => TrackDrawing> {
  const bundle = await trackAndRoadBundle();
  return () => {
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    layRun(layout, studPose(0, 0, EAST), uTurn(1));
    layRun(layout, studPose(-GAP_STRAIGHTS * STRAIGHT_STUDS, 0, WEST), uTurn(-1));
    return layout;
  };
}

function layOffer(layout: TrackDrawing, key: string) {
  const plan = layout.loopPlan(key);
  if (!plan) throw new Error(`nothing is offered as ${key}`);
  const openEnds = layout.openEnds().length;
  const joins = layout.joinedPairs();
  layout.applyTrack(plan.change);
  return {
    joinsGoal: layout.joinsAt(plan.closure.goal),
    endsClosed: openEnds - layout.openEnds().length,
    joinsAdded: layout.joinedPairs() - joins,
    laid: plan.change.lay.length,
  };
}

it("offers every pair of open ends it can close exactly, nearest first with the pieces each would lay, and each offer laid joins its two ends, so two clicks close an oval", async () => {
  const opened = await openOval();
  const layout = opened();
  layout.closer.advance(Number.POSITIVE_INFINITY);
  const { closures } = layout.loops();
  const laid = closures.map((offer) => {
    const fresh = opened();
    fresh.closer.advance(Number.POSITIVE_INFINITY);
    return layOffer(fresh, offer.key);
  });
  const oval = opened();
  const clicks = [0, 1].map(() => {
    oval.closer.advance(Number.POSITIVE_INFINITY);
    const [nearest] = oval.closer.closures();
    if (!nearest) throw new Error("the oval has no gap left to close");
    return layOffer(oval, nearest.key);
  });

  expect(closures.map((offer) => offer.gapLdu)).toEqual(
    closures.map((offer) => offer.gapLdu).toSorted((a, b) => a - b),
  );
  expect(
    closures.slice(0, 2).map((offer) => ({
      gapStuds: offer.gapLdu / STUD_LDU,
      pieces: offer.pieces,
      parts: offer.parts.map((line) => [line.part, line.count]),
    })),
  ).toEqual(
    Array.from({ length: 2 }, () => ({
      gapStuds: GAP_STRAIGHTS * STRAIGHT_STUDS,
      pieces: GAP_STRAIGHTS,
      parts: [[NINE_VOLT_STRAIGHT.replace("ldraw:", ""), GAP_STRAIGHTS]],
    })),
  );
  expect(laid).toEqual(
    closures.map((offer) => ({
      joinsGoal: true,
      endsClosed: 2,
      joinsAdded: offer.pieces + 1,
      laid: offer.pieces,
    })),
  );
  expect(clicks.map((click) => click.joinsGoal)).toEqual([true, true]);
  expect(oval.openEnds()).toHaveLength(0);
  expect(oval.joinedPairs()).toBe(oval.pieceCount);
});

it("scans at least one pair of ends per slice, stops each slice at its deadline, and finds the same closes as a scan run to the end at once", async () => {
  const layout = (await openOval())();
  const sliced = new LoopCloser(layout);
  const checkedAfterEachSlice: number[] = [];
  while (sliced.advance(Number.NEGATIVE_INFINITY)) checkedAfterEachSlice.push(sliced.checked);
  const whole = new LoopCloser(layout);
  const wholeAdvanced = whole.advance(Number.POSITIVE_INFINITY);

  expect(wholeAdvanced).toBe(true);
  expect(whole.scanning).toBe(false);
  expect(whole.advance(Number.POSITIVE_INFINITY)).toBe(false);
  expect(whole.checked).toBe(whole.pairCount);
  expect(checkedAfterEachSlice).toEqual(
    Array.from({ length: whole.checked }, (_, slice) => slice + 1),
  );
  expect(sliced.closures().map((offer) => offer.key)).toEqual(
    whole.closures().map((offer) => offer.key),
  );
});

it("holds back every close while a model's studs are still being checked, says how many pairs wait, and offers them once the checked studs land", async () => {
  const layout = (await openOval())();
  layout.setBands(() => ({ obstacles: NO_TRACK_OBSTACLES, pending: true }));
  layout.closer.advance(Number.POSITIVE_INFINITY);
  const pending = layout.loops();
  layout.setBands(() => ({ obstacles: NO_TRACK_OBSTACLES, pending: false }));
  layout.closer.advance(Number.POSITIVE_INFINITY);
  const checked = layout.loops();

  expect(pending.closures).toEqual([]);
  expect(pending.waiting).toBe(pending.pairs);
  expect(checked.waiting).toBe(0);
  expect(checked.closures.length).toBeGreaterThanOrEqual(2);
});

function tablesSplitAt(seamLdu: number) {
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -4000, minZ: -4000, maxX: seamLdu, maxZ: 4000 });
  plans.drawTable({ minX: seamLdu, minZ: -4000, maxX: 4000, maxZ: 4000 });
  const delta = new PlanDelta();
  writeFullRebuild(delta, [], drawing);
  plans.apply(delta);
  return { plans, planId };
}

it("keeps the loop preview across a table seam drawn across its closure", async () => {
  const layout = (await openOval())();
  layout.closer.advance(Number.POSITIVE_INFINITY);
  const [offer] = layout.closer.closures();
  if (!offer) throw new Error("the open oval offers nothing to close");
  layout.closer.preview(offer.key);
  const clear = layout.ghost()?.instances.count;
  const seam = -80;
  const { plans, planId } = tablesSplitAt(seam);
  layout.aimTables(plans.tableRegions());
  const crossed = layout.ghost()?.instances.count;
  const committed = layout.loopPlan(offer.key);
  plans.removePlan(planId);
  const delta = new PlanDelta();
  writeFullRebuild(delta, [], drawing);
  plans.apply(delta);
  layout.aimTables(plans.tableRegions());
  const restored = layout.ghost()?.instances.count;

  expect({ clear, crossed, committed: committed === null, restored }).toEqual({
    clear: offer.moves.length,
    crossed: offer.moves.length,
    committed: false,
    restored: offer.moves.length,
  });
});

it("drops its offers and the preview while the ends change, offers again once a rescan finds the same ends, previewing the same pair, and drops the preview of a pair it closed", async () => {
  const layout = (await openOval())();
  layout.closer.advance(Number.POSITIVE_INFINITY);
  const [offer] = layout.closer.closures();
  if (!offer) throw new Error("the open oval offers nothing to close");
  layout.closer.preview(offer.key);
  const shown = { ghost: layout.ghost()?.instances.count, key: layout.loops().previewed };
  layPiece(layout, placeableIndex(layout, NINE_VOLT_STRAIGHT), studPose(0, 400, 0));
  const changed = {
    offers: layout.loops().closures.length,
    ghost: layout.ghost(),
    key: layout.loops().previewed,
  };
  layout.closer.advance(Number.POSITIVE_INFINITY);
  const rescanned = { ghost: layout.ghost()?.instances.count, key: layout.loops().previewed };
  layOffer(layout, offer.key);
  layout.closer.advance(Number.POSITIVE_INFINITY);

  expect(shown).toEqual({ ghost: offer.moves.length, key: offer.key });
  expect(changed).toEqual({ offers: 0, ghost: null, key: null });
  expect(rescanned).toEqual(shown);
  expect(layout.loops().previewed).toBeNull();
  expect(layout.ghost()).toBeNull();
});

const RIGHT_SWITCH = "ldraw:75541-f1";
const NINE_VOLT_CURVE = "ldraw:74747";
const NINE_VOLT_STRAIGHT = "ldraw:74746";
const NINE_VOLT_CROSSING = "ldraw:32087";
const PLASTIC_STRAIGHT = "ldraw:53401";
const SWITCH_ENTRY = 0;
const CURVE_REVERSED = 1;
const LADDER_RUNGS = 3;
const ROAD_PLATE_16 = "ldraw:69958";
const ROAD_BASEPLATE_32 = "ldraw:44336p04";
const CLEARANCE_MARGIN_LDU = 4;
const SWEEP_STEPS = 16;
const HALF_TURN_CURVES = 8;

function placeableIndex(layout: TrackDrawing, id: string): number {
  const part = layout.pieceParts().find((p) => p.piece.id === id);
  if (!part) throw new Error(`${id} is not placeable`);
  return part.catalogIndex;
}

function jointOnto(
  layout: TrackDrawing,
  piece: number,
  connector: number,
  end: TrackEndView,
): SnapJoint {
  const index = layout.openEnds().indexOf(end);
  const target = layout.endPoses()[index];
  const local = layout.arrangementOfPiece(piece).ends[connector];
  if (!target || !local) throw new Error(`no laid open end to attach connector ${connector} to`);
  return {
    end: index,
    connector,
    placement: attachPose16(local, target),
    yPlates: end.yPlates,
    atCursor: true,
  };
}

function snapOnto(layout: TrackDrawing, piece: number, connector: number, end: TrackEndView): void {
  const snap = layout.snapArrangement(
    layout.arrangementOfPiece(piece),
    connector,
    jointOnto(layout, piece, connector, end),
    0,
    0,
    0,
  );
  if (snap.end === null) throw new Error(`piece ${piece} did not snap onto the open end`);
  layPiece(layout, piece, snap.placement);
}

function sameEnd(a: TrackEndView, b: TrackEndView): boolean {
  return Math.abs(a.xLdu - b.xLdu) < COINCIDENT_LDU && Math.abs(a.zLdu - b.zLdu) < COINCIDENT_LDU;
}

function newEndsAfter(layout: TrackDrawing, before: ReadonlyArray<TrackEndView>) {
  return layout.openEnds().filter((e) => !before.some((b) => sameEnd(b, e)));
}

function addRung(layout: TrackDrawing, entry: TrackEndView) {
  const before = layout.openEnds().filter((e) => !sameEnd(e, entry));
  snapOnto(layout, placeableIndex(layout, RIGHT_SWITCH), SWITCH_ENTRY, entry);
  const switchEnds = newEndsAfter(layout, before);
  const straight = switchEnds.find((e) => Math.abs(e.zLdu - entry.zLdu) < COINCIDENT_LDU);
  const diverging = switchEnds.find((e) => straight === undefined || !sameEnd(e, straight));
  if (!straight || !diverging) throw new Error("the switch has no straight and diverging end");
  const withStraight = [...before, straight];
  snapOnto(layout, placeableIndex(layout, NINE_VOLT_CURVE), CURVE_REVERSED, diverging);
  const [parallel] = newEndsAfter(layout, withStraight);
  if (!parallel || parallel.heading !== entry.heading) {
    throw new Error("a reversed curve after the switch's diverging route runs parallel");
  }
  return { straight, parallel };
}

function buildLadder(layout: TrackDrawing, rungs: number): ReadonlyArray<TrackEndView> {
  layPiece(layout, placeableIndex(layout, RIGHT_SWITCH), studPose(0, 0, 0));
  const west = endAt(layout, 0, 0);
  const first = layout.openEnds().filter((e) => !sameEnd(e, west));
  const straight = first.find((e) => Math.abs(e.zLdu) < COINCIDENT_LDU);
  const diverging = first.find((e) => straight === undefined || !sameEnd(e, straight));
  if (!straight || !diverging) throw new Error("the switch has no straight and diverging end");
  snapOnto(layout, placeableIndex(layout, NINE_VOLT_CURVE), CURVE_REVERSED, diverging);
  const [firstParallel] = newEndsAfter(layout, [west, straight]);
  if (!firstParallel) throw new Error("the reversed curve left no open end");
  const tracks: TrackEndView[] = [straight];
  let current = firstParallel;
  for (let rung = 1; rung < rungs; rung++) {
    const next = addRung(layout, current);
    tracks.push(next.straight);
    current = next.parallel;
  }
  tracks.push(current);
  return tracks;
}

function straightHalfWidthLdu(bundle: { trackShapes: ReadonlyArray<TrackShape> }): number {
  const shape = bundle.trackShapes.find((s) => s.piece === NINE_VOLT_STRAIGHT);
  if (!shape) throw new Error("the bundle has no straight track shape");
  return Math.max(-(shape.footprints[1] ?? 0), shape.footprints[3] ?? 0);
}

function closesWithFewest(layout: TrackDrawing, from: TrackEndView, to: TrackEndView): void {
  const fewest = unobstructedFewest(layout, from, to);
  const before = layout.pieceCount;
  const { view, commit } = closeFrom(layout, from, to);
  expect(view?.closure).toBe("exact");
  expect(commit.joined).toBe(true);
  expect(layout.pieceCount - before).toBe(fewest);
}

function studsOf(ldu: number): number {
  return Math.round(ldu / STUD_LDU);
}

it(
  "closes every track of a 9V switch ladder alongside the switches and curves of its neighbours",
  async () => {
    const bundle = await trackAndRoadBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const tracks = buildLadder(layout, LADDER_RUNGS);
    const straightStuds = Number(layout.kit.straightStuds);
    const farX = Math.max(...tracks.map((t) => studsOf(t.xLdu))) + 4 * straightStuds;
    for (const track of tracks) {
      layRun(layout, studPose(farX, studsOf(track.zLdu), 0), [{ kind: "straight", count: 3 }]);
    }
    expect(crossings(layout, bundle.parts)).toEqual([]);

    for (const track of tracks) {
      closesWithFewest(layout, track, endAt(layout, farX, studsOf(track.zLdu)));
    }
    expect(crossings(layout, bundle.parts)).toEqual([]);
  },
  CLOSURE_SEARCH_TIMEOUT_MS,
);

const RAISED_PLATES = 3;

function appendFromLibrary(layout: TrackDrawing, id: string): void {
  const { def } = layout.pieceByIndex(placeableIndex(layout, id));
  if (!layout.extension.append(def)) throw new Error(`no end is being continued to lay ${id} on`);
}

function previewedChoice(layout: TrackDrawing) {
  const view = layout.extension.view();
  const choice = view?.choices[view.index];
  return { kind: choice?.kind ?? null, blocked: choice?.blocked?.code ?? null };
}

it("lays a library piece level at the height of the end it is appended to, where the kit's straight ramps toward the drawing height", async () => {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const end = layRun(layout, studPose(0, 0, 0), [{ kind: "straight", count: 2 }]);
  layout.setDrawingPlates(RAISED_PLATES);
  layout.extension.continueFrom(end);
  layout.extension.focusOn(null);
  const heights = () => layout.extensionPlan()?.change.lay.map((at) => [at.yPlates, at.rise]);

  const straight = heights();
  appendFromLibrary(layout, RIGHT_SWITCH);
  const library = heights();

  expect(straight).toEqual([[0, 1]]);
  expect(library).toEqual([[0, 0]]);
});

it("previews a library piece that would run into a road plate as blocked on the end it was clicked for, and the same piece as clear without the plate", async () => {
  const bundle = await trackAndRoadBundle();
  const clear = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const walled = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  walled.setBands(everyBand(plateObstacles(plateRect(bundle.parts, ROAD_BASEPLATE_32, 112, 0))));
  for (const layout of [clear, walled]) {
    const end = layRun(layout, studPose(56, 0, 0), [{ kind: "straight", count: 2 }]);
    layout.extension.continueFrom(end);
    appendFromLibrary(layout, RIGHT_SWITCH);
  }

  expect(previewedChoice(clear)).toEqual({ kind: "piece", blocked: null });
  expect(previewedChoice(walled)).toEqual({ kind: "piece", blocked: TRACK_REASON.runsInto });
  expect(walled.extensionPlan()?.run.choice.blocked).toMatchObject({
    code: TRACK_REASON.runsInto,
  });
});

it("closes gaps in parallel straights laid at the switch's parallel spacing", async () => {
  const bundle = await trackAndRoadBundle();
  const probe = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const [main, siding] = buildLadder(probe, 1);
  if (!main || !siding) throw new Error("one rung gives two tracks");
  const spacing = studsOf(siding.zLdu - main.zLdu);
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straightStuds = Number(layout.kit.straightStuds);
  const gapStart = 3 * straightStuds;
  const gapEnd = 7 * straightStuds;
  layRun(layout, studPose(0, 0, 0), [{ kind: "straight", count: 10 }]);
  for (const z of [spacing, -spacing]) {
    layRun(layout, studPose(0, z, 0), [{ kind: "straight", count: 3 }]);
    layRun(layout, studPose(gapEnd, z, 0), [{ kind: "straight", count: 3 }]);
  }
  for (const z of [spacing, -spacing]) {
    closesWithFewest(layout, endAt(layout, gapStart, z), endAt(layout, gapEnd, z));
  }
  expect(crossings(layout, bundle.parts)).toEqual([]);
});

it("closes straights flush along a road plate's edge", async () => {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straightStuds = Number(layout.kit.straightStuds);
  const plate = bundle.parts.find((part) => part.id === ROAD_BASEPLATE_32);
  if (!plate) throw new Error(`${ROAD_BASEPLATE_32} is not in the bundle`);
  const flushStuds = Math.ceil(straightHalfWidthLdu(bundle) / STUD_LDU);
  const centreOffset = flushStuds + plate.boundsMax[2] / STUD_LDU;
  const gapEnd = 6 * straightStuds;
  layRun(layout, studPose(0, 0, 0), [{ kind: "straight", count: 1 }]);
  layRun(layout, studPose(gapEnd, 0, 0), [{ kind: "straight", count: 1 }]);
  const plates = [
    plateRect(bundle.parts, ROAD_BASEPLATE_32, gapEnd / 2, centreOffset),
    plateRect(bundle.parts, ROAD_BASEPLATE_32, gapEnd / 2, -centreOffset),
  ];
  layout.setBands(everyBand(plateObstacles(...plates)));

  closesWithFewest(layout, endAt(layout, straightStuds, 0), endAt(layout, gapEnd, 0));
  expect(crossings(layout, bundle.parts, plates)).toEqual([]);
});

function plateClear(cells: ReadonlyArray<Set<number>>, rect: Rect): boolean {
  const [minX, minZ, maxX, maxZ] = rect;
  for (const piece of cells) {
    for (const key of piece) {
      const x = (Math.floor(key / RASTER_KEY_STRIDE) - RASTER_KEY_OFFSET + 0.5) * RASTER_CELL_LDU;
      const z = ((key % RASTER_KEY_STRIDE) - RASTER_KEY_OFFSET + 0.5) * RASTER_CELL_LDU;
      if (
        x > minX - CLEARANCE_MARGIN_LDU &&
        x < maxX + CLEARANCE_MARGIN_LDU &&
        z > minZ - CLEARANCE_MARGIN_LDU &&
        z < maxZ + CLEARANCE_MARGIN_LDU
      ) {
        return false;
      }
    }
  }
  return true;
}

it(
  "closes a half circle past a road plate set as tight to its outside as the stud grid allows, all the way round",
  async () => {
    const bundle = await trackAndRoadBundle();
    const straightStuds = Number(
      new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel).kit.straightStuds,
    );
    const sides: Run = [{ kind: "straight", count: 4 }];
    const halfCircle: Run = [{ kind: "turn", sign: 1, curves: HALF_TURN_CURVES }];
    const base = (): TrackDrawing => {
      const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
      layRun(layout, layRun(layout, layRun(layout, studPose(0, 0, 0), sides), halfCircle), sides);
      return layout;
    };
    const shape = base();
    const top = shape.openEnds().reduce((a, b) => (a.zLdu > b.zLdu ? a : b));
    const bottom = shape.openEnds().reduce((a, b) => (a.zLdu < b.zLdu ? a : b));
    const diameter = studsOf(top.zLdu - bottom.zLdu);
    layRun(shape, latticeEndPose(top), halfCircle);
    const cells = laidFootprints(shape, bundle.parts);
    const centreZ = diameter / 2;
    const reach = diameter + straightStuds;
    for (let step = 1; step < SWEEP_STEPS; step++) {
      const angle = Math.PI / 2 + (step * Math.PI) / SWEEP_STEPS;
      let rect: Rect | null = null;
      for (let t = diameter / 2; t <= reach && !rect; t++) {
        const candidate = plateRect(
          bundle.parts,
          ROAD_PLATE_16,
          Math.round(t * Math.cos(angle)),
          Math.round(centreZ + t * Math.sin(angle)),
        );
        if (plateClear(cells, candidate)) rect = candidate;
      }
      if (!rect) throw new Error(`no clear plate position at step ${step}`);
      const layout = base();
      layout.setBands(everyBand(plateObstacles(rect)));
      closesWithFewest(layout, endAt(layout, 0, diameter), endAt(layout, 0, 0));
      expect(crossings(layout, bundle.parts, [rect]), `plate at sweep step ${step}`).toEqual([]);
    }
  },
  SWEEP_TIMEOUT_MS,
);

const GROUND_BASEPLATE = "ldraw:3811";
const DUAL_ROAD_BASEPLATE = "ldraw:30225b";
const ROAD_CONTAINER_MODEL = "road-baseplates";
const BASEPLATE_ROW_MODEL = "baseplate-row";
const NORTH = 12;
const SOUTH = 4;

interface GroundItem {
  readonly placeable: Placeable;
  readonly x: number;
  readonly z: number;
  readonly yPlates?: number;
}

function blockSeen(block: TrackBlock | null | undefined) {
  if (!block) return null;
  return { code: block.code, on: block.subjects.map((subject) => subject.name ?? null) };
}

function placeGround(items: ReadonlyArray<GroundItem>): ReadonlyArray<PlacedModel> {
  const history = new EditHistory(new World());
  const placed = new PlacedChunks(
    new RecordingBackend(),
    new RecordingPlanScene(),
    undefined,
    layoutVolumesOn(link, new SnapShapes()),
  );
  const refs = items.map((item) => item.placeable);
  const refOf = (refId: number): Placeable => {
    const placeable = refs[refId];
    if (!placeable) throw new Error(`ground ref ${refId} is out of range`);
    return placeable;
  };
  items.forEach((item, refId) => {
    const edit = history.place({
      refId,
      colorId: item.placeable.worldColor,
      x: item.x,
      z: item.z,
      yPlates: item.yPlates ?? 0,
      rot: 0,
      layer: 0,
      group: null,
    });
    placed.apply(edit, refOf);
  });
  return placed.models();
}

async function loosePart(id: string): Promise<Placeable> {
  const bundle = await container.get(PART_BUNDLE_LOADER).load("standard", (part) => part.id === id);
  const index = bundle.parts.findIndex((part) => part.id === id);
  const part = bundle.parts[index];
  const color = part?.producedColor;
  if (!part || color === undefined) throw new Error(`${id} has no produced colour in the bundle`);
  return partPlaceable(
    testRoads,
    part,
    index,
    color,
    String(color),
    bundle.parts,
    new ColorTable(bundle),
    bundle.tablePlane.depthBelowTopLdu,
  );
}

function bandsOver(
  ground: ReadonlyArray<PlacedModel>,
  layout: TrackDrawing,
  pendingSeats: (range: readonly [number, number]) => boolean = (range) =>
    seatsPending(ground, range),
): SupportBandAt {
  return (lowPlates, highPlates) => {
    const [bottom, top] = layout.verticalRange();
    const band = [bottom + lowPlates * PLATE_LDU, top + highPlates * PLATE_LDU] as const;
    return { obstacles: trackObstacles(ground, band, NO_TRACK_PARTS), pending: pendingSeats(band) };
  };
}

function everyBand(obstacles: TrackObstacles): SupportBandAt {
  return () => ({ obstacles, pending: false });
}

async function trackOver(
  ground: ReadonlyArray<PlacedModel>,
  pendingSeats?: (range: readonly [number, number]) => boolean,
): Promise<TrackDrawing> {
  const bundle = await trackAndRoadBundle();
  const layout = trackLayout(bundle, settledNow);
  layout.setBands(bandsOver(ground, layout, pendingSeats));
  return layout;
}

function closureVerdict(
  layout: TrackDrawing,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
): ClosureState {
  const straights: Run = [{ kind: "straight", count: 2 }];
  layRun(layout, studPose(...from), straights);
  layRun(layout, studPose(...to), straights);
  const { view } = closeFrom(layout, endAt(layout, from[0], from[1]), endAt(layout, to[0], to[1]));
  return view?.closure ?? null;
}

async function roadBesideBaseplate() {
  const baseplate = await loosePart(GROUND_BASEPLATE);
  const road = await loosePart(ROAD_BASEPLATE_32);
  const side = baseplate.box.max[0] - baseplate.box.min[0];
  const ground = placeGround([
    { placeable: baseplate, x: 0, z: 0 },
    { placeable: road, x: side, z: 0 },
  ]);
  const sideStuds = side / STUD_LDU;
  return { ground, seam: sideStuds / 2, roadCentre: sideStuds, reach: sideStuds };
}

it("seats a closure on the studs of a road plate's sidewalk and the baseplate beside it, and keeps it off the roadway", async () => {
  const { ground, seam, roadCentre, reach } = await roadBesideBaseplate();

  const straddling = await trackOver(ground);
  const seamFrom = [seam, -reach, NORTH] as const;
  const seamTo = [seam, reach, SOUTH] as const;
  expect(closureVerdict(straddling, seamFrom, seamTo)).toBe("exact");
  expect(crossings(straddling, (await trackAndRoadBundle()).parts)).toEqual([]);

  const roadway = await trackOver(ground);
  expect(closureVerdict(roadway, [roadCentre, -reach, NORTH], [roadCentre, reach, SOUTH])).toBe(
    "blocked",
  );
});

it("counts the pieces of a held layout that would hang off a baseplate and the road plate beside it, and asks the layout engine once for all their anti-studs", async () => {
  const { ground, reach } = await roadBesideBaseplate();
  const layout = await trackOver(ground);
  layout.setSupport(await kitSupport(layout));
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const half = Number(layout.kit.straightStuds) / 2;
  const row = {
    pieces: [-1, 1, 3, 5, 7, 9].map((halves) => ({
      piece: straight,
      placement: studPose(halves * half, 0, 0),
    })),
    ends: [],
  };
  const asked = vi.spyOn(LayoutKernel.prototype, "trackDragQuery");
  onTestFinished(() => asked.mockRestore());
  const held = [0, half, -reach, 4 * reach].map((studs) => {
    asked.mockClear();
    const { hangs } = layout.snapArrangement(row, 0, null, studs * STUD_LDU, 0, 0);
    return { hangs, questions: asked.mock.calls.length };
  });

  expect(held).toEqual([
    { hangs: 3, questions: 1 },
    { hangs: 3, questions: 1 },
    { hangs: 4, questions: 1 },
    { hangs: 0, questions: 1 },
  ]);
});

async function acrossTheRow(
  item: Placeable,
  pendingSeats?: (range: readonly [number, number]) => boolean,
) {
  const ground = placeGround([{ placeable: item, x: 0, z: 0 }]);
  const [placed] = ground;
  if (!placed) throw new Error("nothing was placed");
  const layout = await trackOver(ground, pendingSeats);
  const plateSide = placed.box.maxX - placed.box.minX;
  const x = studsOf((placed.box.minX + placed.box.maxX) / 2);
  const fullPlateZ = studsOf(placed.box.maxZ - plateSide / 2);
  const reach = studsOf(plateSide);
  const straights: Run = [{ kind: "straight", count: 2 }];
  layRun(layout, studPose(x - reach, fullPlateZ, HALF_TURN_CURVES), straights);
  layRun(layout, studPose(x + reach, fullPlateZ, 0), straights);
  const { view, commit } = closeFrom(
    layout,
    endAt(layout, x - reach, fullPlateZ),
    endAt(layout, x + reach, fullPlateZ),
  );
  return {
    closure: view?.closure ?? null,
    refusal: commit.refusal,
    withheld: commit.withheld,
    joined: commit.joined,
    laidSome: commit.laid > 0,
  };
}

it("never seats a join on a model's pending studs: it lays the stroke and withholds only the join, pending studs are no seats at all, and the same join seats once the checked studs land", async () => {
  const { pending, checked } = await fixtureModelChecks(BASEPLATE_ROW_MODEL);
  expect(await acrossTheRow(checked)).toMatchObject({
    closure: "exact",
    joined: true,
    laidSome: true,
  });
  expect(await acrossTheRow(pending)).toEqual({
    closure: "pending",
    refusal: null,
    withheld: "pending",
    joined: false,
    laidSome: true,
  });
  expect(await acrossTheRow(pending, () => false)).toEqual({
    closure: "blocked",
    refusal: null,
    withheld: "unsupported",
    joined: false,
    laidSome: true,
  });
});

it("judges a road plate inside a model by the same geometry as one placed alone", async () => {
  const alone = await loosePart(DUAL_ROAD_BASEPLATE);
  const roadContainer = await fixtureModel(ROAD_CONTAINER_MODEL);
  const plateSide = alone.box.max[0] - alone.box.min[0];
  const verdicts = async (item: Placeable) => {
    const ground = placeGround([{ placeable: item, x: 0, z: 0 }]);
    const [placed] = ground;
    if (!placed) throw new Error("nothing was placed");
    const centreX = studsOf((placed.box.minX + placed.box.maxX) / 2);
    const centreZ = studsOf(placed.box.minZ + plateSide / 2);
    const halfSide = studsOf(plateSide / 2);
    const across = closureVerdict(
      await trackOver(ground),
      [centreX - 2 * halfSide, centreZ, HALF_TURN_CURVES],
      [centreX + 2 * halfSide, centreZ, 0],
    );
    const besideX = studsOf(placed.box.minX) - halfSide / 4;
    const beside = closureVerdict(
      await trackOver(ground),
      [besideX, centreZ - 2 * halfSide, NORTH],
      [besideX, centreZ + 2 * halfSide, SOUTH],
    );
    return { across, beside };
  };

  const loose = await verdicts(alone);
  expect(loose).toEqual({ across: "blocked", beside: "exact" });
  expect(await verdicts(roadContainer)).toEqual(loose);
});

const RANDOM_STROKES = 40;
const STROKE_SEED = 20261120;
const QUARTER_TURN_DEGREES = 90;

function curveRadiusStuds(layout: TrackDrawing): number {
  const chord = zeta16ToStuds(layout.kit.left.delta);
  return Math.hypot(chord.x, chord.z) / (2 * Math.sin(Math.PI / FULL_TURN_CURVES));
}

function randomStroke(random: () => number, minRadius: number): StudPoint[] {
  let heading = Math.floor(random() * 4) * QUARTER_TURN_DEGREES;
  let at: StudPoint = [0, 0];
  const parts: StudPoint[][] = [[at]];
  const segments = 2 + Math.floor(random() * 3);
  for (let s = 0; s < segments; s++) {
    const radians = (heading * Math.PI) / 180;
    if (random() < 0.4) {
      const length = 16 + random() * 64;
      const to: StudPoint = [
        at[0] + length * Math.cos(radians),
        at[1] + length * Math.sin(radians),
      ];
      parts.push(linePoints(at, to));
      at = to;
      continue;
    }
    const radius = minRadius * (1 + 2 * random());
    const side = random() < 0.5 ? 1 : -1;
    const sweep = side * (30 + random() * 90);
    const centre: StudPoint = [
      at[0] - side * radius * Math.sin(radians),
      at[1] + side * radius * Math.cos(radians),
    ];
    const from = heading - side * QUARTER_TURN_DEGREES;
    const arc = arcPoints(centre, radius, from, from + sweep);
    parts.push(arc);
    at = arc.at(-1) ?? at;
    heading += sweep;
  }
  return chained(...parts);
}

function strokeLengthStuds(points: ReadonlyArray<StudPoint>): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1] ?? [0, 0];
    const [bx, bz] = points[i] ?? [0, 0];
    length += Math.hypot(bx - ax, bz - az);
  }
  return length;
}

function centrelineStuds(routes: ReadonlyArray<TrackRouteView>): number {
  return routes.reduce((sum, { from, to }) => {
    const chord = Math.hypot(to.xLdu - from.xLdu, to.zLdu - from.zLdu) / STUD_LDU;
    const turn = Math.abs(
      Math.atan2(
        Math.sin(to.headingRadians - from.headingRadians - Math.PI),
        Math.cos(to.headingRadians - from.headingRadians - Math.PI),
      ),
    );
    return sum + (turn === 0 ? chord : (chord * turn) / (2 * Math.sin(turn / 2)));
  }, 0);
}

it(
  "lays any drawable stroke along itself: no piece strays half a straight from it, and it lays no more than the stroke's length and one piece",
  async () => {
    const bundle = await trackAndRoadBundle();
    const probe = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const halfStraight = Number(probe.kit.straightStuds) / 2;
    const longestPiece = Math.max(...kitPieceLengthsStuds(bundle));
    const random = seeded(STROKE_SEED);
    const faults: string[] = [];
    for (let trial = 0; trial < RANDOM_STROKES; trial++) {
      const points = byHand(randomStroke(random, curveRadiusStuds(probe)), random() * 2 * Math.PI);
      const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
      const stroke = drawStroke(layout, points);
      const length = strokeLengthStuds(points);
      const laidLength = centrelineStuds(stroke.laid);
      if (stroke.commit.laid === 0) faults.push(`stroke ${trial} laid nothing`);
      if (laidLength > length + longestPiece) {
        faults.push(`stroke ${trial} laid ${laidLength.toFixed(1)} of ${length.toFixed(1)} studs`);
      }
      const worst = furthestFromStroke(stroke);
      if (worst > halfStraight) faults.push(`stroke ${trial} strays ${worst.toFixed(1)} studs`);
      const end = runEnd(stroke.laid);
      const [lastX, lastZ] = points.at(-1) ?? [0, 0];
      const reached = end
        ? Math.hypot(end.xLdu / STUD_LDU - lastX, end.zLdu / STUD_LDU - lastZ)
        : Number.POSITIVE_INFINITY;
      if (stroke.commit.blocked === null && reached > longestPiece) {
        faults.push(`stroke ${trial} ends ${reached.toFixed(1)} studs from its last point`);
      }
    }
    expect(faults).toEqual([]);
  },
  SWEEP_TIMEOUT_MS,
);

type TrackBundle = Awaited<ReturnType<typeof trackAndRoadBundle>>;

function kitPieceLengthsStuds(bundle: TrackBundle): ReadonlyArray<number> {
  const probe = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  return probe.kitParts().map((part) => {
    const alone = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    layPiece(alone, part.catalogIndex, studPose(0, 0, 0));
    return centrelineStuds(alone.routes());
  });
}

const CUSTOM_BRICK = "brick-2x4";
const WALL_X_STUDS = 100;
const WALL_HALF_STUDS = 48;
const BRICK_STEP_STUDS = 4;
const REFUSED_GHOST_COLOR = 4;

interface CrossingCase {
  readonly name: string;
  readonly ground: () => Promise<ReadonlyArray<PlacedModel>>;
  readonly track: (layout: TrackDrawing) => void;
  readonly stroke: (layout: TrackDrawing) => ReadonlyArray<StudPoint>;
  readonly blocked: { readonly code: TrackBlock["code"]; readonly on: ReadonlyArray<string> };
}

async function brickWall(
  xStuds = WALL_X_STUDS,
  [from, to]: StudPoint = [-WALL_HALF_STUDS, WALL_HALF_STUDS],
): Promise<ReadonlyArray<PlacedModel>> {
  const brick = await fixtureModel(CUSTOM_BRICK);
  const items: GroundItem[] = [];
  for (let z = from; z <= to; z += BRICK_STEP_STUDS) {
    items.push({ placeable: brick, x: xStuds * STUD_LDU, z: z * STUD_LDU });
  }
  return placeGround(items);
}

function groundRects(models: ReadonlyArray<PlacedModel>): ReadonlyArray<Rect> {
  return models.map((model) => [model.box.minX, model.box.minZ, model.box.maxX, model.box.maxZ]);
}

const CROSSING_CASES: ReadonlyArray<CrossingCase> = [
  {
    name: "track laid across the stroke",
    ground: async () => [],
    track: (layout) =>
      layRun(layout, studPose(WALL_X_STUDS, -WALL_HALF_STUDS, SOUTH), [
        { kind: "straight", count: 6 },
      ]),
    stroke: () => linePoints([0, 0], [2 * WALL_X_STUDS, 0]),
    blocked: { code: TRACK_REASON.crossesPiece, on: ["Train Track 9V Straight"] },
  },
  {
    name: "a custom building of 2x4 bricks",
    ground: brickWall,
    track: () => {},
    stroke: () => byHand(linePoints([0, 0], [2 * WALL_X_STUDS, 0]), 0.7),
    blocked: { code: TRACK_REASON.runsInto, on: [CUSTOM_BRICK] },
  },
  {
    name: "the stroke's own run, drawn round past its start",
    ground: async () => [],
    track: () => {},
    stroke: (layout) => {
      const radius = 1.5 * curveRadiusStuds(layout);
      return arcPoints([0, radius], radius, -90, 360);
    },
    blocked: { code: TRACK_REASON.crossesRun, on: [] },
  },
];

it("fills a held piece's plan glyph in the picked system's own colour, and again when another colour of that system is picked", async () => {
  const bundle = await trackAndRoadBundle();
  const colors = new ColorTable(bundle);
  const layout = new TrackDrawing(bundle, bundle.parts, colors, ...onKernel);
  const recoloured = layout
    .brushes()
    .find((brush) => brush.key !== brush.id && brush.color !== null);
  const piece = recoloured?.pieces[0];
  if (recoloured === undefined || piece === undefined) {
    throw new Error("no track system in the bundle comes in a second colour");
  }
  const picked = layout.brushes().filter((brush) => brush.id === recoloured.id);
  const held = layout.arrangementOfPiece(piece);
  const filled = picked.map((brush) => {
    layout.useBrush(brush.key);
    const { glyphs } = layout.arrangementGhost(held, POSE16_IDENTITY, 0, false);
    return colors.codeAt(glyphs.partColors?.[0] ?? -1);
  });

  expect(filled).toEqual(picked.map((brush) => brush.color));
});

it("stops a stroke before the first piece that would cross track, a custom building or itself, names it, and shows that piece red", async () => {
  const bundle = await trackAndRoadBundle();
  const observed = [];
  for (const crossing of CROSSING_CASES) {
    const colors = new ColorTable(bundle);
    const layout = new TrackDrawing(bundle, bundle.parts, colors, ...onKernel);
    const ground = await crossing.ground();
    layout.setBands(bandsOver(ground, layout));
    crossing.track(layout);
    const before = layout.pieceCount;
    const { view, ghost, commit } = drawStroke(layout, crossing.stroke(layout));
    const refused = ghost?.instances.colorIndex[commit.laid] ?? -1;
    observed.push({
      name: crossing.name,
      shown: blockSeen(view?.blocked),
      named: blockSeen(commit.blocked),
      laidAsShown: commit.laid === view?.pieces && layout.pieceCount - before === commit.laid,
      laidSome: commit.laid > 0,
      ghostHasTheRefusedPiece: ghost?.instances.count === commit.laid + 1,
      refusedColor: colors.codeAt(refused),
      crossings: crossings(layout, bundle.parts, groundRects(ground)),
    });
  }
  expect(observed).toEqual(
    CROSSING_CASES.map((crossing) => ({
      name: crossing.name,
      shown: crossing.blocked,
      named: crossing.blocked,
      laidAsShown: true,
      laidSome: true,
      ghostHasTheRefusedPiece: true,
      refusedColor: REFUSED_GHOST_COLOR,
      crossings: [],
    })),
  );
});

function eastEnd(layout: TrackDrawing): Pose16 {
  const east = layout.endPoses().find((end) => end.heading === 0);
  if (!east) throw new Error("the carried straight has no end facing east");
  return east;
}

function shifted(pose: Pose16, x: bigint, z: bigint, heading: number): Pose16 {
  return pose16(addZeta16(pose.position, zeta16([x, 0n, 0n, 0n, z, 0n, 0n, 0n])), heading);
}

it("closes onto the open end of track a model carries, and runs no join through carried track of any system", async () => {
  const bundle = await trackAndRoadBundle();
  const carrying = (id: string) => {
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    layout.syncHeld(
      [
        {
          catalogIndex: bundle.trackCatalog.pieces.findIndex((piece) => piece.id === id),
          placement: studPose(0, 0, 0),
          yPlates: 0,
          instance: 0,
          frame: WORLD_TRACK_FRAME,
        },
      ],
      [carrierAtOrigin(1)],
    );
    return layout;
  };
  const joining = carrying(NINE_VOLT_STRAIGHT);
  const gap = layMoves(eastEnd(joining), [joining.kit.straight, joining.kit.straight]).end;
  layRun(joining, gap, [{ kind: "straight", count: 3 }]);
  focusAt(joining, gap);
  const offered = joining.extension.view();
  const closed = extend(joining, null);

  const throughCarried = [NINE_VOLT_STRAIGHT, PLASTIC_STRAIGHT].map((carried) => {
    const across = carrying(carried);
    const east = eastEnd(across);
    const below = shifted(east, -8n, -40n, NORTH);
    layRun(across, below, [{ kind: "straight", count: 2 }]);
    layRun(across, shifted(east, -8n, 40n, SOUTH), [{ kind: "straight", count: 2 }]);
    focusAt(across, below);
    const choices = across.extension.view()?.choices ?? [];
    return {
      carried,
      offered: choices.length > 0,
      joinsThrough: choices.some(
        (choice) =>
          choice.kind === "join" &&
          choice.straights === 5 &&
          choice.curves === 0 &&
          choice.blocked === null,
      ),
    };
  });

  expect(offered?.choices[offered.index]).toEqual({
    kind: "join",
    straights: 2,
    curves: 0,
    joinsEnd: true,
    blocked: null,
  });
  expect(closed).toBe(true);
  expect(joining.openEnds()).toHaveLength(2);
  expect(joining.joinedPairs()).toBe(joining.pieceCount);
  expect(throughCarried).toEqual([
    { carried: NINE_VOLT_STRAIGHT, offered: true, joinsThrough: false },
    { carried: PLASTIC_STRAIGHT, offered: true, joinsThrough: false },
  ]);
});

const TILED_PLAZA = "Tiled plaza";

async function kitSupport(layout: TrackDrawing): Promise<TrackSupport> {
  const loader = container.get(PART_BUNDLE_LOADER);
  const shapes = container.get(SNAP_SHAPES);
  const { parts, trackShapes } = await trackAndRoadBundle();
  const undersides = new Map<number, TrackUnderside>();
  const studs = new Map<number, TrackStuds>();
  for (const kit of layout.pieceParts()) {
    const part = parts[kit.partIndex];
    if (!part) throw new Error(`kit part index ${kit.partIndex} is not in the bundle`);
    const loaded = await loader.readPartConnectors("standard", part.id);
    if (loaded.kind !== "loaded") throw new Error(`${part.id} has no connector record`);
    const table = ConnectorTable.fromColumns(loaded.connectors, shapes, part.id);
    undersides.set(kit.catalogIndex, undersideOf(table, part.boundsMin[1]));
    const surface = trackShapes.find((shape) => shape.piece === kit.piece.id)?.studSurface;
    if (surface) studs.set(kit.catalogIndex, surfaceStudsOf(table, surface.y, shapes));
  }
  return new TrackSupport(undersides, studs);
}

async function roadPlateGround() {
  const road = await loosePart(ROAD_BASEPLATE_32);
  const ground = placeGround([{ placeable: road, x: 0, z: 0 }]);
  const [plate] = ground;
  if (!plate || !road.road) throw new Error("the road plate has no road surface");
  return { ground, plate, surface: road.road };
}

function unsupportedOf(layout: TrackDrawing) {
  return layout.supportVerdicts().unsupported.map(({ piece, block }) => {
    const on =
      block?.code === TRACK_REASON.onStudlessTop || block?.code === TRACK_REASON.runsInto
        ? block.subjects[0]?.name
        : undefined;
    return { piece, on: on ?? null };
  });
}

it("counts a piece unsupported only when no anti-stud has a stud under it: half on a road plate's sidewalk is supported, wholly on its roadway is not", async () => {
  const { ground, plate } = await roadPlateGround();
  const layout = await trackOver(ground);
  layout.setSupport(await kitSupport(layout));
  const seats = studSeats(ground, layout.verticalRange()[0]);
  const centreZ = studsOf((plate.box.minZ + plate.box.maxZ) / 2);
  let roadwayEdge = Math.ceil(plate.box.minX / STUD_LDU);
  while (seats.has(cellKey(roadwayEdge, centreZ))) roadwayEdge++;
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  layPiece(layout, straight, studPose(roadwayEdge, centreZ + halfLength, NORTH));
  layPiece(
    layout,
    straight,
    studPose(studsOf((plate.box.minX + plate.box.maxX) / 2), centreZ + halfLength, NORTH),
  );

  expect(unsupportedOf(layout)).toEqual([{ piece: 1, on: plate.placeable.label }]);
});

it("asks the layout engine once about all the anti-studs of a laid piece, on a road plate's roadway and half off the plate", async () => {
  const { ground, plate } = await roadPlateGround();
  const layout = await trackOver(ground);
  layout.setSupport(await kitSupport(layout));
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const centreX = studsOf((plate.box.minX + plate.box.maxX) / 2);
  const inside = studsOf(plate.box.maxZ) - halfLength;
  const asked = vi.spyOn(LayoutKernel.prototype, "trackDragQuery");
  onTestFinished(() => asked.mockRestore());
  const judged = [inside, inside + halfLength].map((centreZ) => {
    layPiece(layout, straight, studPose(centreX, centreZ + halfLength, NORTH));
    asked.mockClear();
    const unsupported = unsupportedOf(layout);
    layout.applyTrack(layout.removal(0));
    return { unsupported, questions: asked.mock.calls.length };
  });

  expect(judged).toEqual([
    { unsupported: [{ piece: 0, on: plate.placeable.label }], questions: 1 },
    { unsupported: [], questions: 1 },
  ]);
});

it("judges raised track by the band at its own height, with no table under it: a carried straight half on a raised road plate's roadway and half over air is unsupported, and so is one wholly over air", async () => {
  const road = await loosePart(ROAD_BASEPLATE_32);
  const raisedPlates = 3;
  const ground = placeGround([{ placeable: road, x: 0, z: 0, yPlates: raisedPlates }]);
  const [plate] = ground;
  if (!plate) throw new Error("the road plate wasn't placed");
  const layout = await trackOver(ground);
  layout.setSupport(await kitSupport(layout));
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const roadwayX = studsOf((plate.box.minX + plate.box.maxX) / 2);
  const plateEdgeZ = studsOf(plate.box.maxZ);
  layout.syncHeld(
    [plateEdgeZ - halfLength, plateEdgeZ + 4 * halfLength].map((z, instance) => ({
      catalogIndex: straight,
      placement: studPose(roadwayX, z, SOUTH),
      yPlates: raisedPlates,
      instance,
      frame: WORLD_TRACK_FRAME,
    })),
    [carrierAtOrigin(2)],
  );

  expect(unsupportedOf(layout)).toEqual([
    { piece: 0, on: plate.placeable.label },
    { piece: 1, on: null },
  ]);
});

it("judges track carried in a run frame at its framed pose: the frame's offset puts one straight across the roadway, which is unsupported, and moves the other off the plate onto bare ground", async () => {
  const { ground, plate } = await roadPlateGround();
  const layout = await trackOver(ground);
  layout.setSupport(await kitSupport(layout));
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const centreZ = studsOf((plate.box.minZ + plate.box.maxZ) / 2);
  const acrossRoadway = studsOf((plate.box.minX + plate.box.maxX) / 2) - halfLength;
  const shiftStuds = studsOf(plate.box.maxX - plate.box.minX) + 4 * halfLength;
  const runFrame = { id: WORLD_TRACK_FRAME.id + 1, xLdu: -shiftStuds * STUD_LDU + 0.3, zLdu: 0 };
  layout.syncHeld(
    [acrossRoadway + shiftStuds, acrossRoadway].map((x, instance) => ({
      catalogIndex: straight,
      placement: studPose(x, centreZ, 0),
      yPlates: 0,
      instance,
      frame: runFrame,
    })),
    [carrierAtOrigin(2)],
  );

  expect(unsupportedOf(layout)).toEqual([{ piece: 0, on: plate.placeable.label }]);
});

const RAMP_UP_PLATES = 3;
const BRICK_FLOOR_STEP_STUDS = 2;
const BRICK_FLOOR_MARGIN_STUDS = 6;

function endStuds(pose: Pose16) {
  return zeta16ToStuds(pose.position);
}

function floorFrom(studs: ReadonlyArray<number>): number {
  return Math.floor(Math.min(...studs)) - BRICK_FLOOR_MARGIN_STUDS;
}

function floorTo(studs: ReadonlyArray<number>): number {
  return Math.ceil(Math.max(...studs)) + BRICK_FLOOR_MARGIN_STUDS;
}

function brickFloor(brick: Placeable, ends: ReadonlyArray<Pose16>): GroundItem[] {
  const xs = ends.map((end) => endStuds(end).x);
  const zs = ends.map((end) => endStuds(end).z);
  const items: GroundItem[] = [];
  for (let x = floorFrom(xs); x <= floorTo(xs); x += BRICK_FLOOR_STEP_STUDS) {
    for (let z = floorFrom(zs); z <= floorTo(zs); z += BRICK_FLOOR_STEP_STUDS) {
      items.push({ placeable: brick, x: x * STUD_LDU, z: z * STUD_LDU });
    }
  }
  return items;
}

async function rampUpToLevel() {
  const [baseplate, brick] = await Promise.all([
    loosePart(GROUND_BASEPLATE),
    fixtureModel(CUSTOM_BRICK),
  ]);
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  layout.setSupport(await kitSupport(layout));
  const onBaseplate: GroundItem = { placeable: baseplate, x: 0, z: 0 };
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const ramp = layAt(layout, studPose(-4, 0, 0), 0, RAMP_UP_PLATES);
  const highEnd = layout.endPoses().find((_, end) => layout.endHeight(end) === RAMP_UP_PLATES);
  if (!highEnd) throw new Error("the ramp has no open end at its top");
  layout.applyTrack(
    layout.arrangementChange(layout.arrangementOfPiece(straight), highEnd, RAMP_UP_PLATES),
  );
  const level = ramp + 1;
  const levelEnds = [0, 1].map((c) => layout.connectorPose(straight, highEnd, c));
  return { layout, onBaseplate, brick, ramp, level, highEnd, levelEnds };
}

it("rests a ramp's end on the level piece it joins while that piece is held, and on studs at that end's height without one, and tilts it otherwise; while the stud seats at a band are pending, the pieces judged there, and a ramp resting on one of them, are unmeasured and the others keep their verdicts", async () => {
  const { layout, onBaseplate, brick, ramp, level, highEnd, levelEnds } = await rampUpToLevel();
  const verdicts = (items: ReadonlyArray<GroundItem>, pendingPlates: number | null = null) => {
    const pendingBottom = layout.verticalRange()[0] + (pendingPlates ?? 0) * PLATE_LDU;
    const pending =
      pendingPlates === null
        ? undefined
        : ([bottom]: readonly [number, number]) => bottom === pendingBottom;
    layout.setBands(bandsOver(placeGround(items), layout, pending));
    return layout.supportVerdicts();
  };

  const onBricks = verdicts([onBaseplate, ...brickFloor(brick, levelEnds)]);
  const levelSeatsPending = verdicts(
    [onBaseplate, ...brickFloor(brick, levelEnds)],
    RAMP_UP_PLATES,
  );
  const groundSeatsPending = verdicts([onBaseplate, ...brickFloor(brick, levelEnds)], 0);
  const overAir = verdicts([onBaseplate]);
  layout.applyTrack(layout.removal(level));
  const rampAlone = verdicts([onBaseplate]);
  const onStudsAlone = verdicts([onBaseplate, ...brickFloor(brick, [highEnd])]);

  expect(layout.openEnds()).toHaveLength(2);
  expect(onBricks).toEqual({ unsupported: [], unmeasured: [] });
  expect(levelSeatsPending).toEqual({ unsupported: [], unmeasured: [level, ramp] });
  expect(groundSeatsPending).toEqual({ unsupported: [], unmeasured: [ramp] });
  expect(overAir).toEqual({
    unsupported: [
      { piece: level, block: null, tilted: false },
      { piece: ramp, block: null, tilted: true },
    ],
    unmeasured: [],
  });
  expect(rampAlone).toEqual({
    unsupported: [{ piece: ramp, block: null, tilted: true }],
    unmeasured: [],
  });
  expect(onStudsAlone).toEqual({ unsupported: [], unmeasured: [] });
});

it("keeps the verdict on a ramp open after a lift while the studs under the level piece it joins are still loading, unless the ramp's own end has studs", async () => {
  const { layout, onBaseplate, brick, ramp, highEnd, levelEnds } = await rampUpToLevel();
  const rampAfterLift = (
    staying: ReadonlyArray<GroundItem>,
    underLevel: ReadonlyArray<GroundItem>,
    levelSeatsPending: boolean,
  ) => {
    const ground = placeGround([onBaseplate, ...staying]);
    layout.setBands(
      bandsOver(placeGround([onBaseplate, ...underLevel]), layout, () => levelSeatsPending),
    );
    return layout.supportAfter([ramp], (range) => ({
      obstacles: trackObstacles(ground, range, NO_TRACK_PARTS),
      pending: false,
    }));
  };
  const levelFloor = brickFloor(brick, levelEnds);

  expect(rampAfterLift([], [], true)).toEqual({ kind: "pending" });
  expect(rampAfterLift([], [], false)).toEqual({ kind: "lost", piece: ramp });
  expect(rampAfterLift([], levelFloor, false)).toEqual({ kind: "kept" });
  expect(rampAfterLift(brickFloor(brick, [highEnd]), [], true)).toEqual({ kind: "kept" });
});

const REACH_SEED = 581;
const REACH_LAYOUTS = 160;
const REACH_TILES = 4;
const REACH_PLATES = 9;
const REACH_PIECES = 2;
const REACH_RAISED_PLATES = 3;
const REACH_EDGE_STUDS = 4;
const HEADINGS = 16;
const TILE_STUDS = 32;

interface PieceSpot {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
}

function pieceSpot(
  ground: ReadonlyArray<PlacedModel>,
  random: () => number,
  spanStuds: number,
): PieceSpot {
  const plate = ground[Math.floor(random() * ground.length)];
  if (!plate || random() < 0.5) {
    return {
      x: Math.floor(random() * spanStuds),
      z: Math.floor(random() * spanStuds),
      yPlates: random() < 0.25 ? REACH_RAISED_PLATES : 0,
    };
  }
  const { box } = plate;
  const across = Math.floor(random() * (2 * REACH_EDGE_STUDS + 1)) - REACH_EDGE_STUDS;
  const minEdge = random() < 0.5;
  const alongX = studsOf(box.minX) + Math.floor(random() * studsOf(box.maxX - box.minX));
  const alongZ = studsOf(box.minZ) + Math.floor(random() * studsOf(box.maxZ - box.minZ));
  const edgeX = studsOf(minEdge ? box.minX : box.maxX) + across;
  const edgeZ = studsOf(minEdge ? box.minZ : box.maxZ) + across;
  const acrossX = random() < 0.5;
  return {
    x: acrossX ? edgeX : alongX,
    z: acrossX ? alongZ : edgeZ,
    yPlates: plate.handle.yPlates,
  };
}

function bandsReaching(ground: ReadonlyArray<PlacedModel>, layout: TrackDrawing): SupportBandAt {
  return (lowPlates, highPlates, reach) => {
    const [bottom, top] = layout.verticalRange();
    const band = [bottom + lowPlates * PLATE_LDU, top + highPlates * PLATE_LDU] as const;
    const reaches = reach === null ? EVERY_MODEL : (model: PlacedModel) => reach.reaches(model.box);
    return {
      obstacles: trackObstacles(ground, band, NO_TRACK_PARTS, reaches),
      pending: seatsPending(ground, band),
    };
  };
}

it(
  "judges support from only the models its track reaches exactly as from the whole layout, over random plates, heights, headings, plate edges and run frames",
  async () => {
    const random = seeded(REACH_SEED);
    const bundle = await trackAndRoadBundle();
    const [road, baseplate] = await Promise.all([
      loosePart(ROAD_BASEPLATE_32),
      loosePart(GROUND_BASEPLATE),
    ]);
    const whole = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const near = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const support = await kitSupport(whole);
    whole.setSupport(support);
    near.setSupport(support);
    const pieces = [NINE_VOLT_STRAIGHT, NINE_VOLT_CURVE].map((id) => placeableIndex(whole, id));
    const span = REACH_TILES * TILE_STUDS;
    const kinds = new Set<string>();
    for (let l = 0; l < REACH_LAYOUTS; l++) {
      const tiles = Array.from({ length: REACH_TILES * REACH_TILES }, (_, tile) => tile)
        .map((tile) => ({ tile, order: random() }))
        .toSorted((a, b) => a.order - b.order)
        .slice(0, REACH_PLATES);
      const ground = placeGround(
        tiles.map(({ tile }) => ({
          placeable: random() < 0.5 ? road : baseplate,
          x: ((tile % REACH_TILES) * TILE_STUDS + TILE_STUDS / 2) * STUD_LDU,
          z: (Math.floor(tile / REACH_TILES) * TILE_STUDS + TILE_STUDS / 2) * STUD_LDU,
          yPlates: random() < 0.25 ? REACH_RAISED_PLATES : 0,
        })),
      );
      whole.setBands(bandsOver(ground, whole));
      near.setBands(bandsReaching(ground, near));
      const held = Array.from({ length: REACH_PIECES }, (_, instance) => {
        const spot = pieceSpot(ground, random, span);
        return {
          catalogIndex: pieces[Math.floor(random() * pieces.length)] ?? 0,
          placement: studPose(spot.x, spot.z, Math.floor(random() * HEADINGS)),
          yPlates: spot.yPlates,
          instance,
          frame:
            random() < 0.25
              ? { id: WORLD_TRACK_FRAME.id + 1 + instance, xLdu: random() * STUD_LDU, zLdu: 0.3 }
              : WORLD_TRACK_FRAME,
        };
      });
      whole.syncHeld(held, [carrierAtOrigin(held.length)]);
      near.syncHeld(held, [carrierAtOrigin(held.length)]);
      const verdicts = unsupportedOf(whole);
      expect(unsupportedOf(near)).toEqual(verdicts);
      for (const { on } of verdicts) kinds.add(on ?? "over air");
      if (verdicts.length < held.length) kinds.add("supported");
    }
    expect([...kinds].toSorted()).toEqual(["supported", "over air", road.label].toSorted());
  },
  SWEEP_TIMEOUT_MS,
);

it("finds a level crossing over any road cell at the bed, a tiled plaza's as much as a roadway's, and reports track on either unsupported unless it's seated", async () => {
  const { ground, plate, surface } = await roadPlateGround();
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const range = layout.verticalRange();
  const roadObstacles = trackObstacles(ground, range, NO_TRACK_PARTS);
  const side = plate.box.maxX - plate.box.minX;
  const plaza: Rect = [
    plate.box.maxX + side,
    plate.box.minZ,
    plate.box.maxX + 2 * side,
    plate.box.maxZ,
  ];
  layout.setBands(
    everyBand({
      ...roadObstacles,
      rects: Float64Array.from([...roadObstacles.rects, ...plaza]),
      owners: Int32Array.from([...roadObstacles.owners, roadObstacles.blockers.length]),
      unseated: Uint8Array.from([...roadObstacles.unseated, 1]),
      blockers: [
        ...roadObstacles.blockers,
        { kind: "core:placement", id: "plaza", name: TILED_PLAZA },
      ],
    }),
  );
  layout.setSupport(await kitSupport(layout));
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const centreZ = studsOf((plate.box.minZ + plate.box.maxZ) / 2);
  const acrossRoadway = studsOf((plate.box.minX + plate.box.maxX) / 2) - halfLength;
  const acrossPlaza = studsOf((plaza[0] + plaza[2]) / 2) - halfLength;
  layPiece(layout, straight, studPose(acrossRoadway, centreZ, 0));
  layPiece(layout, straight, studPose(acrossPlaza, centreZ, 0));
  const { levelCrossing } = await container.get(PART_BUNDLE_LOADER).loadIndex("standard");
  const railTops = new Map(
    levelCrossing.systems.map((system) => [system.system, system.railTopLdu]),
  );
  const road = { id: 0, x: plate.handle.x, z: plate.handle.z, yLdu: 0, rot: 0, surface };
  const roadwayTop = surface.topSixteenths[surface.road.indexOf(1)] ?? 0;
  const tiledPlaza = {
    id: 1,
    x: (plaza[0] + plaza[2]) / 2,
    z: (plaza[1] + plaza[3]) / 2,
    yLdu: 0,
    rot: 0,
    surface: {
      ...surface,
      topSixteenths: new Int32Array(surface.topSixteenths.length).fill(roadwayTop),
      studSixteenths: new Int32Array(surface.studSixteenths.length).fill(NO_STUD),
      road: new Uint8Array(surface.road.length).fill(1),
    },
  };
  const tracks = layout.crossingPieces().map((piece) => ({
    outline: piece.outline,
    bedLdu: piece.bedLdu,
    railTopLdu: railTops.get(piece.system) ?? Number.NaN,
  }));
  const found = levelCrossings([road, tiledPlaza], tracks, []);

  expect(unsupportedOf(layout)).toEqual([
    { piece: 0, on: plate.placeable.label },
    { piece: 1, on: TILED_PLAZA },
  ]);
  expect(found.map((crossing) => crossing.tracks).toSorted()).toEqual([[0], [1]]);
});

it("lays the stroke and withholds only the join when no supported closure reaches the end, reports it unsupported, and joins when a supported closure exists, half on studs included", async () => {
  const { ground, seam, roadCentre, reach } = await roadBesideBaseplate();
  const seats = studSeats(ground, 0);
  let roadwayEdge = seam;
  while (seats.has(cellKey(roadwayEdge, 0))) roadwayEdge++;
  const straights: Run = [{ kind: "straight", count: 2 }];
  const across = async (x: number) => {
    const layout = await trackOver(ground);
    layout.setSupport(await kitSupport(layout));
    layRun(layout, studPose(x, -reach, NORTH), straights);
    layRun(layout, studPose(x, reach, SOUTH), straights);
    const before = layout.pieceCount;
    const { view, commit } = closeFrom(layout, endAt(layout, x, -reach), endAt(layout, x, reach));
    return {
      closure: view?.closure ?? null,
      withheld: commit.withheld,
      joined: commit.joined,
      laidSome: commit.laid > 0,
      unsupportedLaid: unsupportedOf(layout).filter(({ piece }) => piece >= before).length > 0,
    };
  };

  expect(await across(seam)).toEqual({
    closure: "exact",
    withheld: null,
    joined: true,
    laidSome: true,
    unsupportedLaid: false,
  });
  expect(await across(roadwayEdge)).toEqual({
    closure: "exact",
    withheld: null,
    joined: true,
    laidSome: true,
    unsupportedLaid: false,
  });
  expect(await across(roadCentre)).toEqual({
    closure: "blocked",
    withheld: "unsupported",
    joined: false,
    laidSome: true,
    unsupportedLaid: true,
  });
});

it("reports unsupported track inside a plan as a plan issue, so the plan isn't Valid", async () => {
  const { ground, plate } = await roadPlateGround();
  const layout = await trackOver(ground);
  layout.setSupport(await kitSupport(layout));
  const centreZ = studsOf((plate.box.minZ + plate.box.maxZ) / 2);
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  layPiece(
    layout,
    straight,
    studPose(studsOf((plate.box.minX + plate.box.maxX) / 2) - halfLength, centreZ, 0),
  );
  const plans = container.get(PLAN_SERVICE);
  const planId = planWithTable(plans, "Road table");
  const delta = new PlanDelta();
  writeFullRebuild(delta, ground, layout);
  plans.apply(delta);
  layout.setBands(bandsOver(ground, layout));
  const unsupported = layout.supportVerdicts().unsupported.map(({ piece }) => piece);
  const noCarriers = { notHeld: new Set<number>(), unmeasured: new Set<number>() };
  plans.setUnsupported(
    { notHeld: new Set(unsupported), unmeasured: new Set() },
    new Set(),
    noCarriers,
  );
  const flagged = plans.issues(planId).filter((issue) => issue.rule === "unsupported");
  plans.setUnsupported(noCarriers, new Set(), noCarriers);
  const cleared = plans.issues(planId).filter((issue) => issue.rule === "unsupported");
  plans.removePlan(planId);

  expect(unsupported).toEqual([0]);
  expect(flagged).toHaveLength(1);
  expect(cleared).toEqual([]);
});

function farEnd(layout: TrackDrawing): TrackEndView {
  const end = layout.openEnds().find((open) => open.xLdu > 0);
  if (!end) throw new Error("the run has no far end");
  return end;
}

it("joins a reseated drag to where its targeted end lies after the piece carrying that end is replaced", async () => {
  const bundle = await trackAndRoadBundle();
  const origin = studPose(0, 0, 0);
  const straights: Run = [{ kind: "straight", count: 3 }];
  const curved: Run = [
    { kind: "straight", count: 2 },
    { kind: "turn", sign: 1, curves: 1 },
  ];
  const drawn = (run: Run) => {
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    layRun(layout, origin, run);
    return layout;
  };
  const layout = drawn(straights);
  const expected = drawn(curved);
  expected.setBands(everyBand(plateObstacles()));
  const before = farEnd(layout);
  const after = farEnd(expected);
  const meet: StudPoint = [
    (before.xLdu + after.xLdu) / 2 / STUD_LDU,
    (before.zLdu + after.zLdu) / 2 / STUD_LDU,
  ];
  const points = linePoints([144, 80], meet);
  const last = points.at(-1);
  if (!last) throw new Error("the stroke is empty");
  const replaced = layMoves(origin, runMoves(layout.kit, { segments: curved, pieces: 3 }))
    .placed[2];
  const curve = layout.kitParts().find((part) => part.def.id === replaced?.piece.id);
  if (!replaced || !curve) throw new Error("the curved run has no third piece");
  const dragged = (target: TrackDrawing, edit: () => void) => {
    target.beginDrag(144 * STUD_LDU, 80 * STUD_LDU, 144 * STUD_LDU, 80 * STUD_LDU);
    for (const [x, z] of points.slice(1, -1)) target.moveDrag(x * STUD_LDU, z * STUD_LDU);
    const aimed = target.dragTarget();
    edit();
    target.moveDrag(last[0] * STUD_LDU, last[1] * STUD_LDU);
    const view = target.dragView();
    return {
      aimed: aimed?.end,
      target: target.dragTarget()?.end,
      view: view && {
        pieces: view.pieces,
        straights: view.straights,
        curves: view.curves,
        closure: view.closure,
        blocked: view.blocked,
        withheld: view.withheld,
      },
    };
  };

  const edited = dragged(layout, () => {
    const lifted = layout.laidPiece(2);
    layout.applyTrack({
      lift: [lifted],
      lay: [{ ...lifted, piece: curve.catalogIndex, pose: replaced.placement }],
    });
    layout.setBands(everyBand(plateObstacles()));
  });
  const fresh = dragged(expected, () => undefined);

  expect(edited.aimed).toBe(edited.target);
  expect(edited.view?.closure).toBe("exact");
  expect({ target: edited.target, view: edited.view }).toEqual({
    target: fresh.target,
    view: fresh.view,
  });
});

const MY_TRAIN = { heightLdu: 100, model: "my tall train" };

function column(topLdu: number) {
  return solidBox(-STUD_LDU, -STUD_LDU, STUD_LDU, STUD_LDU, 0, topLdu);
}
const ACROSS = 4;

async function bareDrawing(): Promise<TrackDrawing> {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  layout.setBands(bandsOver([], layout));
  return layout;
}

function layAt(layout: TrackDrawing, pose: Pose16, yPlates: number, rise = 0): number {
  const index = layout.pieceCount;
  const piece = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  layout.applyTrack({
    lift: [],
    lay: [{ index, piece, pose, yPlates, rise, layer: 0, group: null, color: null }],
  });
  return index;
}

it("refuses track across laid track only where their heights meet, and reports each crossing lower than the measured train with the plates it needs, from whichever end of the stack it was laid", async () => {
  const layout = await bareDrawing();
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const along = studPose(-halfLength, 0, 0);
  const across = studPose(0, -halfLength, ACROSS);
  layAt(layout, along, 0);
  const [, railTop] = layout.verticalRange();
  const clearPlates = Math.ceil((railTop + MY_TRAIN.heightLdu) / PLATE_LDU);
  const touching = layout.pieceBlock(straight, across, 1);
  const low = layout.pieceBlock(straight, across, clearPlates - 1);
  const bridge = layAt(layout, across, clearPlates - 1);
  const unmeasured = layout.lowClearances();
  layout.setTallestTrain(MY_TRAIN);
  const reported = layout.lowClearances();
  const below = await bareDrawing();
  below.setTallestTrain(MY_TRAIN);
  layAt(below, across, clearPlates - 1);
  layAt(below, along, 0);
  const clear = await bareDrawing();
  clear.setTallestTrain(MY_TRAIN);
  layAt(clear, along, 0);
  layAt(clear, across, clearPlates);
  const finding = {
    needPlates: clearPlates,
    hasPlates: clearPlates - 1,
    train: MY_TRAIN,
  };

  expect(blockSeen(touching)).toEqual({
    code: TRACK_REASON.crossesPiece,
    on: ["Train Track 9V Straight"],
  });
  expect(low).toBeNull();
  expect(unmeasured).toBeNull();
  expect(reported).toEqual([{ piece: bridge, ...finding }]);
  expect(below.lowClearances()).toEqual([{ piece: 0, ...finding }]);
  expect(clear.lowClearances()).toEqual([]);
  expect(layout.heightLabels().map((label) => label.text)).toContain(
    `${heightText((clearPlates - 1) * PLATE_LDU - railTop)} clear: too low for ${MY_TRAIN.model}`,
  );
});

const ABOVE_A_SWITCH_LEVER_PLATES = 5;

it("refuses a switch under raised track that clears a straight's rails but not the switch's lever, and passes it under track above the lever", async () => {
  const probe = await bareDrawing();
  const halfLength = Number(probe.kit.straightStuds) / 2;
  const [, railTop] = probe.verticalRange();
  const under = studPose(-halfLength, 0, 0);
  const bridged = async (plates: number) => {
    const layout = await bareDrawing();
    layAt(layout, studPose(0, -halfLength, ACROSS), plates);
    return {
      straight: layout.pieceBlock(placeableIndex(layout, NINE_VOLT_STRAIGHT), under),
      turnout: layout.pieceBlock(placeableIndex(layout, RIGHT_SWITCH), under),
    };
  };
  const overTheRails = await bridged(Math.ceil(railTop / PLATE_LDU));
  const overTheLever = await bridged(ABOVE_A_SWITCH_LEVER_PLATES);

  expect(overTheRails.straight).toBeNull();
  expect(blockSeen(overTheRails.turnout)).toEqual({
    code: TRACK_REASON.crossesPiece,
    on: ["Train Track 9V Straight"],
  });
  expect(overTheLever).toEqual({ straight: null, turnout: null });
});

it("names the track a switch crosses at its own level, not the raised track its lever would also reach", async () => {
  const layout = await bareDrawing();
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const [, railTop] = layout.verticalRange();
  layAt(layout, studPose(0, -halfLength, ACROSS), Math.ceil(railTop / PLATE_LDU));
  layout.applyTrack({
    lift: [],
    lay: [
      {
        index: layout.pieceCount,
        piece: placeableIndex(layout, NINE_VOLT_CURVE),
        pose: studPose(0, -halfLength, ACROSS),
        yPlates: 0,
        rise: 0,
        layer: 0,
        group: null,
        color: null,
      },
    ],
  });

  const block = layout.pieceBlock(
    placeableIndex(layout, RIGHT_SWITCH),
    studPose(-halfLength, 0, 0),
  );

  expect(blockSeen(block)).toEqual({
    code: TRACK_REASON.crossesPiece,
    on: ["Train Track 9V Curved"],
  });
});

it("refuses a model that reaches into raised track's own band and passes one that stops at its underside", async () => {
  const layout = await bareDrawing();
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const raised = 5;
  layAt(layout, studPose(-halfLength, 0, 0), raised);
  const underside = layout.bandBottomLdu(raised);

  expect(layout.modelBlocker(column(underside), NO_HELD_TRACK, new Set(), new Set())).toBeNull();
  expect(
    blockSeen(
      layout.modelBlocker(column(underside + PLATE_LDU), NO_HELD_TRACK, new Set(), new Set()),
    ),
  ).toEqual({ code: TRACK_REASON.crossesPiece, on: ["Train Track 9V Straight"] });
});

const STUD_TAKEN: StudTakeProbe = () => true;
const STUD_NOT_TAKEN: StudTakeProbe = () => false;

function solidBox(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  bottom: number,
  top: number,
) {
  const rects = Float64Array.of(minX, minZ, maxX, maxZ);
  return (bandBottomLdu: number, bandTopLdu: number) => ({
    rects,
    floats: bottom < bandTopLdu && bandBottomLdu < top ? rects.length : 0,
  });
}

const CROSSES_THE_STRAIGHT = { code: TRACK_REASON.crossesPiece, on: ["Train Track 9V Straight"] };
const CROSSES_UNTAKEN_STUDS = { code: TRACK_REASON.crossesPiece, on: [] };

const NOTHING_SEATED: StudSeatProbe = () => false;

it("judges a laid 9V straight by its own heights: a plate seated one plate up on its sleeper studs outside the rails, clear above the rails, or a box at stud height in a stud's corner gap passes, and one in its sleepers, on studs it doesn't take, inside a stud's round section, or across a rail is refused, reporting a block on studs it doesn't take as no placement, since no model lies under it", async () => {
  const layout = await bareDrawing();
  layout.setSupport(await kitSupport(layout));
  const halfLength = Number(layout.kit.straightStuds) / 2;
  layAt(layout, studPose(-halfLength, 0, 0), 0);
  const [underside, railTop] = layout.verticalRange();
  const onStuds = underside + PLATE_LDU;
  const blocker = (solid: SolidRects, takes: StudTakeProbe) =>
    blockSeen(layout.modelBlocker(solid, NO_HELD_TRACK, new Set(), new Set(), null, takes));
  const outsideRails = (bottom: number) => solidBox(60, 60, 100, 100, bottom, bottom + PLATE_LDU);
  const atStudHeight = (minX: number, minZ: number) =>
    solidBox(minX, minZ, minX + 1, minZ + 1, onStuds, onStuds + 1);

  expect({
    seated: blocker(outsideRails(onStuds), STUD_TAKEN),
    clearAbove: blocker(outsideRails(railTop), STUD_NOT_TAKEN),
    inSleepers: blocker(outsideRails(underside), STUD_TAKEN),
    onStudsNotTaken: blocker(outsideRails(onStuds), STUD_NOT_TAKEN),
    acrossRail: blocker(solidBox(60, 40, 100, 80, onStuds, onStuds + PLATE_LDU), STUD_TAKEN),
    inAStudsCornerGap: blocker(atStudHeight(63.5, 63.5), STUD_NOT_TAKEN),
    inAStudsRoundSection: blocker(atStudHeight(65.5, 65.5), STUD_NOT_TAKEN),
  }).toEqual({
    seated: null,
    clearAbove: null,
    inSleepers: CROSSES_THE_STRAIGHT,
    onStudsNotTaken: CROSSES_UNTAKEN_STUDS,
    acrossRail: CROSSES_THE_STRAIGHT,
    inAStudsCornerGap: null,
    inAStudsRoundSection: CROSSES_UNTAKEN_STUDS,
  });
  expect(
    layout.modelTrackPlacement(outsideRails(onStuds), NO_HELD_TRACK, new Set(), NOTHING_SEATED),
  ).toBe(NO_OBSTACLE);
});

it("refuses a model in the end sleepers where two laid 9V straights join, so one straight's hull that its exact outline clears never excuses the other straight there", async () => {
  const layout = await bareDrawing();
  layout.setSupport(await kitSupport(layout));
  const straightStuds = Number(layout.kit.straightStuds);
  layAt(layout, studPose(-straightStuds, 0, 0), 0);
  layAt(layout, studPose(0, 0, 0), 0);
  const [underside] = layout.verticalRange();
  const inTheSleepers = (minX: number, minZ: number) =>
    blockSeen(
      layout.modelBlocker(
        solidBox(minX, minZ, minX + 2, minZ + 2, underside, underside + 4),
        NO_HELD_TRACK,
        new Set(),
        new Set(),
        null,
        STUD_NOT_TAKEN,
      ),
    );

  expect({
    atTheJoint: inTheSleepers(0, 0),
    pastTheJoint: inTheSleepers(4, 0),
    besideTheJoint: inTheSleepers(-2, -20),
  }).toEqual({
    atTheJoint: CROSSES_THE_STRAIGHT,
    pastTheJoint: CROSSES_THE_STRAIGHT,
    besideTheJoint: CROSSES_THE_STRAIGHT,
  });
});

it("draws a ramp piece sheared between its two end heights, and keeps both heights through a save and reload", async () => {
  const layout = await bareDrawing();
  const halfLength = Number(layout.kit.straightStuds) / 2;
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  const start = studPose(-halfLength, 0, 0);
  const ramp = layAt(layout, start, 3, 2);
  const [chunk] = layout.chunkKeys();
  const instances = chunk === undefined ? null : layout.chunkInstances(chunk, LayerTable.base);
  const m = instances?.matrices ?? new Float32Array(INSTANCE_MATRIX_FLOATS);
  const yAt = (connector: number): number => {
    const end = zeta16ToStuds(layout.connectorPose(straight, start, connector).position);
    const wx = end.x * STUD_LDU - (instances?.originX ?? 0) - (m[3] ?? 0);
    const wz = end.z * STUD_LDU - (instances?.originZ ?? 0) - (m[11] ?? 0);
    const lx = (m[0] ?? 0) * wx + (m[8] ?? 0) * wz;
    const lz = (m[2] ?? 0) * wx + (m[10] ?? 0) * wz;
    return (m[4] ?? 0) * lx + (m[6] ?? 0) * lz + (m[7] ?? 0);
  };
  const records = layout.records();
  const reloaded = await bareDrawing();
  const restored = reloaded.restore(records);

  expect(yAt(1) - yAt(0)).toBeCloseTo(2 * PLATE_LDU, 3);
  expect(records[ramp]).toMatchObject({ yPlates: 3, rise: 2 });
  expect(restored.ok).toBe(true);
  expect(reloaded.records()).toEqual(records);
  expect(reloaded.laidPiece(ramp)).toMatchObject({ yPlates: 3, rise: 2 });
});

function clearanceIssues(plans: IPlanService, planId: string): ReadonlyArray<string> {
  return plans
    .issues(planId)
    .filter((issue) => issue.rule === "clearance")
    .map((issue) => issue.message);
}

it("lists a bridge lower than the measured train as a plan clearance issue that follows the bridge's own row: absent until the row is written, renamed with the train, gone once the bridge is lifted", async () => {
  const layout = await bareDrawing();
  layout.setTallestTrain(MY_TRAIN);
  const halfLength = Number(layout.kit.straightStuds) / 2;
  layAt(layout, studPose(-halfLength, 0, 0), 0);
  const plans = container.get(PLAN_SERVICE);
  const planId = planWithTable(plans, "Bridge table");
  const delta = new PlanDelta();
  writeFullRebuild(delta, [], layout);
  plans.apply(delta);
  const [, railTop] = layout.verticalRange();
  const lowPlates = Math.ceil((railTop + MY_TRAIN.heightLdu) / PLATE_LDU) - 1;
  const bridge = layAt(layout, studPose(0, -halfLength, ACROSS), lowPlates);
  const low = new Map(
    (layout.lowClearances() ?? []).map(({ piece, needPlates, hasPlates }) => [
      piece,
      { needPlates, hasPlates },
    ]),
  );
  plans.setLowClearance(low, new Map(), MY_TRAIN.model);
  const beforeRow = clearanceIssues(plans, planId);
  writeTrackLay(delta, layout, 1);
  plans.apply(delta);
  const withRow = clearanceIssues(plans, planId);
  plans.setLowClearance(low, new Map(), "my other train");
  const renamed = clearanceIssues(plans, planId);
  const lift = { lift: [layout.laidPiece(bridge)], lay: [] };
  layout.applyTrack(lift);
  writeTrackChange(delta, layout, lift);
  plans.apply(delta);
  const lifted = clearanceIssues(plans, planId);
  plans.removePlan(planId);
  const finding = `needs ${lowPlates + 1} plates, has ${lowPlates}`;

  expect([...low.keys()]).toEqual([bridge]);
  expect(beforeRow).toEqual([]);
  expect(withRow).toEqual([expect.stringContaining(`${MY_TRAIN.model} ${finding}`)]);
  expect(renamed).toEqual([expect.stringContaining(`my other train ${finding}`)]);
  expect(lifted).toEqual([]);
});

const BAND_PIECE_OUTLINE = [0, 0, 320, 0, 320, 80, 0, 80];
const MOVED_PIECE_OUTLINE = [20, 0, 340, 0, 340, 80, 20, 80];
const SECOND_PIECE_OUTLINE = [320, 0, 640, 0, 640, 80, 320, 80];

interface BandPiece {
  readonly outline: ReadonlyArray<number>;
  readonly shares: boolean;
}

const LAID_PIECE: BandPiece = { outline: BAND_PIECE_OUTLINE, shares: true };
const MOVED_PIECE: BandPiece = { outline: MOVED_PIECE_OUTLINE, shares: true };
const PARKED_TRAIN_LABEL = "Parked train";
const ABOVE_THE_BAND_PLATES = 40;
const NOTHING_SUPPORTED = (): boolean => false;

interface BandInputs {
  readonly models: ReadonlyArray<PlacedModel>;
  readonly carried: ReadonlySet<number>;
  readonly standing: ReadonlyArray<StandingOutline>;
  readonly pieces: ReadonlyArray<BandPiece>;
  readonly edit: (band: SupportBand) => SupportBand;
}

type BandRefresh = (bands: TrackBands, source: SupportBandAt) => void;

const NEW_SOURCE: BandRefresh = (bands, source) => bands.setSource(source);
const LAYOUT_CHANGE: BandRefresh = (bands) => bands.changed();

function standingTrain(
  [minX, minZ, maxX, maxZ]: Rect,
  label: string,
  [bottom, top]: readonly [number, number],
): StandingOutline {
  return {
    outline: Float64Array.of(minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ),
    label,
    railTopLdu: bottom,
    topLdu: top,
  };
}

function bandsReading(range: readonly [number, number], read: () => BandInputs) {
  const pieceAt = (placement: number): BandPiece => {
    const piece = read().pieces[placement];
    if (!piece) throw new Error(`no laid piece ${placement}`);
    return piece;
  };
  const pieces: BandPieces = {
    count: () => read().pieces.length,
    name: () => null,
    outline: (placement) => Float64Array.from(pieceAt(placement).outline),
    bottomLdu: (placement) => (pieceAt(placement).shares ? range[0] : range[1]),
    topLdu: () => range[1],
    surfaceLdu: () => Number.NaN,
    raised: () => null,
  };
  const bands = new TrackBands(pieces, range, () => NOTHING_SUPPORTED);
  const source: SupportBandAt = (lowPlates, highPlates) => {
    const { models, carried, standing, edit } = read();
    const bottomLdu = bands.bandBottomLdu(lowPlates);
    const topLdu = bands.bandTopLdu(highPlates);
    return edit(supportBandOver(models, [bottomLdu, topLdu], () => carried, EVERY_MODEL, standing));
  };
  bands.setSource(source);
  return { bands, source };
}

function withObstacles(change: (obstacles: TrackObstacles) => Partial<TrackObstacles>) {
  return (band: SupportBand): SupportBand => ({
    ...band,
    obstacles: { ...band.obstacles, ...change(band.obstacles) },
  });
}

function firstChanged<T extends Float64Array | Int32Array | Uint8Array>(
  values: T,
  to: (value: number) => number,
): T {
  const changed = values.slice() as T;
  changed[0] = to(changed[0] ?? 0);
  return changed;
}

it("keeps a laying field when a source refresh or a layout change recomputes identical inputs, returns the earlier field when an undo restores them, and builds a new field when any input differs or the bands are cleared", async () => {
  const bundle = await trackAndRoadBundle();
  const range = trackLayout(bundle).verticalRange();
  const road = await loosePart(ROAD_BASEPLATE_32);
  const baseplate = await loosePart(GROUND_BASEPLATE);
  const side = road.box.max[0] - road.box.min[0];
  const items = [
    { placeable: road, x: 0, z: 0 },
    { placeable: baseplate, x: side, z: 0 },
    { placeable: baseplate, x: side, z: 0, yPlates: ABOVE_THE_BAND_PLATES },
  ];
  const [roadModel, lowered, raised] = placeGround(items);
  if (!roadModel || !lowered || !raised) throw new Error("the ground was not placed");
  const ground = [roadModel];
  const train = standingTrain([2000, 0, 2400, 100], PARKED_TRAIN_LABEL, range);
  const base: BandInputs = {
    models: ground,
    carried: new Set(),
    standing: [train],
    pieces: [LAID_PIECE],
    edit: (band) => band,
  };
  const afterRefresh = (changed: Partial<BandInputs>, refresh: BandRefresh, from = base) => {
    let inputs = from;
    const { bands, source } = bandsReading(range, () => inputs);
    const first = bands.laying(0, 0);
    inputs = { ...from, ...changed };
    refresh(bands, source);
    return bands.laying(0, 0) === first ? "kept" : "rebuilt";
  };
  const afterClear = () => {
    const { bands } = bandsReading(range, () => base);
    const first = bands.laying(0, 0);
    bands.clear();
    return bands.laying(0, 0) === first ? "kept" : "rebuilt";
  };
  const undo = () => {
    let inputs = base;
    const { bands } = bandsReading(range, () => inputs);
    const original = bands.laying(0, 0);
    inputs = { ...base, pieces: [MOVED_PIECE] };
    bands.changed();
    const committed = bands.laying(0, 0);
    inputs = base;
    bands.changed();
    return { committed: committed === original, undone: bands.laying(0, 0) === original };
  };
  const appendedRect = withObstacles(({ rects, owners, unseated }) => ({
    rects: Float64Array.from([...rects, 0, 0, STUD_LDU, STUD_LDU]),
    owners: Int32Array.from([...owners, 0]),
    unseated: Uint8Array.from([...unseated, 0]),
  }));
  const reachedAfterNewRect = () => {
    let inputs = base;
    const { bands, source } = bandsReading(range, () => inputs);
    const whole = bands.laying(0, 0);
    inputs = { ...base, edit: appendedRect };
    bands.setSource(source);
    const reached = bands.reaching(0, 0, Float64Array.of(0, 0, STUD_LDU, STUD_LDU));
    return reached === whole ? "kept" : "rebuilt";
  };

  expect({
    "a new source over the same world": afterRefresh({}, NEW_SOURCE),
    "a layout change with equal pieces": afterRefresh({}, LAYOUT_CHANGE),
    "a carried part left out": afterRefresh({ carried: new Set([0]) }, NEW_SOURCE),
    "an obstacle appended": afterRefresh({ edit: appendedRect }, NEW_SOURCE),
    "another train parked": afterRefresh(
      { standing: [train, standingTrain([2800, 0, 3200, 100], PARKED_TRAIN_LABEL, range)] },
      NEW_SOURCE,
    ),
    "the parked train moved": afterRefresh(
      { standing: [standingTrain([2000, 40, 2400, 140], PARKED_TRAIN_LABEL, range)] },
      NEW_SOURCE,
    ),
    "the parked train relabelled": afterRefresh(
      { standing: [standingTrain([2000, 0, 2400, 100], "Another train", range)] },
      NEW_SOURCE,
    ),
    "the same ground from new model objects": afterRefresh(
      { models: placeGround(items).slice(0, 1) },
      NEW_SOURCE,
    ),
    "a model placed above the band": afterRefresh({ models: [roadModel, raised] }, NEW_SOURCE, {
      ...base,
      standing: [],
    }),
    "a baseplate lowered onto the band's base": afterRefresh(
      { models: [roadModel, lowered] },
      NEW_SOURCE,
      { ...base, models: [roadModel, raised] },
    ),
    "one rect moved": afterRefresh(
      { edit: withObstacles(({ rects }) => ({ rects: firstChanged(rects, (v) => v + 1) })) },
      NEW_SOURCE,
    ),
    "pending flipped": afterRefresh(
      { edit: (band) => ({ ...band, pending: !band.pending }) },
      NEW_SOURCE,
    ),
    "one owner changed": afterRefresh(
      { edit: withObstacles(({ owners }) => ({ owners: firstChanged(owners, (v) => v + 1) })) },
      NEW_SOURCE,
    ),
    "one unseated flag flipped": afterRefresh(
      {
        edit: withObstacles(({ unseated }) => ({
          unseated: firstChanged(unseated, (v) => 1 - v),
        })),
      },
      NEW_SOURCE,
    ),
    "one outline owner changed": afterRefresh(
      {
        edit: withObstacles(({ outlineOwners }) => ({
          outlineOwners: firstChanged(outlineOwners, (v) => v + 1),
        })),
      },
      NEW_SOURCE,
    ),
    "the same models seating one LDU lower": afterRefresh(
      { edit: withObstacles(() => ({ seats: studSeats(ground, range[0] - 1) })) },
      NEW_SOURCE,
    ),
    "a laid piece moved": afterRefresh({ pieces: [MOVED_PIECE] }, LAYOUT_CHANGE),
    "a piece laid": afterRefresh(
      { pieces: [LAID_PIECE, { outline: SECOND_PIECE_OUTLINE, shares: true }] },
      LAYOUT_CHANGE,
    ),
    "a laid piece raised out of the band": afterRefresh(
      { pieces: [{ ...LAID_PIECE, shares: false }] },
      LAYOUT_CHANGE,
    ),
    "the bands cleared": afterClear(),
    "a plan check after a new obstacle": reachedAfterNewRect(),
  }).toEqual({
    "a new source over the same world": "kept",
    "a layout change with equal pieces": "kept",
    "a carried part left out": "rebuilt",
    "an obstacle appended": "rebuilt",
    "another train parked": "rebuilt",
    "the parked train moved": "rebuilt",
    "the parked train relabelled": "rebuilt",
    "the same ground from new model objects": "rebuilt",
    "a model placed above the band": "rebuilt",
    "a baseplate lowered onto the band's base": "rebuilt",
    "one rect moved": "rebuilt",
    "pending flipped": "rebuilt",
    "one owner changed": "rebuilt",
    "one unseated flag flipped": "rebuilt",
    "one outline owner changed": "rebuilt",
    "the same models seating one LDU lower": "rebuilt",
    "a laid piece moved": "rebuilt",
    "a piece laid": "rebuilt",
    "a laid piece raised out of the band": "rebuilt",
    "the bands cleared": "rebuilt",
    "a plan check after a new obstacle": "rebuilt",
  });
  expect(undo()).toEqual({ committed: false, undone: true });
});

async function shortGap(): Promise<TrackDrawing> {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straights: Run = [{ kind: "straight", count: 3 }];
  layRun(layout, studPose(0, 0, 0), straights);
  layRun(layout, studPose(128, 0, 0), straights);
  return layout;
}

function supportBandOver(
  models: ReadonlyArray<PlacedModel>,
  band: readonly [number, number],
  trackParts: TrackPartsOf,
  reaches: ModelReach,
  standing: ReadonlyArray<StandingOutline>,
): SupportBand {
  return withStanding(
    {
      obstacles: trackObstacles(models, band, trackParts, reaches),
      pending: seatsPending(models, band),
    },
    band,
    standing,
  );
}

function standingOver(
  layout: TrackDrawing,
  standing: ReadonlyArray<StandingOutline>,
): SupportBandAt {
  return (lowPlates, highPlates) => {
    const [bottom, top] = layout.verticalRange();
    const band = [bottom + lowPlates * PLATE_LDU, top + highPlates * PLATE_LDU] as const;
    return supportBandOver([], band, NO_TRACK_PARTS, EVERY_MODEL, standing);
  };
}

function hoverOffer(layout: TrackDrawing, end: TrackEndView) {
  focusEnd(layout, end);
  const offered = layout.extension.view();
  layout.extension.focusOn(null);
  return offered;
}

function dragOutcome(layout: TrackDrawing, from: TrackEndView, to: TrackEndView) {
  const { view, commit } = closeFrom(layout, from, to);
  return {
    closure: view?.closure ?? null,
    blocked: view?.blocked ?? null,
    withheld: view?.withheld ?? null,
    pieces: view?.pieces ?? 0,
    commit,
    routes: layout.routes(),
  };
}

it("joins as a freshly built drawing would after hovering an end and dragging from it, whether nothing changed, a train parked across the gap, or track support loaded in between", async () => {
  const bundle = await trackAndRoadBundle();
  const plate = plateRect(bundle.parts, ROAD_BASEPLATE_32, 112, 0);
  const acrossTheGap = async (parks: boolean) => {
    const layout = await shortGap();
    const standing: StandingOutline[] = [];
    layout.setBands(standingOver(layout, standing));
    const offered = hoverOffer(layout, endAt(layout, 48, 0));
    if (parks) standing.push(standingTrain(plate, PARKED_TRAIN_LABEL, layout.verticalRange()));
    layout.setBands(standingOver(layout, standing));
    const dragged = dragOutcome(layout, endAt(layout, 48, 0), endAt(layout, 128, 0));
    const fresh = await shortGap();
    fresh.setBands(standingOver(fresh, standing));
    return {
      offered: offered?.choices.find((choice) => choice.kind === "join") ?? null,
      dragged,
      fresh: dragOutcome(fresh, endAt(fresh, 48, 0), endAt(fresh, 128, 0)),
    };
  };

  const { ground, plate: road } = await roadPlateGround();
  const roadway = async () => {
    const layout = await trackOver(ground);
    const seats = studSeats(ground, layout.verticalRange()[0]);
    const centreZ = studsOf((road.box.minZ + road.box.maxZ) / 2);
    let roadwayEdge = Math.ceil(road.box.minX / STUD_LDU);
    while (seats.has(cellKey(roadwayEdge, centreZ))) roadwayEdge++;
    const reach = studsOf(road.box.maxZ - road.box.minZ);
    const straights: Run = [{ kind: "straight", count: 2 }];
    layRun(layout, studPose(roadwayEdge, centreZ - reach, NORTH), straights);
    layRun(layout, studPose(roadwayEdge, centreZ + reach, SOUTH), straights);
    return {
      layout,
      from: () => endAt(layout, roadwayEdge, centreZ - reach),
      to: () => endAt(layout, roadwayEdge, centreZ + reach),
    };
  };
  const hovered = await roadway();
  const offeredWithout = hoverOffer(hovered.layout, hovered.from());
  hovered.layout.setSupport(await kitSupport(hovered.layout));
  const supportedDrag = dragOutcome(hovered.layout, hovered.from(), hovered.to());
  const supported = await roadway();
  supported.layout.setSupport(await kitSupport(supported.layout));
  const offeredWith = hoverOffer(supported.layout, supported.from());
  const freshDrag = dragOutcome(supported.layout, supported.from(), supported.to());

  const unchanged = await acrossTheGap(false);
  const parked = await acrossTheGap(true);
  expect(unchanged.offered).toMatchObject({ kind: "join", joinsEnd: true, blocked: null });
  expect(unchanged.dragged).toEqual(unchanged.fresh);
  expect(unchanged.dragged.closure).toBe("exact");
  expect(parked.offered).toEqual(unchanged.offered);
  expect(parked.dragged).toEqual(parked.fresh);
  expect(parked.dragged.closure).toBe("blocked");
  expect(blockSeen(parked.dragged.blocked)).toEqual({
    code: TRACK_REASON.runsInto,
    on: [PARKED_TRAIN_LABEL],
  });
  expect(offeredWithout).not.toEqual(offeredWith);
  expect(supportedDrag).toEqual(freshDrag);
  expect(freshDrag.closure).toBe("exact");
});

it(
  "blocks a drag's join once an obstacle lands under it mid-drag, though the join was exact before",
  async () => {
    const { bundle, layout, top, bottom } = await balloonLoop();
    const from = zeta16ToStuds(latticeEndPose(top).position);
    const to = zeta16ToStuds(latticeEndPose(bottom).position);
    const facing = zeta16Direction(top.heading);
    const walls = plateObstacles(
      plateRect(bundle.parts, ROAD_BASEPLATE_32, -16, 0),
      plateRect(bundle.parts, ROAD_BASEPLATE_32, -16, 64),
    );

    layout.beginDrag(top.xLdu, top.zLdu, top.xLdu, top.zLdu);
    layout.moveDrag(bottom.xLdu, bottom.zLdu);
    const beforeWalls = layout.dragView();
    layout.setBands(everyBand(walls));
    layout.moveDrag(bottom.xLdu + STUD_LDU, bottom.zLdu);
    const afterWalls = layout.dragView();
    layout.cancelDrag();

    expect((to.x - from.x) * facing.x + (to.z - from.z) * facing.z).toBeLessThanOrEqual(0);
    expect(beforeWalls?.closure).toBe("exact");
    expect(beforeWalls?.pieces).toBe(unobstructedFewest(layout, top, bottom));
    expect(afterWalls?.closure).toBe("blocked");
  },
  CLOSURE_SEARCH_TIMEOUT_MS,
);

interface GapClosure {
  readonly layout: TrackDrawing;
  readonly kitOutlines: KitOutlines;
  readonly start: Pose16;
  readonly goal: Pose16;
}

async function gapClosure(): Promise<GapClosure> {
  const layout = await shortGap();
  const parts = layout.kitParts();
  const outlineOf = (id: string): Float64Array => {
    const part = parts.find((kitPart) => kitPart.piece.id === id);
    if (!part) throw new Error(`${id} is not in the drawing kit`);
    return part.outline;
  };
  const poseAt = (end: TrackEndView): Pose16 => {
    const index = layout.endNear(end.xLdu, end.zLdu, null);
    const pose = index === null ? undefined : layout.endPoses()[index];
    if (!pose) throw new Error("no open end there");
    return pose;
  };
  return {
    layout,
    kitOutlines: new KitOutlines(layout.kit, (piece) => outlineOf(piece.id)),
    start: poseAt(endAt(layout, 48, 0)),
    goal: poseAt(endAt(layout, 128, 0)),
  };
}

it("returns the same solve for the same field, poses and owners, and solves again for another field, another owner, or another track system's cache", async () => {
  const { layout, kitOutlines, start, goal } = await gapClosure();
  const field = new DragField([], NO_TRACK_OBSTACLES, NOTHING_SUPPORTED);
  const twin = new DragField([], NO_TRACK_OBSTACLES, NOTHING_SUPPORTED);
  const engine = new KernelClearClosure(workerClosures);
  const closures = new FieldClosures(layout.kit, kitOutlines, () => engine);
  const other = new FieldClosures(layout.kit, kitOutlines, () => engine);
  const NO_OWNER = -1;
  const ANOTHER_OWNER = 0;

  const solved = closures.closeWhole(start, goal, field, NO_OWNER, NO_OWNER);
  const again = closures.closeWhole(start, goal, field, NO_OWNER, NO_OWNER);
  const onTwin = closures.closeWhole(start, goal, twin, NO_OWNER, NO_OWNER);
  const anotherOwner = closures.closeWhole(start, goal, field, ANOTHER_OWNER, NO_OWNER);
  const anotherGoalOwner = closures.closeWhole(start, goal, field, NO_OWNER, ANOTHER_OWNER);
  const anotherCache = other.closeWhole(start, goal, field, NO_OWNER, NO_OWNER);

  expect(solved?.kind).toBe("exact");
  expect(again).toBe(solved);
  for (const resolved of [onTwin, anotherOwner, anotherGoalOwner, anotherCache]) {
    expect(resolved).not.toBe(solved);
    expect(resolved).toEqual(solved);
  }
});

const GAP_WALL_LDU = [1600, -60, 1700, 60] as const;
const STUDLESS_REACH_LDU = 4000;

function rectOutline([x0, z0, x1, z1]: readonly [number, number, number, number]): Float64Array {
  return Float64Array.of(x0, z0, x1, z0, x1, z1, x0, z1);
}

it("asks at most a frame's work of support questions in each frame of a module search on studless ground, and settles across frames on the result one unbounded search finds", async () => {
  const { layout, kitOutlines, start, goal } = await gapClosure();
  const module = workerClosures;
  const clearance = new TrackClearance();
  clearance.add(rectOutline(GAP_WALL_LDU));
  const studlessTops = new TrackClearance();
  studlessTops.add(
    rectOutline([-STUDLESS_REACH_LDU, -STUDLESS_REACH_LDU, STUDLESS_REACH_LDU, STUDLESS_REACH_LDU]),
  );
  let asked = 0;
  const site: ClosureSite = {
    clearance,
    support: {
      studlessTops,
      supported: () => {
        asked++;
        return true;
      },
    },
    outlines: kitOutlines,
    startOwner: -1,
    goalOwner: -1,
  };
  const close = (engine: ResumableClearClosure) =>
    beginClosure(layout.kit, start, goal, CLOSURE_BUDGET, site, engine);

  const framed = close(new KernelClearClosure(module));
  const askedPerFrame: number[] = [];
  let settled: ReturnType<typeof framed.advance> = null;
  while (settled === null) {
    const before = asked;
    settled = framed.advance(FRAME_CLOSURE_WORK);
    askedPerFrame.push(asked - before);
  }
  const askedFramed = asked;
  const unbounded = close(new KernelClearClosure(module)).advance(Number.MAX_SAFE_INTEGER);

  expect(askedFramed).toBeGreaterThan(FRAME_CLOSURE_WORK);
  expect(Math.max(...askedPerFrame)).toBeLessThanOrEqual(FRAME_CLOSURE_WORK);
  expect(settled).toEqual(unbounded);
});

const GRAPH_SEEDS = [11, 12, 13, 14];
const GRAPH_STEPS = 48;
const LAY_CHANCE = 0.4;
const LIFT_CHANCE = 0.6;
const RELAY_CHANCE = 0.75;
const THROW_CHANCE = 0.85;
const OFF_THE_GROUND_CHANCE = 0.35;
const GRAPH_HEIGHTS = [0, 3];
const GRAPH_RISES = [0, 2, 3];
const MOST_HELD = 4;
const HELD_SPREAD_STUDS = 24;
const RUN_FRAME = { id: 1, xLdu: 7.5, zLdu: 3.25 };

function graphArrays(graph: TrackGraph) {
  return {
    placementCount: graph.placementCount,
    endStart: graph.endStart,
    endPlacement: graph.endPlacement,
    endConnector: graph.endConnector,
    endPartner: graph.endPartner,
    endXLdu: graph.endXLdu,
    endZLdu: graph.endZLdu,
    endHeading: graph.endHeading,
    endYPlates: graph.endYPlates,
    endFrame: graph.endFrame,
    edgePlacement: graph.edgePlacement,
    edgeRoute: graph.edgeRoute,
    edgeFromEnd: graph.edgeFromEnd,
    edgeToEnd: graph.edgeToEnd,
    outStart: graph.outStart,
    outEdges: graph.outEdges,
    successorStart: graph.successorStart,
    successors: graph.successors,
    edgeSwitch: graph.edgeSwitch,
    switchEnd: graph.switchEnd,
    openEnds: graph.openEnds,
    issues: graph.issues,
  };
}

it("plays the rails on the graph of exactly the layout it hands them, after every lay, lift, re-lay, throw, raised piece, ramp and change of carried track", async () => {
  const bundle = await trackAndRoadBundle();
  const seen = {
    joined: 0,
    switches: 0,
    held: 0,
    heldRaised: 0,
    lifted: 0,
    relaid: 0,
    thrown: 0,
    raised: 0,
    ramps: 0,
  };
  for (const seed of GRAPH_SEEDS) {
    const random = seeded(seed);
    const pick = (values: ReadonlyArray<number>): number =>
      values[Math.floor(random() * values.length)] ?? 0;
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
    const curve = placeableIndex(layout, NINE_VOLT_CURVE);
    const switchPiece = placeableIndex(layout, RIGHT_SWITCH);
    const pieces = [straight, curve, switchPiece];
    const lifted: Array<ReturnType<TrackDrawing["laidPiece"]>> = [];
    for (let step = 0; step < GRAPH_STEPS; step++) {
      const roll = random();
      if (roll < LAY_CHANCE || layout.pieceCount === 0) {
        const ends = layout.endPoses();
        const at = ends[Math.floor(random() * ends.length)] ?? studPose(0, 0, 0);
        const piece = pieces[Math.floor(random() * pieces.length)] ?? straight;
        const count = 1 + Math.floor(random() * 3);
        if (random() < OFF_THE_GROUND_CHANCE) {
          const rise = pick(GRAPH_RISES);
          layAt(layout, at, pick(GRAPH_HEIGHTS), rise);
          if (rise === 0) seen.raised++;
          else seen.ramps++;
        } else if (piece === switchPiece)
          layout.applyTrack(layout.arrangementChange(layout.arrangementOfPiece(piece), at, 0));
        else if (piece === straight) layRun(layout, at, [{ kind: "straight", count }]);
        else layRun(layout, at, [{ kind: "turn", sign: random() < 0.5 ? 1 : -1, curves: count }]);
      } else if (roll < LIFT_CHANCE) {
        const piece = layout.laidPiece(Math.floor(random() * layout.pieceCount));
        layout.applyTrack({ lift: [piece], lay: [] });
        lifted.push(piece);
        seen.lifted++;
      } else if (roll < RELAY_CHANCE && lifted.length > 0) {
        const piece = lifted.pop();
        if (piece) {
          layout.applyTrack({
            lift: [],
            lay: [{ ...piece, index: Math.min(piece.index, layout.pieceCount) }],
          });
          seen.relaid++;
        }
      } else if (roll < THROW_CHANCE) {
        const switches = Array.from({ length: layout.pieceCount }, (_, p) => p).filter(
          (p) => layout.switchThrow(p) !== null,
        );
        const chosen = switches[Math.floor(random() * switches.length)];
        const thrown = chosen === undefined ? null : layout.switchThrow(chosen);
        if (thrown) {
          layout.applyTrack(thrown.change);
          seen.thrown++;
        }
      } else {
        const count = Math.floor(random() * MOST_HELD);
        const held = Array.from({ length: count }, (_, instance) => ({
          catalogIndex: pieces[Math.floor(random() * pieces.length)] ?? straight,
          placement: studPose(
            Math.floor(random() * HELD_SPREAD_STUDS) - HELD_SPREAD_STUDS / 2,
            Math.floor(random() * HELD_SPREAD_STUDS) - HELD_SPREAD_STUDS / 2,
            Math.floor(random() * 4) * 4,
          ),
          yPlates: pick(GRAPH_HEIGHTS),
          instance,
          frame: random() < 0.5 ? WORLD_TRACK_FRAME : RUN_FRAME,
        }));
        layout.syncHeld(held, count === 0 ? [] : [carrierAtOrigin(count)]);
        seen.held += count;
        seen.heldRaised += held.filter((piece) => piece.yPlates > 0).length;
      }
      const play = layout.playTrack();
      expect(graphArrays(play.graph), `seed ${seed}, step ${step}`).toEqual(
        graphArrays(TrackGraph.of(play.layout, onKernel[0])),
      );
      seen.joined = Math.max(seen.joined, play.graph.joinCount);
      seen.switches = Math.max(seen.switches, play.graph.switchCount);
    }
  }

  expect(Object.entries(seen).filter(([, count]) => count === 0)).toEqual([]);
});

const SIBLING_SEEDS = [21, 22, 23];
const SIBLING_STEPS = 40;
const SIBLING_STEP_KINDS = [
  "lay",
  "lay",
  "ramp",
  "ramp",
  "raised",
  "lift",
  "relay",
  "throw",
  "held",
  "bands",
  "pending",
  "support",
] as const;
const RAMP_RISES = [3, -3, 2];
const TRACK_HEIGHTS = [0, 3, 6];
const GROUND_SPREAD_STUDS = 32;
const MOST_BRICKS = 6;
const FLOOR_HALF_STUDS = 8;
const REVISIT_CHANCE = 0.5;
const SAMPLE_POSES = [
  studPose(0, 0, 0),
  studPose(8, 8, 4),
  studPose(-12, 4, 2),
  studPose(4, -16, 0),
];
const BRICK_SAMPLE_SPOTS: ReadonlyArray<StudPoint> = [
  [0, 0],
  [12, -8],
  [-20, 16],
];

type SiblingStep = (typeof SIBLING_STEP_KINDS)[number];

function cachedBands(ground: ReadonlyArray<PlacedModel>, layout: TrackDrawing): SupportBandAt {
  const source = bandsOver(ground, layout);
  const made = new Map<string, SupportBand>();
  return (lowPlates, highPlates, reach) => {
    const key = `${lowPlates}:${highPlates}`;
    const known = made.get(key) ?? source(lowPlates, highPlates, reach);
    made.set(key, known);
    return known;
  };
}

function pendingAs(bands: SupportBandAt, pending: boolean): SupportBandAt {
  return pending ? (low, high, reach) => ({ ...bands(low, high, reach), pending: true }) : bands;
}

function heightsInUse(layout: TrackDrawing, held: ReadonlyArray<{ yPlates: number }>): number[] {
  const heights = new Set(held.map((piece) => piece.yPlates));
  for (let p = 0; p < layout.pieceCount; p++) {
    const { yPlates, rise } = layout.laidPiece(p);
    heights.add(yPlates).add(yPlates + rise);
  }
  return [...heights].toSorted((a, b) => a - b);
}

it(
  "judges support and reports ends, raised pieces and low clearance as a freshly built drawing would, after every step of generated lays, lifts, throws, ramps, carried track, band swaps and returns, and support swaps",
  async () => {
    const bundle = await trackAndRoadBundle();
    const colors = new ColorTable(bundle);
    const [baseplate, brick] = await Promise.all([
      loosePart(GROUND_BASEPLATE),
      fixtureModel(CUSTOM_BRICK),
    ]);
    const brickSamples = placeGround(
      BRICK_SAMPLE_SPOTS.map(([x, z]) => ({ placeable: brick, x: x * STUD_LDU, z: z * STUD_LDU })),
    ).map(({ box }) => solidBox(box.minX, box.minZ, box.maxX, box.maxZ, 0, box.maxY - box.minY));
    const seen = {
      appeared: 0,
      disappeared: 0,
      brickBlocks: 0,
      rampsResting: 0,
      rampsTilted: 0,
      pending: 0,
      groundsRevisited: 0,
      throws: 0,
      runFrameHeld: 0,
      supportSwaps: 0,
    };
    for (const seed of SIBLING_SEEDS) {
      const random = seeded(seed);
      const pick = <T>(values: ReadonlyArray<T>, fallback: T): T =>
        values[Math.floor(random() * values.length)] ?? fallback;
      const live = new TrackDrawing(bundle, bundle.parts, colors, ...onKernel);
      const supports = [await kitSupport(live), await kitSupport(live)];
      const straight = placeableIndex(live, NINE_VOLT_STRAIGHT);
      const curve = placeableIndex(live, NINE_VOLT_CURVE);
      const switchPiece = placeableIndex(live, RIGHT_SWITCH);
      const randomGround = () => {
        const floorX = Math.floor((random() - 0.5) * FLOOR_HALF_STUDS);
        const floorZ = Math.floor((random() - 0.5) * FLOOR_HALF_STUDS);
        return placeGround([
          {
            placeable: baseplate,
            x: (Math.floor(random() * 3) - 1) * GROUND_SPREAD_STUDS * STUD_LDU,
            z: 0,
          },
          ...brickFloor(brick, [
            studPose(floorX - FLOOR_HALF_STUDS, floorZ - FLOOR_HALF_STUDS, 0),
            studPose(floorX + FLOOR_HALF_STUDS, floorZ + FLOOR_HALF_STUDS, 0),
          ]),
          ...Array.from({ length: 1 + Math.floor(random() * MOST_BRICKS) }, () => ({
            placeable: brick,
            x: 2 * Math.floor((random() - 0.5) * GROUND_SPREAD_STUDS) * STUD_LDU,
            z: 2 * Math.floor((random() - 0.5) * GROUND_SPREAD_STUDS) * STUD_LDU,
            yPlates: pick(TRACK_HEIGHTS, 0),
          })),
        ]);
      };
      let support = supports[0] ?? (await kitSupport(live));
      let ground = randomGround();
      let pending = false;
      let groundBands = cachedBands(ground, live);
      let previousGround = { ground, groundBands };
      let bands = groundBands;
      let held: ReadonlyArray<FramedTrackPiece> = [];
      let carriers: ReadonlyArray<TrackCarrier> = [];
      let previousUnsupported = -1;
      const lifted: Array<ReturnType<TrackDrawing["laidPiece"]>> = [];
      live.setSupport(support);
      live.setTallestTrain(MY_TRAIN);
      live.setBands(bands);
      for (let step = 0; step < SIBLING_STEPS; step++) {
        const kind: SiblingStep = live.pieceCount === 0 ? "lay" : pick(SIBLING_STEP_KINDS, "lay");
        const ends = live.endPoses();
        const end = Math.floor(random() * ends.length);
        const at = ends[end] ?? studPose(0, 0, 0);
        const atPlates = ends.length === 0 ? 0 : live.endHeight(end);
        switch (kind) {
          case "lay": {
            const piece = pick([straight, curve, switchPiece], straight);
            live.applyTrack(live.arrangementChange(live.arrangementOfPiece(piece), at, atPlates));
            break;
          }
          case "ramp": {
            const rise = pick(
              RAMP_RISES.filter((r) => atPlates + r >= 0),
              2,
            );
            live.applyTrack({
              lift: [],
              lay: [
                {
                  index: live.pieceCount,
                  piece: pick([straight, curve], straight),
                  pose: at,
                  yPlates: atPlates,
                  rise,
                  layer: 0,
                  group: null,
                  color: null,
                },
              ],
            });
            break;
          }
          case "raised": {
            const pose = studPose(
              Math.floor((random() - 0.5) * GROUND_SPREAD_STUDS),
              Math.floor((random() - 0.5) * GROUND_SPREAD_STUDS),
              Math.floor(random() * 4) * 4,
            );
            live.applyTrack(
              live.arrangementChange(
                live.arrangementOfPiece(pick([straight, curve], straight)),
                pose,
                pick(TRACK_HEIGHTS, 0),
              ),
            );
            break;
          }
          case "lift": {
            const piece = live.laidPiece(Math.floor(random() * live.pieceCount));
            live.applyTrack({ lift: [piece], lay: [] });
            lifted.push(piece);
            break;
          }
          case "relay": {
            const piece = lifted.pop();
            if (piece) {
              live.applyTrack({
                lift: [],
                lay: [{ ...piece, index: Math.min(piece.index, live.pieceCount) }],
              });
            }
            break;
          }
          case "throw": {
            for (let p = 0; p < live.pieceCount; p++) {
              const thrown = live.switchThrow(p);
              if (!thrown) continue;
              live.applyTrack(thrown.change);
              seen.throws++;
              break;
            }
            break;
          }
          case "held": {
            const count = Math.floor(random() * MOST_HELD);
            held = Array.from({ length: count }, (_, instance) => ({
              catalogIndex: pick([straight, curve], straight),
              placement: studPose(
                Math.floor(random() * HELD_SPREAD_STUDS) - HELD_SPREAD_STUDS / 2,
                Math.floor(random() * HELD_SPREAD_STUDS) - HELD_SPREAD_STUDS / 2,
                Math.floor(random() * 4) * 4,
              ),
              yPlates: pick(TRACK_HEIGHTS, 0),
              instance,
              frame: random() < 0.5 ? WORLD_TRACK_FRAME : RUN_FRAME,
            }));
            carriers = count === 0 ? [] : [carrierAtOrigin(count)];
            live.syncHeld(held, carriers);
            seen.runFrameHeld += held.filter((piece) => piece.frame === RUN_FRAME).length;
            break;
          }
          case "bands": {
            const current = { ground, groundBands };
            if (random() < REVISIT_CHANCE) {
              ({ ground, groundBands } = previousGround);
              seen.groundsRevisited++;
            } else {
              ground = randomGround();
              groundBands = cachedBands(ground, live);
            }
            previousGround = current;
            bands = pendingAs(groundBands, pending);
            live.setBands(bands);
            break;
          }
          case "pending": {
            pending = !pending;
            bands = pendingAs(groundBands, pending);
            live.setBands(bands);
            break;
          }
          case "support": {
            support = support === supports[0] ? (supports[1] ?? support) : (supports[0] ?? support);
            live.setSupport(support);
            seen.supportSwaps++;
            break;
          }
          default: {
            const unplanned: never = kind;
            throw new Error(`unplanned step ${String(unplanned)}`);
          }
        }
        const fresh = new TrackDrawing(bundle, bundle.parts, colors, ...onKernel);
        fresh.setSupport(support);
        fresh.setTallestTrain(MY_TRAIN);
        fresh.setBands(bands);
        fresh.applyTrack({
          lift: [],
          lay: Array.from({ length: live.pieceCount }, (_, p) => live.laidPiece(p)),
        });
        fresh.syncHeld(held, carriers);
        const heights = heightsInUse(live, held);
        const observe = (layout: TrackDrawing) => ({
          support: layout.supportVerdicts(),
          openEnds: layout.openEnds(),
          endPoses: layout.endPoses(),
          gaps: layout.gaps(),
          levers: layout.switchLevers(),
          raised: layout.raisedCount(),
          lowClearances: layout.lowClearances(),
          pieceBlocks: heights.flatMap((yPlates) =>
            SAMPLE_POSES.map((pose) => layout.pieceBlock(straight, pose, yPlates)),
          ),
          modelBlocks: brickSamples.map((sample) =>
            layout.modelBlocker(sample, NO_HELD_TRACK, new Set(), new Set()),
          ),
        });
        const now = observe(live);
        expect(now, `seed ${seed}, step ${step}, ${kind}`).toEqual(observe(fresh));

        const { unsupported, unmeasured } = now.support;
        if (unmeasured.length > 0) seen.pending++;
        else {
          if (previousUnsupported >= 0 && unsupported.length > previousUnsupported) seen.appeared++;
          if (previousUnsupported >= 0 && unsupported.length < previousUnsupported)
            seen.disappeared++;
          previousUnsupported = unsupported.length;
          const listed = new Set(unsupported.map(({ piece }) => piece));
          seen.rampsTilted += unsupported.filter(({ tilted }) => tilted).length;
          for (let p = 0; p < live.pieceCount; p++) {
            if (live.laidPiece(p).rise !== 0 && !listed.has(p)) seen.rampsResting++;
          }
        }
        seen.brickBlocks += now.pieceBlocks.filter(
          (block) => blockSeen(block)?.on.includes(CUSTOM_BRICK) ?? false,
        ).length;
      }
    }

    expect(Object.entries(seen).filter(([, count]) => count === 0)).toEqual([]);
  },
  SWEEP_TIMEOUT_MS,
);

const SEARCH_DRAG_MOVES = 40;
const SEARCH_AREA_STUDS: StudPoint = [96, 80];
const SEARCH_WALL_SPAN_STUDS: StudPoint = [20, 60];

async function searchLayout(
  ground: ReadonlyArray<PlacedModel>,
  closures?: () => ResumableClearClosure,
): Promise<TrackDrawing> {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(
    bundle,
    bundle.parts,
    new ColorTable(bundle),
    onKernel[0],
    closures ?? onKernel[1],
  );
  layout.setBands(bandsOver(ground, layout));
  layout.setSupport(await kitSupport(layout));
  const straights: Run = [{ kind: "straight", count: 3 }];
  layRun(layout, studPose(-48, 0, EAST), straights);
  layRun(layout, studPose(SEARCH_AREA_STUDS[0] + 48, SEARCH_AREA_STUDS[1], WEST), straights);
  return layout;
}

function searchDrag(layout: TrackDrawing, move: (layout: TrackDrawing) => void): void {
  const from = endAt(layout, 0, 0);
  const to = endAt(layout, SEARCH_AREA_STUDS[0], SEARCH_AREA_STUDS[1]);
  layout.beginDrag(from.xLdu, from.zLdu, from.xLdu, from.zLdu);
  for (let step = 1; step <= SEARCH_DRAG_MOVES; step++) {
    const t = step / SEARCH_DRAG_MOVES;
    layout.moveDrag(from.xLdu + (to.xLdu - from.xLdu) * t, from.zLdu + (to.zLdu - from.zLdu) * t);
    move(layout);
  }
}

function shownDrag(layout: TrackDrawing) {
  const view = layout.dragView();
  return {
    view: view ? { ...view, solveMs: 0 } : null,
    target: layout.dragTarget(),
    ghost: layout.ghost(),
  };
}

function unjoined(layout: TrackDrawing) {
  return {
    searching: layout.dragSearching(),
    closure: layout.dragView()?.closure ?? null,
    joins: layout.dragTarget()?.joins ?? false,
  };
}

it("shows the stroke unjoined while the layout module searches for its closure, frame by frame, and lays the closure it finds on release", async () => {
  const searching = await searchingClosures(workerClosures);
  const ground = await brickWall(SEARCH_AREA_STUDS[0] / 2, SEARCH_WALL_SPAN_STUDS);
  const settled = settledClosures(workerClosures);
  const oracle = await searchLayout(ground, () => settled);
  const framed = await searchLayout(ground, () => searching);
  const released = await searchLayout(ground, () => searching);
  const UNJOINED = { searching: true, closure: null, joins: false };

  searchDrag(oracle, () => {});
  searchDrag(framed, () => {});
  searchDrag(released, () => {});
  const shownFrames: Array<ReturnType<typeof unjoined>> = [];
  while (!framed.continueDragClosure(Number.NEGATIVE_INFINITY)) shownFrames.push(unjoined(framed));

  expect(shownDrag(oracle).view?.closure).toBe("exact");
  expect(unjoined(released)).toEqual(UNJOINED);
  expect(shownFrames.length).toBeGreaterThan(0);
  expect(new Set(shownFrames.map((frame) => JSON.stringify(frame)))).toEqual(
    new Set([JSON.stringify(UNJOINED)]),
  );
  expect(shownDrag(framed)).toEqual(shownDrag(oracle));
  const outcome = oracle.endDrag();
  expect(outcome.goal).not.toBeNull();
  expect(released.endDrag()).toEqual(outcome);
  expect(framed.endDrag()).toEqual(outcome);
});

it("writes ends that meet at one point without joining as one unjoined-ends row each, never as open-end rows at that point, for three ends crowding a point and two ends facing the same way", async () => {
  const bundle = await trackBundle();
  const crowd = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straight = crowd.pieceParts().find((part) => part.piece.id === "ldraw:74746");
  if (!straight) throw new Error("the 9V straight is not placeable");
  layPiece(crowd, straight.catalogIndex, studPose(0, 0, 0));
  const east = crowd.openEnds().find((end) => end.xLdu > 0);
  if (!east) throw new Error("the straight has no east end");
  const next = crowd.snapArrangement(
    crowd.arrangementOfPiece(straight.catalogIndex),
    0,
    jointOnto(crowd, straight.catalogIndex, 0, east),
    0,
    0,
    0,
  );
  layPiece(crowd, straight.catalogIndex, next.placement);
  layPiece(crowd, straight.catalogIndex, next.placement);
  const delta = new PlanDelta();
  crowd.writeIssues(delta);
  const rows = delta.trackIssues;
  const listed = Array.from({ length: rows.count }, (_, issue) => ({
    kind: rows.kind[issue],
    x: rows.x[issue],
    z: rows.z[issue],
    quantity: rows.quantity[issue],
  }));
  const unjoinedRows = listed.filter((row) => row.kind === TRACK_UNJOINED_ENDS);
  const endRows = listed.filter(
    (row) => row.kind === TRACK_OPEN_END || row.kind === TRACK_SIDING_END,
  );

  expect({
    pieces: crowd.pieceCount,
    unjoined: unjoinedRows.map((row) => row.quantity).toSorted(),
    endRowsAtUnjoinedPoints: endRows.filter((row) =>
      unjoinedRows.some((point) => point.x === row.x && point.z === row.z),
    ).length,
    endRows: endRows.length,
  }).toEqual({ pieces: 3, unjoined: [2, 3], endRowsAtUnjoinedPoints: 0, endRows: 1 });
});

const MY_REPEATED_STRAIGHT = new URL(
  "../../../import/test-data/my-repeated-straight.ldr",
  import.meta.url,
);

async function importedTrack(
  loader: IPartBundleLoader,
  bundle: PartBundle,
  fileName: string,
  file: URL | string,
): Promise<TrackInstances> {
  const imported = await new InThreadModelImporter(loader, servedConnectors(loader)).importText(
    fileName,
    typeof file === "string" ? file : await readFile(file, "utf8"),
  );
  const partIndex = Array.from(imported.partIndex.subarray(0, imported.instanceCount), (part) => {
    const id = imported.partIds[part];
    const index = bundle.parts.findIndex((candidate) => candidate.id === id);
    if (index < 0) throw new Error(`${id} is not a bundle part`);
    return index;
  });
  return { count: imported.instanceCount, partIndex, matrices: imported.partTransforms };
}

function withoutRepeatedInstances(instances: TrackInstances): TrackInstances {
  const matrixOf = (instance: number) =>
    instances.matrices.subarray(
      instance * INSTANCE_MATRIX_FLOATS,
      (instance + 1) * INSTANCE_MATRIX_FLOATS,
    );
  const repeats = (earlier: number, instance: number) =>
    instances.partIndex[earlier] === instances.partIndex[instance] &&
    matrixOf(earlier).every((value, k) => value === matrixOf(instance)[k]);
  const kept: number[] = [];
  for (let instance = 0; instance < instances.count; instance++) {
    if (!kept.some((earlier) => repeats(earlier, instance))) kept.push(instance);
  }
  return {
    count: kept.length,
    partIndex: kept.map((instance) => instances.partIndex[instance] ?? 0),
    matrices: Float64Array.from(kept.flatMap((instance) => Array.from(matrixOf(instance)))),
  };
}

const LAID_STRAIGHT_PLATES = 0;

function carriedAt(layout: TrackDrawing, track: ModelTrackEnds, westEndAt: Pose16): void {
  const west = track.openEnds.find((end) => end.pose.heading === HALF_TURN_16);
  if (!west) throw new Error("the file has no open end facing west");
  const [toX = 0n, , , , toZ = 0n] = westEndAt.position;
  const [fromX = 0n, , , , fromZ = 0n] = west.pose.position;
  const frame = latticeFrame(Number(toX - fromX) * STUD_LDU, Number(toZ - fromZ) * STUD_LDU, 0);
  if (!frame) throw new Error("the file's west end can't reach that point on the lattice");
  const pieces: ReadonlyArray<FramedTrackPiece> = heldPieces(
    track,
    frame,
    LAID_STRAIGHT_PLATES - west.yPlates,
  );
  layout.syncHeld(pieces, [carrierAtOrigin(pieces.length)]);
}

function ownerOfOpenEnd(layout: TrackDrawing, index: number): number {
  const owners: number[] = [];
  layout.forEachPlacedEnds((placement, ends) => {
    ends.forEach((_, connector) => {
      if (layout.openEndAt(placement, connector) === index) owners.push(placement);
    });
  });
  const [owner] = owners;
  if (owner === undefined) throw new Error(`open end ${index} has no placement`);
  return owner;
}

function extendsFrom(layout: TrackDrawing, end: Pose16 | undefined): boolean {
  layout.extension.continueFrom(end ?? null);
  layout.extension.focusOn(null);
  const extension = layout.extension.chosen();
  return extension !== null && extension.choice.blocked === null;
}

it("lays a piece toward a user's file that repeats one 9V straight, whose coincident ends crowd one point, without joining any of them, as the track network judges that point, and joins, offers a held piece and extends from only an end that's alone there; where the file's ends crowd a laid straight's end, none of the three is offered or extended from", async () => {
  const loader = container.get(PART_BUNDLE_LOADER);
  const bundle = await loader.load("standard", (part) => part.role === "track");
  const asAuthored = await importedTrack(
    loader,
    bundle,
    "my-repeated-straight.ldr",
    MY_REPEATED_STRAIGHT,
  );
  const authored = modelTrackEnds(link, asAuthored, bundle.parts, bundle.trackCatalog);
  const unrepeated = modelTrackEnds(
    link,
    withoutRepeatedInstances(asAuthored),
    bundle.parts,
    bundle.trackCatalog,
  );
  const carrying = (track: ModelTrackEnds, gapPieces: number) => {
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const straight = layout.pieceParts().find((part) => part.piece.id === "ldraw:74746");
    if (!straight) throw new Error("the 9V straight is not placeable");
    layPiece(layout, straight.catalogIndex, studPose(0, 0, 0));
    const east = eastEnd(layout);
    const gap = layMoves(
      east,
      Array.from({ length: gapPieces }, () => layout.kit.straight),
    ).end;
    carriedAt(layout, track, gap);
    return { layout, east, gap };
  };
  const beyondTheGap = (track: ModelTrackEnds) => {
    const { layout: toward, east, gap } = carrying(track, 1);
    const from = toward.endPoses().indexOf(east);
    const beyond = toward
      .endPoses()
      .findIndex((pose) =>
        pose.position.every((coefficient, k) => coefficient === gap.position[k]),
      );
    const far = toward.openEnds()[beyond];
    const facing = [{ pose: gap, yPlates: LAID_STRAIGHT_PLATES, frame: WORLD_TRACK_FRAME }];
    return {
      meets: toward.meetsOpenEnd(gap, LAID_STRAIGHT_PLATES),
      joining: toward.openEndsJoining(facing).length,
      joiningWithItsPieceLifted: toward.openEndsJoining(
        facing,
        new Set([ownerOfOpenEnd(toward, beyond)]),
      ).length,
      joined: toward.joinedEnd(from, toward.kit.straight) !== null,
      fits: toward.pieceFit(from, toward.kit.straight).joins !== null,
      closes: beyond >= 0 && toward.closure(from, beyond).kind === "exact",
      picked: far ? toward.endNear(far.xLdu, far.zLdu, null) !== null : false,
      offered: far ? toward.endMayJoin(beyond) : false,
      extendsFrom: extendsFrom(toward, toward.endPoses()[beyond]),
    };
  };
  const againstTheStraight = () => {
    const { layout: against, east } = carrying(authored, 0);
    const crowd = against
      .endPoses()
      .flatMap((pose, index) =>
        pose.position.every((coefficient, k) => coefficient === east.position[k]) ? [index] : [],
      );
    return {
      ends: crowd.length,
      offered: crowd.filter((index) => against.endMayJoin(index)).length,
      extendedFrom: crowd.filter((index) => extendsFrom(against, against.endPoses()[index])).length,
    };
  };

  expect({
    pieces: [unrepeated.pieces.length, authored.pieces.length],
    alone: beyondTheGap(unrepeated),
    crowded: beyondTheGap(authored),
    againstTheStraight: againstTheStraight(),
  }).toEqual({
    pieces: [1, 2],
    alone: {
      meets: true,
      joining: 1,
      joiningWithItsPieceLifted: 0,
      joined: true,
      fits: true,
      closes: true,
      picked: true,
      offered: true,
      extendsFrom: true,
    },
    crowded: {
      meets: false,
      joining: 0,
      joiningWithItsPieceLifted: 1,
      joined: false,
      fits: false,
      closes: false,
      picked: false,
      offered: false,
      extendsFrom: false,
    },
    againstTheStraight: { ends: 3, offered: 0, extendedFrom: 0 },
  });
});

it("drops the layout module's pending closure job with a cancelled drag, so later frames ask the module nothing and the module refuses the job's handle", async () => {
  const module = workerClosures;
  const begun = vi.spyOn(module, "closureBegin");
  const advanced = vi.spyOn(module, "closureAdvance");
  const searching = await searchingClosures(module);
  const ground = await brickWall(SEARCH_AREA_STUDS[0] / 2, SEARCH_WALL_SPAN_STUDS);
  const layout = await searchLayout(ground, () => searching);
  searchDrag(layout, () => {});
  while (begun.mock.results.length === 0 && layout.dragSearching()) {
    layout.continueDragClosure(Number.NEGATIVE_INFINITY);
  }
  const searchingBeforeCancel = layout.dragSearching();
  const job = begun.mock.results.at(-1);

  layout.cancelDrag();
  const callsAtCancel = advanced.mock.calls.length;
  const settledAfterCancel = layout.continueDragClosure(Number.POSITIVE_INFINITY);
  const callsAfterFrame = advanced.mock.calls.length;
  const handle = job?.type === "return" ? job.value : -1;

  expect(searchingBeforeCancel).toBe(true);
  expect({ settledAfterCancel, searching: layout.dragSearching() }).toEqual({
    settledAfterCancel: false,
    searching: false,
  });
  expect(callsAfterFrame).toBe(callsAtCancel);
  expect(() => module.closureAdvance(handle, 1, new Int32Array(CLEAR_QUERY_WORDS))).toThrow(
    `closure job ${handle} isn't running`,
  );
});

it.each([
  { apart: HALF_TURN_CURVES * 10, pieces: HALF_TURN_CURVES },
  { apart: HALF_TURN_CURVES * 10 + STRAIGHT_STUDS, pieces: HALF_TURN_CURVES + 1 },
  { apart: HALF_TURN_CURVES * 10 - STRAIGHT_STUDS, pieces: null },
  { apart: 2 * STRAIGHT_STUDS, pieces: null },
])(
  "offers the turn back between two flush ends side by side $apart studs apart as $pieces pieces, in the gap closer and as the end's join",
  async ({ apart, pieces }) => {
    const bundle = await trackAndRoadBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const run: Run = [{ kind: "straight", count: 2 }];
    const reach = 2 * STRAIGHT_STUDS;
    layRun(layout, studPose(0, 0, EAST), run);
    layRun(layout, studPose(0, apart, EAST), run);
    const worker = vi.spyOn(LayoutTrackEngine.prototype, "trackJoinTargets");
    onTestFinished(() => worker.mockRestore());
    layout.closer.advance(Number.POSITIVE_INFINITY);
    const offer = offerBetween(layout, endAt(layout, reach, 0), endAt(layout, reach, apart));
    focusEnd(layout, endAt(layout, reach, 0));
    const joins = layout.extension.view()?.choices.filter((choice) => choice.kind === "join");
    const queried = worker.mock.calls.map(([, , from]) => from);
    worker.mockRestore();

    expect(queried).toContain(null);
    expect(queried.some((from) => from !== null)).toBe(true);
    expect(offer?.pieces ?? null).toBe(pieces);
    expect(joins?.map((choice) => choice.straights + choice.curves)).toEqual(
      pieces === null ? [] : [pieces],
    );
    if (!offer) return;
    expect(layOffer(layout, offer.key)).toEqual({
      joinsGoal: true,
      endsClosed: 2,
      joinsAdded: offer.pieces + 1,
      laid: pieces,
    });
  },
);

it("closes the parallel lines of a user's imported file with a half circle, and finds the same ends at every heading", async () => {
  const loader = container.get(PART_BUNDLE_LOADER);
  const bundle = await loader.load("standard", (part) => part.role === "track");
  const apart = HALF_TURN_CURVES * 10;
  const text = [
    "0 My parallel track lines",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    `1 16 ${STRAIGHT_STUDS * STUD_LDU} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 0 0 ${apart * STUD_LDU} 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 ${STRAIGHT_STUDS * STUD_LDU} 0 ${apart * STUD_LDU} 1 0 0 0 1 0 0 0 1 74746.dat`,
  ].join("\n");
  const instances = await importedTrack(loader, bundle, "my-parallel-track-lines.ldr", text);
  const track = modelTrackEnds(link, instances, bundle.parts, bundle.trackCatalog);
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const frame = latticeFrame(0, 0, 0);
  if (!frame) throw new Error("the origin is not on the lattice");
  const held = heldPieces(track, frame, LAID_STRAIGHT_PLATES);
  layout.syncHeld(held, [carrierAtOrigin(held.length)]);
  const joins = vi.spyOn(LayoutTrackEngine.prototype, "trackJoinTargets");
  try {
    layout.closer.advance(Number.POSITIVE_INFINITY);
    expect(joins).toHaveBeenCalled();
  } finally {
    joins.mockRestore();
  }
  const offers = layout.loops().closures;

  expect(layout.openEnds()).toHaveLength(4);
  expect(offers.map((offer) => offer.pieces)).toEqual([HALF_TURN_CURVES, HALF_TURN_CURVES]);
  const [first] = offers;
  if (!first) throw new Error("the imported lines have no closing offer");
  expect(layOffer(layout, first.key)).toEqual({
    joinsGoal: true,
    endsClosed: 2,
    joinsAdded: HALF_TURN_CURVES + 1,
    laid: HALF_TURN_CURVES,
  });

  const across = zeta16([0n, 0n, 0n, 0n, BigInt(apart), 0n, 0n, 0n]);
  const along = zeta16([BigInt(STRAIGHT_STUDS), 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
  for (let heading = 0; heading < 2 * HALF_TURN_16; heading++) {
    const ends = [
      pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), heading),
      pose16(rotateZeta16(across, heading), heading),
      pose16(rotateZeta16(along, heading), heading),
      pose16(rotateZeta16(addZeta16(across, along), heading), heading + HALF_TURN_16),
    ];
    const all = layout.joinTargets(ends, null);
    expect(all[0]?.map((target) => target.index)).toEqual([2, 3, 1]);
    expect(layout.joinTargets(ends, 0)).toEqual([all[0]]);
  }
});

const PLASTIC_CURVE = "ldraw:53400";
const SWAP_OFF_GRID = pose16(zeta16([3n, 1n, 0n, -2n, 5n, 0n, 1n, 0n]), 3);
const SWAP_RAISED_PLATES = 2;
const NO_HOLD = () => null;

function swapEndKeys(layout: TrackDrawing): ReadonlyArray<string> {
  return layout
    .openEnds()
    .map((end) => `${end.xLdu},${end.zLdu},${end.yPlates},${end.heading}`)
    .toSorted();
}

it.each([
  { from: NINE_VOLT_STRAIGHT, to: PLASTIC_STRAIGHT, rise: 0 },
  { from: PLASTIC_STRAIGHT, to: NINE_VOLT_STRAIGHT, rise: 1 },
  { from: NINE_VOLT_CURVE, to: PLASTIC_CURVE, rise: -1 },
  { from: RIGHT_SWITCH, to: "ldraw:75541-f2", rise: 0 },
])(
  "swaps a laid $from rising $rise plates off the stud grid for $to, leaving every end where it was",
  async ({ from, to, rise }) => {
    const bundle = await trackAndRoadBundle();
    const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
    const laid = placeableIndex(layout, from);
    layout.applyTrack({
      lift: [],
      lay: [
        {
          index: 0,
          piece: laid,
          pose: SWAP_OFF_GRID,
          yPlates: SWAP_RAISED_PLATES,
          rise,
          layer: 0,
          group: null,
          color: null,
        },
      ],
    });
    const ends = swapEndKeys(layout);
    const [swap] = layout.swaps(laid, placeableIndex(layout, to), NO_HOLD);
    if (swap?.kind === "swap") layout.applyTrack({ lift: [swap.before], lay: [swap.after] });

    expect({
      kind: swap?.kind,
      piece: layout.laidPieceView(0).piece,
      ends: swapEndKeys(layout),
    }).toEqual({ kind: "swap", piece: to, ends });
  },
);

it("never swaps a piece into an overlap, judging the swapped pieces against each other and against the pieces that stay", async () => {
  const bundle = await trackAndRoadBundle();
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straight = placeableIndex(layout, NINE_VOLT_STRAIGHT);
  layPiece(layout, straight, studPose(0, 0, 0));
  layPiece(layout, straight, studPose(8, -8, QUARTER_TURN_STEPS));
  layPiece(layout, straight, studPose(64, 0, 0));
  const before = [0, 1, 2].map((p) => layout.laidPiece(p));

  const swaps = layout.swaps(straight, placeableIndex(layout, PLASTIC_STRAIGHT), NO_HOLD);

  expect(swaps.map((swap) => (swap.kind === "kept" ? swap.block.code : swap.kind))).toEqual([
    TRACK_REASON.crossesPiece,
    TRACK_REASON.crossesPiece,
    "swap",
  ]);
  expect([0, 1, 2].map((p) => layout.laidPiece(p))).toEqual(before);
});

it("gives replaced track the owner and group all the lifted pieces share, and neither when they don't share one", async () => {
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const yard = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const straight = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === NINE_VOLT_STRAIGHT);
  layPiece(yard, straight, studPose(0, 0, 0));
  layPiece(yard, straight, studPose(16, 0, 0));
  const own = (
    owners: ReadonlyArray<number | undefined>,
    groups: ReadonlyArray<number | null> = [null, null],
  ) => {
    const lift = owners.map((_, at) => yard.laidPiece(at));
    yard.applyTrack({
      lift,
      lay: lift.map((at, i) => {
        const { owner: _owner, ...rest } = at;
        const owner = owners[i];
        const tagged = { ...rest, group: groups[i] ?? null };
        return owner === undefined ? tagged : { ...tagged, owner };
      }),
    });
  };
  const replace = () => {
    const order = [1, 0].map((at) => yard.laidPiece(at));
    const replacement = {
      pieces: order.map((at) => ({ piece: at.piece, placement: at.pose })),
      ends: [],
    };
    yard.applyTrack(yard.arrangementChange(replacement, studPose(0, 0, 0), 0, new Set([0, 1])));
    return Array.from({ length: yard.pieceCount }, (_, at) => {
      const laid = yard.laidPiece(at);
      return `${laid.owner ?? "none"} in ${laid.group ?? "no group"}`;
    });
  };
  own([7, 7], [2, 2]);
  const shared = replace();
  own([7, 3], [2, 5]);
  const split = replace();

  expect({ shared, split }).toEqual({
    shared: ["7 in 2", "7 in 2"],
    split: ["none in no group", "none in no group"],
  });
});
