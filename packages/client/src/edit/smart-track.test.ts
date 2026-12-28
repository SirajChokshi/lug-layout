import {
  installTestLayoutNow,
  layoutConfig,
  workerTrackKernel,
  layoutLinkForTests,
} from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type IPartBundleLoader,
  type PartBundle,
} from "@brr/catalog";
import {
  NO_END,
  PlanDelta,
  TRACK_SEGMENT,
  crossingOf,
  type StrokePath,
  turnoutOf,
  type PlanRegionContext,
  type ResumableClearClosure,
} from "@brr/domain";
import {
  PLATE_LDU,
  POSE16_IDENTITY,
  STUD_LDU,
  attachPose16,
  planeHypot,
  pose16,
  posesJoin16,
  zeta16,
  zeta16Direction,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import { INSTANCE_MATRIX_FLOATS, SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { writeFullRebuild, writeTrackChange } from "../plan/plan-producer.ts";
import { EDITOR, MODEL_IMPORTER, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { HeadlessBackend, NO_LOOK } from "./headless-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";
import {
  heldPieces,
  heldRuns,
  latticeFrame,
  modelTrackEnds,
  type FramedTrackPiece,
  type TrackInstances,
} from "../connect/model-track-ends.ts";
import {
  declareOutsideParts,
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { searchingClosures, settledClosures } from "./closure-search.test-support.ts";
import {
  CORPUS_LAYOUTS,
  CORPUS_STROKES,
  drawCorpusStroke,
  linePoints,
  polyline,
  seeded,
  studPose,
  type StudPoint,
} from "./stroke-corpus.test-support.ts";
import { GHOST_PART_LIFTED } from "@brr/render";
import type { SupportBandAt } from "./track-bands.ts";
import { mixedRailText } from "./mixed-rails.ts";
import type { RailHeadSource } from "./rail-heads.ts";
import { carrierAtOrigin } from "./track-carrier.test-support.ts";
import type { PieceCount, RailMismatch } from "./track-drag.ts";
import {
  TRACK_BLUEPRINTS,
  TrackDrawing,
  type PreviewGhost,
  type TrackBlueprint,
  type SmartDragOptions,
  type TrackEndView,
} from "./track-drawing.ts";
import { NO_TRACK_OBSTACLES, type TrackObstacles } from "./track-obstacles.ts";
import { TRACK_REASON } from "./track-reasons.ts";
import { trainSubject } from "../outcomes/reason-subjects.ts";
import type { TrackPiece } from "@brr/schema/bundle";
import { PART_SUBJECT } from "@brr/schema/outcome";
import { REASON, SUBJECT } from "../outcomes/outcome-codes.ts";
const layoutWorker = await layoutConfig();

const link = await layoutLinkForTests();
const onKernel = await workerTrackKernel();
const [, , workerClosures] = onKernel;

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const SMART_OFF_GOLDEN = new URL(
  "../../../test-fixtures/track-drawing/smart-off-strokes.json",
  import.meta.url,
);
const USERS_YARD = new URL("../../../import/test-data/my-twin-line-yard.ldr", import.meta.url);
const USERS_MILS_CORNER_FILE = "my-mils-corner.ldr";
const USERS_MILS_CORNER_DECK = "ldraw:91405";
const USERS_YARD_FILE = "my-twin-line-yard.ldr";
const USERS_SIDING_FILE = "my-six-wide-siding.ldr";
const USERS_SIDING = [
  "0 My six wide siding",
  `0 Name: ${USERS_SIDING_FILE}`,
  "0 Author: Brick Railroad tests, a user's own run of 6 Studs Wide straights",
  ...[160, 480, 800, 1120].map((x) => `1 72 ${x} 0 0 1 0 0 0 1 0 0 0 1 53401.dat`),
].join("\n");
const USERS_MAIN_FILE = "my-long-main.ldr";
const usersMain = (xLdu = 0, zLdu = 0): string =>
  [
    "0 My long main",
    `0 Name: ${USERS_MAIN_FILE}`,
    "0 Author: Brick Railroad tests, a user's own long 9V main laid by hand",
    ...Array.from(
      { length: 12 },
      (_v, i) => `1 72 ${xLdu + 160 + 320 * i} 0 ${zLdu} 1 0 0 0 1 0 0 0 1 74746.dat`,
    ),
  ].join("\n");
const OFF_GRID_LDU = 7;
const USERS_MAIN = usersMain();
const USERS_WIDE_YARD_FILE = "my-wide-yard.ldr";
const USERS_WIDE_YARD_LINES_STUDS = [0, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352];
const USERS_WIDE_YARD = [
  "0 My wide yard",
  `0 Name: ${USERS_WIDE_YARD_FILE}`,
  "0 Author: Brick Railroad tests, a user's own yard of eleven 9V lines side by side",
  ...USERS_WIDE_YARD_LINES_STUDS.flatMap((line) =>
    Array.from(
      { length: 20 },
      (_v, i) => `1 72 ${320 * i - 3040} 0 ${-20 * line} 1 0 0 0 1 0 0 0 1 74746.dat`,
    ),
  ),
].join("\n");
const USERS_MILS_CORNER = new URL(
  "../../../test-fixtures/mils/my-mils-corner.ldr",
  import.meta.url,
);
const STRAIGHT = "ldraw:74746";
const SIX_WIDE_STRAIGHT = "ldraw:53401";
const TWELVE_VOLT_STRAIGHT = "ldraw:3240bc01";
const SLOTTED_RAIL = "ldraw:3228bc01";
const NEXT_STRAIGHT_STUDS = 16;
const SWITCH_BLOCKING_STUDS = 16;
const LINE_STRAIGHTS = 8;
const CROSSED_STRAIGHT_STUDS = 16;
const TOO_CLOSE_BESIDE_STUDS = [-7, -6, -5];
const CLEAR_BESIDE_STUDS = 8;
const FAST_EVERY_POINT = 8;
const TWIN_LINE_GAP_STUDS = 32;
const PLATES_OFF_THE_DRAWING_HEIGHT = [1, 2];
const RAISED_LEVEL_PLATES = 2;
const RAMP_TOP_PLATES = 6;
const RAMP_RISE_PLATES = 2;
const ACROSS_THE_RAMPS_TOP_PIECE: ReadonlyArray<StudPoint> = [
  [72, 40],
  [72, -40],
];
const STROKES_AT_A_LINE: ReadonlyArray<ReadonlyArray<StudPoint>> = [
  [
    [40, 44],
    [40, -60],
  ],
  [
    [24, 1],
    [54, 14],
    [80, 16],
  ],
  [
    [24, 40],
    [50, 10],
    [70, 0.5],
  ],
];
const TURNS_SHORT_OF_THE_LINE_STUDS = [8, 12, 20];
const TURN_THAT_FITS_STUDS = 56;
const PRESSED_OFF_THE_MIDDLE_STUDS = [-3, 0, 3];
const PRESSED_ALONG_THE_LINE_STUDS = [10, 24, 90];
const BRANCH_PAST_A_RAMP: ReadonlyArray<StudPoint> = [
  [20, 0.4],
  [70, 14],
  [200, 40],
];
const BRANCH_BESIDE_A_MODEL: ReadonlyArray<StudPoint> = [
  [20, 0.4],
  [74, 14],
  [114, 40],
];
const BESIDE_THE_LINE: StudRect = [-20, 5.5, 200, 7.5];
const FOLLOWED_LINE_FROM_STUDS = 76;
const FOLLOWED_LINE_STUDS = [0, 16, 56];
const FOLLOWED_LONG_LINE_STUDS = [...FOLLOWED_LINE_STUDS, 88, 120];
const LONG_LINE_START_STUDS = -96;
const LONG_LINE_STRAIGHTS = 14;
const OFF_THE_LINE_STROKES: ReadonlyArray<ReadonlyArray<StudPoint>> = [
  [
    [-30, 20],
    [-50, 20],
  ],
  [[-18, 28]],
];
const STRAIGHT_PAST_THE_CURVE: ReadonlyArray<StudPoint> = [
  [40, 0.5],
  [70, 0.5],
  [170, -3],
];
const STOPPED_SHORT_STROKES: ReadonlyArray<readonly [StudPoint, StudPoint]> = [
  [
    [15, 28],
    [2, 10],
  ],
  [
    [40, 40],
    [10, 10],
  ],
  [
    [40, 40],
    [14, 14],
  ],
];
const STOPPED_SHORT_OF_STUDS = 72;
const USERS_YARD_OUTER_LINE = -16;
const PROPERTY_STROKES = 64;
const PROPERTY_SEED = 0x51de_c0de;
const PENDING_STROKES = 24;
const PENDING_SEED = 0x5ea_4c4e;
const DIFFERENCES_SHOWN = 5;
const SETTLING_FRAMES = 8;
const OPEN_GROUND_LINE = 3;
const OPEN_GROUND_TURN = 48;
const OPEN_GROUND_GOAL: StudPoint = [112, 16];
const FIELD_STUDS = 200;
const TIMEOUT_MS = 300_000;
const RAMPED_TO_PLATES = 4;
const RAISED_PLATES = 8;
const RAISED_STRAIGHTS = 6;
const USERS_YARD_PLATES = -1;
const SEAM_STUDS = 50;
const OVAL_SIZE = 4;
const CURVE = "ldraw:74747";
const BRANCHING_RIGHT = "ldraw:75541-f1";
const CROSSING_PART = "ldraw:32087";
const CURVE_STROKE_STUDS = 14;
const CURVE_APPROACH_STUDS = 44;
const MIDWAY_STUDS = 48;
const SEAM_BEFORE_MIDWAY_STUDS = 46;
const SLOW_STEP_STUDS = 0.5;
const SLOW_SPIRAL = {
  start: [56, 0],
  innerStuds: 29,
  outerStuds: 83,
  facing: 2.96,
  turns: -1.3,
  steps: 682,
  movesDrawn: 150,
} as const;
const SLOW_SEMICIRCLE = { radiusStuds: 40, stepStuds: 0.4, turns: 0.5 } as const;
const NORMAL_SPEED_EVERY = 3;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

let railHeads: RailHeadSource;
let bundle: PartBundle;
let loader: IPartBundleLoader;

function clientContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused", ...layoutWorker }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  installTestLayoutNow(container);
  return container;
}

beforeAll(async () => {
  loader = clientContainer().get(PART_BUNDLE_LOADER);
  bundle = await loader.load("standard", (part) => part.role === "track");
  railHeads = { compiler: (await loader.loadIndex("standard")).compiler };
});

function pieceIndex(id: string): number {
  const index = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === id);
  if (index < 0) throw new Error(`${id} is not in the track catalog`);
  return index;
}

function drawingWith(
  colors: ColorTable,
  smart: boolean,
  closures: () => ResumableClearClosure = onKernel[1],
): TrackDrawing {
  const made = new TrackDrawing(
    { ...bundle, ...railHeads },
    bundle.parts,
    colors,
    onKernel[0],
    closures,
  );
  made.setSmart(smart);
  return made;
}

function drawing(smart: boolean, closures?: () => ResumableClearClosure): TrackDrawing {
  return drawingWith(new ColorTable(bundle), smart, closures);
}

function layLine(
  layout: TrackDrawing,
  start: StudPoint,
  heading: number,
  count: number,
  yPlates = 0,
  straightId = STRAIGHT,
): void {
  const straight = pieceIndex(straightId);
  const along = heading === 0 ? [1, 0] : [0, 1];
  for (let i = 0; i < count; i++) {
    const pose = studPose(
      start[0] + (along[0] ?? 0) * 16 * i,
      start[1] + (along[1] ?? 0) * 16 * i,
      heading,
    );
    layout.applyTrack(layout.arrangementChange(layout.arrangementOfPiece(straight), pose, yPlates));
  }
}

function placedText(partIndex: number, xLdu: number, zLdu: number): string {
  return `${bundle.parts[partIndex]?.id ?? partIndex} ${xLdu.toFixed(1)} ${zLdu.toFixed(1)}`;
}

function liftedMarks(ghost: PreviewGhost | null): ReadonlyArray<string> {
  if (!ghost) return [];
  const { instances, glyphs } = ghost;
  const marked: string[] = [];
  for (let i = 0; i < instances.count; i++) {
    if (glyphs.parts?.[i] !== GHOST_PART_LIFTED) continue;
    const o = i * INSTANCE_MATRIX_FLOATS;
    marked.push(
      placedText(
        instances.partIndex[i] ?? -1,
        instances.originX + (instances.matrices[o + 3] ?? 0),
        instances.originZ + (instances.matrices[o + 11] ?? 0),
      ),
    );
  }
  return marked.toSorted();
}

function stroke(layout: TrackDrawing, points: ReadonlyArray<StudPoint>, smart?: SmartDragOptions) {
  const [first, ...rest] = points;
  if (!first) throw new Error("a stroke has at least one point");
  const before = layout.pieceCount;
  layout.beginDrag(
    first[0] * STUD_LDU,
    first[1] * STUD_LDU,
    Math.round(first[0]) * STUD_LDU,
    Math.round(first[1]) * STUD_LDU,
    smart,
  );
  for (const [x, z] of rest) layout.moveDrag(x * STUD_LDU, z * STUD_LDU);
  const view = layout.dragView();
  const ghost = layout.ghost();
  const outcome = layout.endDrag();
  const lifted = outcome.change.lift
    .map((at) => {
      const piece = layout.laidPieceView(at.index);
      return placedText(layout.pieceByIndex(at.piece).partIndex, piece.xLdu, piece.zLdu);
    })
    .toSorted();
  layout.applyTrack(outcome.change);
  const laid = outcome.change.lay.map((at) => bundle.trackCatalog.pieces[at.piece]?.id ?? "");
  return { view, ghost, outcome, laid, lifted, before };
}

function isTurnout(id: string): boolean {
  const piece = bundle.trackCatalog.pieces.find((candidate) => candidate.id === id);
  if (!piece) return false;
  return turnoutOf({ id, connectors: piece.connectors.map((c) => c.pose) }, piece.routes) !== null;
}

function onLaidPiece(layout: TrackDrawing, pick: number): StudPoint {
  const piece = layout.laidPieceView(Math.floor(pick * layout.pieceCount));
  return [piece.xLdu / STUD_LDU, piece.zLdu / STUD_LDU];
}

function crossoverSpacingStuds(): number {
  const layout = drawing(false);
  const crossover = layout.blueprint("crossover", 0, 0);
  if (!crossover) throw new Error("the 9V crossover blueprint is not offered");
  const zs = crossover.pieces
    .filter(({ piece }) => isTurnout(bundle.trackCatalog.pieces[piece]?.id ?? ""))
    .map(({ placement }) => zeta16ToStuds(placement.position).z);
  return Math.round(Math.max(...zs) - Math.min(...zs));
}

function laidTurnouts(
  layout: TrackDrawing,
): ReadonlyArray<{ readonly id: string; readonly zStuds: number }> {
  return Array.from({ length: layout.pieceCount }, (_v, p) => layout.laidPieceView(p))
    .filter((piece) => isTurnout(piece.piece))
    .map((piece) => ({ id: piece.piece, zStuds: piece.zLdu / STUD_LDU }));
}

function lineToLine(apart: number) {
  const layout = drawing(true);
  layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
  layLine(layout, [0, apart], 0, LINE_STRAIGHTS);
  const drawn = stroke(
    layout,
    polyline([
      [20, 0.4],
      [60, apart / 2],
      [100, apart - 0.4],
    ]),
  );
  return { drawn, layout, faults: endsJoinedOrOpen(layout, allPieces(layout)) };
}

function trackRows(delta: PlanDelta, rows = new Map<number, string>()): Map<number, string> {
  for (let r = 0; r < delta.removalCount; r++) {
    if (delta.removalSegment[r] === TRACK_SEGMENT) rows.delete(delta.removalSource[r] ?? -1);
  }
  for (let w = 0; w < delta.writeCount; w++) {
    if (delta.writeSegment[w] !== TRACK_SEGMENT) continue;
    rows.set(
      delta.writeSource[w] ?? -1,
      `${delta.ref[w]}|${delta.labelA[w]}|${delta.chunkKey[w]}|${delta.slot[w]}`,
    );
  }
  return rows;
}

function allTrackRows(layout: TrackDrawing): Map<number, string> {
  const delta = new PlanDelta();
  writeFullRebuild(delta, [], layout);
  return trackRows(delta);
}

function studRect(minX: number, minZ: number, maxX: number, maxZ: number) {
  return {
    minX: minX * STUD_LDU,
    minZ: minZ * STUD_LDU,
    maxX: maxX * STUD_LDU,
    maxZ: maxZ * STUD_LDU,
  };
}

function allPieces(layout: TrackDrawing): ReadonlyArray<number> {
  return Array.from({ length: layout.pieceCount }, (_v, p) => p);
}

function pieceAt(layout: TrackDrawing, xStuds: number, zStuds: number): number {
  const found = allPieces(layout).find((p) => {
    const piece = layout.laidPieceView(p);
    return piece.xLdu === xStuds * STUD_LDU && piece.zLdu === zStuds * STUD_LDU;
  });
  if (found === undefined) throw new Error(`no laid piece is centred on ${xStuds}, ${zStuds}`);
  return found;
}

type StudRect = readonly [minX: number, minZ: number, maxX: number, maxZ: number];

function modelOver(rect: StudRect): TrackObstacles {
  return {
    ...NO_TRACK_OBSTACLES,
    rects: Float64Array.from(rect, (studs) => studs * STUD_LDU),
    owners: new Int32Array(1),
    unseated: new Uint8Array(1),
    blockers: [{ kind: SUBJECT.placement, id: "raised-deck", name: "Raised deck" }],
  };
}

function raisedOnly(rect: StudRect): SupportBandAt {
  const obstacles = modelOver(rect);
  return (_low, high) => ({ obstacles: high > 0 ? obstacles : NO_TRACK_OBSTACLES, pending: false });
}

function isCrossing(id: string): boolean {
  const piece = bundle.trackCatalog.pieces.find((candidate) => candidate.id === id);
  if (!piece) return false;
  return crossingOf({ id, connectors: piece.connectors.map((c) => c.pose) }, piece.routes) !== null;
}

function endsJoinedOrOpen(
  layout: TrackDrawing,
  pieces: ReadonlyArray<number>,
): ReadonlyArray<string> {
  const { layout: combined, graph } = layout.playTrack();
  const open = layout.endPoses();
  const faults: string[] = [];
  for (const piece of pieces) {
    const last = graph.endStart[piece + 1] ?? 0;
    for (let end = graph.endStart[piece] ?? 0; end < last; end++) {
      const pose = combined.connectorPose(piece, graph.endConnector[end] ?? 0);
      const partner = graph.endPartner[end] ?? NO_END;
      if (partner !== NO_END) {
        const other = combined.connectorPose(
          graph.endPlacement[partner] ?? 0,
          graph.endConnector[partner] ?? 0,
        );
        if (!posesJoin16(pose, other)) faults.push(`piece ${piece} end ${end} joins inexactly`);
        continue;
      }
      if (!open.some((candidate) => posesJoin16(pose, candidate) || samePose(pose, candidate))) {
        faults.push(`piece ${piece} end ${end} is neither joined nor reported open`);
      }
    }
  }
  if (layout.coincidentEndIssues() > 0) faults.push("coincident ends left unjoined");
  return faults;
}

function samePose(a: Pose16, b: Pose16): boolean {
  return a.heading === b.heading && a.position.every((c, k) => c === b.position[k]);
}

function slowSpiral(): StudPoint[] {
  const { start, innerStuds, outerStuds, facing, turns, steps, movesDrawn } = SLOW_SPIRAL;
  const centre = [
    start[0] - innerStuds * Math.cos(facing),
    start[1] - innerStuds * Math.sin(facing),
  ];
  return Array.from({ length: movesDrawn + 1 }, (_v, i): StudPoint => {
    const t = i / steps;
    const radius = innerStuds + t * (outerStuds - innerStuds);
    const angle = facing + t * turns * 2 * Math.PI;
    return [
      (centre[0] ?? 0) + radius * Math.cos(angle),
      (centre[1] ?? 0) + radius * Math.sin(angle),
    ];
  });
}

async function importedInstances(name: string, text: string): Promise<TrackInstances> {
  const imported = await new InThreadModelImporter(loader, servedConnectors(loader)).importText(
    name,
    text,
  );
  const kept: number[] = [];
  const partIndex: number[] = [];
  for (let instance = 0; instance < imported.instanceCount; instance++) {
    const id = imported.partIds[imported.partIndex[instance] ?? -1];
    const index = bundle.parts.findIndex((candidate) => candidate.id === id);
    if (index < 0) continue;
    kept.push(instance);
    partIndex.push(index);
  }
  const matrices = new Float64Array(kept.length * INSTANCE_MATRIX_FLOATS);
  kept.forEach((instance, k) => {
    const from = instance * INSTANCE_MATRIX_FLOATS;
    matrices.set(
      imported.partTransforms.subarray(from, from + INSTANCE_MATRIX_FLOATS),
      k * INSTANCE_MATRIX_FLOATS,
    );
  });
  return { count: kept.length, partIndex, matrices };
}

function slowSemicircle(end: TrackEndView): StudPoint[] {
  const { radiusStuds, stepStuds, turns } = SLOW_SEMICIRCLE;
  const x = end.xLdu / STUD_LDU;
  const z = end.zLdu / STUD_LDU;
  const centreX = x - radiusStuds * Math.sin(end.headingRadians);
  const centreZ = z + radiusStuds * Math.cos(end.headingRadians);
  const from = Math.atan2(z - centreZ, x - centreX);
  const sweep = 2 * Math.PI * turns;
  const steps =
    NORMAL_SPEED_EVERY * Math.ceil((sweep * radiusStuds) / stepStuds / NORMAL_SPEED_EVERY);
  return Array.from({ length: steps + 1 }, (_v, i): StudPoint => {
    const angle = from + (sweep * i) / steps;
    return [centreX + radiusStuds * Math.cos(angle), centreZ + radiusStuds * Math.sin(angle)];
  });
}

function atNormalSpeed(points: ReadonlyArray<StudPoint>): StudPoint[] {
  return points.filter((_point, i) => i % NORMAL_SPEED_EVERY === 0);
}

function stepsOf(points: ReadonlyArray<StudPoint>): number[] {
  return points.slice(1).map((point, i) => {
    const before = points[i] ?? point;
    return planeHypot(point[0] - before[0], point[1] - before[1]);
  });
}

async function usersYardInstances(): Promise<TrackInstances> {
  return importedInstances(USERS_YARD_FILE, await readFile(USERS_YARD, "utf8"));
}

function laidFrom(
  layout: TrackDrawing,
  instances: TrackInstances,
  raisedPlates = 0,
): ReadonlyArray<number> {
  const track = modelTrackEnds(link, instances, bundle.parts, bundle.trackCatalog);
  const frame = latticeFrame(0, 0, 0);
  if (!frame) throw new Error("the origin is a lattice frame");
  const pieces = heldPieces(track, frame, raisedPlates);
  for (const piece of pieces) {
    layout.applyTrack(
      layout.arrangementChange(
        layout.arrangementOfPiece(piece.catalogIndex),
        piece.placement,
        piece.yPlates,
      ),
    );
  }
  return pieces.map((piece) => piece.yPlates);
}

async function filePieces(name: string, text: string): Promise<ReadonlyArray<FramedTrackPiece>> {
  const track = modelTrackEnds(
    link,
    await importedInstances(name, text),
    bundle.parts,
    bundle.trackCatalog,
  );
  const frame = latticeFrame(0, 0, 0);
  if (!frame) throw new Error("the origin is a lattice frame");
  return [...heldPieces(track, frame, 0), ...heldRuns(track, frame, 0, 1)];
}

async function placedAsModel(layout: TrackDrawing, name: string, text: string): Promise<void> {
  const pieces = await filePieces(name, text);
  const carrier = carrierAtOrigin(pieces.length);
  layout.syncHeld(pieces, [
    { ...carrier, model: { ...carrier.model, placeable: { label: name } } },
  ]);
}

async function laidAsTrack(layout: TrackDrawing, name: string, text: string): Promise<void> {
  layPieces(layout, await filePieces(name, text));
}

function layPieces(layout: TrackDrawing, pieces: ReadonlyArray<FramedTrackPiece>): void {
  for (const piece of pieces) {
    layout.applyTrack(
      layout.arrangementChange(layout.arrangementOfPiece(piece.catalogIndex), piece.placement, 0),
    );
  }
}

async function usersYardLaid(layout: TrackDrawing): Promise<number> {
  return laidFrom(layout, await usersYardInstances(), -USERS_YARD_PLATES).length;
}

async function layoutOf(smart: boolean, kind: "oval" | "corner"): Promise<TrackDrawing> {
  const layout = drawing(smart);
  if (kind === "corner") {
    layout.setDrawingPlates(await usersMilsCornerLaid(layout));
    return layout;
  }
  blueprintLaid(layout, "oval", OVAL_SIZE);
  return layout;
}

async function usersMilsCornerLaid(layout: TrackDrawing): Promise<number> {
  const heights = laidFrom(
    layout,
    await importedInstances(
      declareOutsideParts(USERS_MILS_CORNER_FILE, [USERS_MILS_CORNER_DECK]),
      await readFile(USERS_MILS_CORNER, "utf8"),
    ),
  );
  return Math.max(...heights);
}

it(
  "lays the catalog crossing where a stroke from open ground crosses a laid run, in place of the one straight it fits exactly, and joins every end exactly or leaves it open",
  async () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    const crossed = stroke(
      layout,
      polyline([
        [64.4, -44],
        [65.1, 0],
        [63.6, 44],
      ]),
    );

    expect(crossed.view).toMatchObject({ replaces: 1, noFit: null, blocked: null });
    expect(
      crossed.outcome.change.lift.map((at) => bundle.trackCatalog.pieces[at.piece]?.id),
    ).toEqual([STRAIGHT]);
    expect(crossed.laid.filter(isCrossing)).toEqual(["ldraw:32087"]);
    expect(crossed.laid.length).toBeGreaterThan(4);
    expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
    expect(layout.openEnds()).toHaveLength(4);
    expect(layout.joinedPairs()).toBe(layout.pieceCount - 1);
  },
  TIMEOUT_MS,
);

it.each([STRAIGHT, SIX_WIDE_STRAIGHT])(
  "lays a line drawn straight across a laid %s run from open ground as straights through the crossing, pressed at any stud along one of the run's straights: no curve, both new ends on the stud grid and no further from the stroke than half a straight",
  async (straight) => {
    const acrossFrom = 2 * CROSSED_STRAIGHT_STUDS;
    const drawn = Array.from({ length: CROSSED_STRAIGHT_STUDS }, (_v, offset) => {
      const layout = drawing(true);
      layLine(layout, [0, 0], 0, LINE_STRAIGHTS, 0, straight);
      const x = acrossFrom + offset;
      const crossed = stroke(
        layout,
        polyline([
          [x, -64],
          [x, 64],
        ]),
      );
      const ends = layout.openEnds().filter((end) => end.zLdu !== 0);
      return {
        crossings: crossed.laid.filter(isCrossing).length,
        curves: crossed.view?.curves,
        ends: ends.length,
        offGrid: ends.filter((end) => end.xLdu % STUD_LDU !== 0 || end.zLdu % STUD_LDU !== 0)
          .length,
        furtherThanHalfAStraight: ends.filter(
          (end) => Math.abs(end.xLdu / STUD_LDU - x) > CROSSED_STRAIGHT_STUDS / 2,
        ).length,
        unjoined: endsJoinedOrOpen(layout, allPieces(layout)).length,
      };
    });

    expect(drawn).toEqual(
      drawn.map(() => ({
        crossings: 1,
        curves: 0,
        ends: 2,
        offGrid: 0,
        furtherThanHalfAStraight: 0,
        unjoined: 0,
      })),
    );
  },
  TIMEOUT_MS,
);

function plasticPicked(layout: TrackDrawing): string {
  const plastic = layout.brushes().find((brush) => brush.system === "ldraw:53401");
  if (!plastic || !layout.useBrush(plastic.id))
    throw new Error("no brush draws the plastic system");
  return plastic.id;
}

function plasticOnly(laid: ReadonlyArray<string>): ReadonlyArray<string> {
  return laid.filter((id) => id !== "ldraw:53401" && id !== "ldraw:53400");
}

it(
  "with the RC / Powered Up system picked, smart track still lays the catalog crossing across a laid 9V run and the catalog switch to branch off it, each joined exactly, and draws the rest of each run in that system",
  async () => {
    const crossing = drawing(true);
    layLine(crossing, [0, 0], 0, LINE_STRAIGHTS);
    const crossingBrush = plasticPicked(crossing);
    const crossed = stroke(
      crossing,
      polyline([
        [64.4, -44],
        [65.1, 0],
        [63.6, 44],
      ]),
    );
    const branching = drawing(true);
    layLine(branching, [0, 0], 0, LINE_STRAIGHTS);
    plasticPicked(branching);
    const branched = stroke(
      branching,
      polyline([
        [40, 0.5],
        [70, 10],
        [110, 40],
      ]),
    );
    const drawnAcross = crossed.laid.filter((id) => !isCrossing(id));
    const drawnOff = branched.laid.filter((id) => !isTurnout(id));

    expect(crossing.activeBrush?.id).toBe(crossingBrush);
    expect(crossed.laid.filter(isCrossing)).toEqual(["ldraw:32087"]);
    expect(drawnAcross.length).toBeGreaterThan(0);
    expect(plasticOnly(drawnAcross)).toEqual([]);
    expect(endsJoinedOrOpen(crossing, allPieces(crossing))).toEqual([]);
    expect(crossing.openEnds()).toHaveLength(4);
    expect(branched.view).toMatchObject({ replaces: 2, noFit: null, blocked: null });
    expect(laidTurnouts(branching)).toHaveLength(1);
    expect(drawnOff.length).toBeGreaterThan(0);
    expect(plasticOnly(drawnOff)).toEqual([]);
    expect(endsJoinedOrOpen(branching, allPieces(branching))).toEqual([]);
    expect(branching.openEnds()).toHaveLength(3);
  },
  TIMEOUT_MS,
);

it(
  "crosses both lines of a double track a straight apart, and where the second line is out of step lays nothing at all, saying no part fits",
  async () => {
    const inStep = drawing(true);
    layLine(inStep, [0, 0], 0, LINE_STRAIGHTS);
    layLine(inStep, [0, 32], 0, LINE_STRAIGHTS);
    const both = stroke(
      inStep,
      polyline([
        [56, -40],
        [56.5, 16],
        [56, 72],
      ]),
    );
    const outOfStep = drawing(true);
    layLine(outOfStep, [0, 0], 0, LINE_STRAIGHTS);
    layLine(outOfStep, [0, 24], 0, LINE_STRAIGHTS);
    const first = stroke(
      outOfStep,
      polyline([
        [56, -40],
        [56, 64],
      ]),
    );

    expect(both.laid.filter(isCrossing)).toHaveLength(2);
    expect(both.outcome.change.lift).toHaveLength(2);
    expect(both.view).toMatchObject({ noFit: null, blocked: null });
    expect(endsJoinedOrOpen(inStep, allPieces(inStep))).toEqual([]);
    expect(first.outcome.change).toEqual({ lift: [], lay: [] });
    expect(first.view).toMatchObject({ noFit: "no-exact", closure: "blocked", pieces: 0 });
    expect(first.outcome).toMatchObject({ noFit: "no-exact", refusal: "blocked" });
    expect(endsJoinedOrOpen(outOfStep, allPieces(outOfStep))).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "from an open end no exact run reaches a crossing out of line, so the run stops short before the laid track, lifts nothing, and says no part fits with how far the nearest crossing is from the run's line and from whole straights",
  async () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    layLine(layout, [67, -48], 4, 1);
    const across = stroke(
      layout,
      polyline([
        [67, -32],
        [67, 48],
      ]),
    );

    expect(across.view).toMatchObject({ fromOpenEnd: true, noFit: "no-exact", replaces: 0 });
    expect(across.outcome.change.lift).toEqual([]);
    expect(across.laid.filter(isCrossing)).toEqual([]);
    expect(across.outcome.noFit).toBe("no-exact");
    const crossing = { kind: PART_SUBJECT, id: "ldraw:32087", name: "Train Track 9V Crossing" };
    const missed = [
      { code: TRACK_REASON.fitLeft, subjects: [crossing], count: 5 },
      { code: TRACK_REASON.fitNearer, subjects: [crossing], count: 8 },
    ];
    expect({ view: across.view?.fitMiss, outcome: across.outcome.fitMiss }).toEqual({
      view: missed,
      outcome: missed,
    });
  },
  TIMEOUT_MS,
);

const loco = trainSubject("10133-1 Burlington Northern");

it(
  "never lifts a laid piece it may not, so the run stops short as with smart track off and says what holds the piece",
  async () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    const { view, outcome } = stroke(
      layout,
      polyline([
        [64, -44],
        [64, 44],
      ]),
      {
        liftRefusal: () => ({ code: TRACK_REASON.trainOnPiece, subjects: [loco] }),
        thirdParty: false,
      },
    );

    expect(view).toMatchObject({
      noFit: null,
      replaces: 0,
      blocked: {
        code: TRACK_REASON.trainOnPiece,
        subjects: [loco, { kind: SUBJECT.trackPiece, name: "Train Track 9V Straight" }],
      },
    });
    expect(outcome.change.lift).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "with Smart track off, says it is what stops a stroke across or pressed on laid track it would handle, on a 9V line, a 6 Studs Wide run and a user's own yard read from their .ldr and laid as track, and not while it is on or where it may not lift the piece",
  async () => {
    const tracks: ReadonlyArray<{
      readonly name: string;
      readonly lay: (layout: TrackDrawing) => Promise<unknown>;
      readonly across: ReadonlyArray<StudPoint>;
      readonly pressed: ReadonlyArray<StudPoint>;
    }> = [
      {
        name: "9V line",
        lay: nineVoltLine,
        across: [
          [72, -40],
          [72, 40],
        ],
        pressed: [
          [40, 0.5],
          [70, 10],
          [110, 40],
        ],
      },
      {
        name: "6 Studs Wide run",
        lay: sixWideLine,
        across: [
          [72, -40],
          [72, 40],
        ],
        pressed: [
          [40, 0.5],
          [70, 10],
          [110, 40],
        ],
      },
      {
        name: "user's yard",
        lay: usersYardLaid,
        across: [
          [40, 24],
          [40.6, -8],
          [40, -56],
        ],
        pressed: [
          [40, 0.4],
          [60, 14],
          [90, 40],
        ],
      },
    ];
    const locked: SmartDragOptions = {
      liftRefusal: () => ({ code: REASON.trackLocked, subjects: [] }),
      thirdParty: false,
    };
    const observed = [];
    for (const track of tracks) {
      for (const [kind, points] of [
        ["across", track.across],
        ["pressed on", track.pressed],
      ] as const) {
        const drawn = async (smart: boolean, options?: SmartDragOptions) => {
          const layout = drawing(smart);
          await track.lay(layout);
          return stroke(layout, polyline(points), options);
        };
        const off = await drawn(false);
        const lockedOff = await drawn(false, locked);
        const on = await drawn(true);
        observed.push({
          stroke: `${kind} the ${track.name}`,
          blocked: off.view?.blocked,
          shown: off.view?.smartSkip,
          released: off.outcome.smartSkip,
          locked: lockedOff.view?.smartSkip,
          on: [on.view?.smartSkip, on.outcome.smartSkip],
        });
      }
    }

    expect(observed).toEqual(
      tracks.flatMap((track) =>
        ["across", "pressed on"].map((kind) => ({
          stroke: `${kind} the ${track.name}`,
          blocked: expect.objectContaining({ code: TRACK_REASON.crossesPiece }),
          shown: { kind: "off" },
          released: { kind: "off" },
          locked: null,
          on: [null, null],
        })),
      ),
    );
  },
  TIMEOUT_MS,
);

it(
  "with Smart track on, a stroke across or pressed on a model's own track joins it exactly and lifts nothing, for a user's yard and a user's 6 Studs Wide siding each placed as a model, says nothing with Smart track off, and crosses the same pieces once they are laid track",
  async () => {
    const files: ReadonlyArray<{
      readonly name: string;
      readonly text: string;
      readonly across: ReadonlyArray<StudPoint>;
      readonly pressed: ReadonlyArray<StudPoint>;
    }> = [
      {
        name: USERS_YARD_FILE,
        text: await readFile(USERS_YARD, "utf8"),
        across: [
          [40, 24],
          [40.6, -8],
          [40, -56],
        ],
        pressed: [
          [40, 0.4],
          [60, 14],
          [90, 40],
        ],
      },
      {
        name: USERS_SIDING_FILE,
        text: USERS_SIDING,
        across: [
          [24, -40],
          [24, 40],
        ],
        pressed: [
          [40, 0.5],
          [60, 10],
          [80, 30],
        ],
      },
    ];
    const observed = [];
    for (const file of files) {
      for (const [kind, points] of [
        ["across", file.across],
        ["pressed on", file.pressed],
      ] as const) {
        const drawn = async (smart: boolean, lay: typeof placedAsModel) => {
          const layout = drawing(smart);
          await lay(layout, file.name, file.text);
          return { layout, ...stroke(layout, polyline(points)) };
        };
        const placed = await drawn(true, placedAsModel);
        const off = await drawn(false, placedAsModel);
        const laid = await drawn(true, laidAsTrack);
        const { graph, layout: combined } = placed.layout.playTrack();
        const laidCount = placed.layout.pieceCount;
        const endPose = (end: number) =>
          combined.connectorPose(graph.endPlacement[end] ?? 0, graph.endConnector[end] ?? 0);
        const modelEnds = Array.from(
          {
            length: (graph.endStart[graph.placementCount] ?? 0) - (graph.endStart[laidCount] ?? 0),
          },
          (_v, k) => endPose((graph.endStart[laidCount] ?? 0) + k),
        );
        let modelJoins = 0;
        for (let end = 0; end < (graph.endStart[laidCount] ?? 0); end++) {
          if (modelEnds.some((model) => posesJoin16(endPose(end), model))) modelJoins++;
        }
        observed.push({
          stroke: `${kind} ${file.name}`,
          joinsModel: modelJoins > 0,
          part: kind === "across" ? placed.laid.some(isCrossing) : placed.laid.some(isTurnout),
          exact: endsJoinedOrOpen(
            placed.layout,
            Array.from({ length: laidCount }, (_v, p) => p),
          ),
          shown: placed.view?.smartSkip,
          released: placed.outcome.smartSkip,
          lifted: placed.outcome.change.lift.length,
          off: off.view?.smartSkip,
          laid: { skip: laid.view?.smartSkip, lifts: laid.outcome.change.lift.length > 0 },
        });
      }
    }

    expect(observed).toEqual(
      files.flatMap((file) =>
        ["across", "pressed on"].map((kind) => ({
          stroke: `${kind} ${file.name}`,
          joinsModel: true,
          part: true,
          exact: [],
          shown: null,
          released: null,
          lifted: 0,
          off: null,
          laid: { skip: null, lifts: true },
        })),
      ),
    );
  },
  TIMEOUT_MS,
);

function framesIn(layout: TrackDrawing): ReadonlyArray<number | undefined> {
  return Array.from({ length: layout.pieceCount }, (_v, p) => layout.laidPiece(p).frame?.id);
}

function restoredIn(
  records: ReturnType<TrackDrawing["records"]>,
  pieces: ReadonlyArray<FramedTrackPiece>,
  frame: { readonly id: number },
): boolean {
  const layout = drawing(true);
  const restored = layout.restore(records);
  if (!restored.ok) return false;
  const carrier = carrierAtOrigin(pieces.length);
  layout.syncHeld(pieces, [carrier]);
  return framesIn(layout).every((id) => id === frame.id);
}

const USERS_OFF_GRID_FILE = "my-off-grid-siding.ldr";
const USERS_OFF_GRID = new URL(`../../../import/test-data/${USERS_OFF_GRID_FILE}`, import.meta.url);
const SIDING_ON_TABLE_PLATES = 1;
const ACROSS_USERS_SIDING = polyline([
  [40.5, 24.5],
  [41.1, -7.5],
  [40.5, -55.5],
]);
const ONE_HEADING_STEP = 1;

async function usersSidingRun(xLdu: number, frameId: number) {
  const track = modelTrackEnds(
    link,
    await importedInstances(USERS_OFF_GRID_FILE, await readFile(USERS_OFF_GRID, "utf8")),
    bundle.parts,
    bundle.trackCatalog,
  );
  const at = latticeFrame(xLdu, 0, 0);
  if (!at) throw new Error("the siding stands on the stud grid");
  return heldRuns(track, at, SIDING_ON_TABLE_PLATES, frameId);
}

it(
  "with Smart track on, a stroke pressed on or across a user's off-grid siding placed as a model lays a switch or crossing in that siding's own run frame, joined exactly to it",
  async () => {
    const text = await readFile(USERS_OFF_GRID, "utf8");
    const track = modelTrackEnds(
      link,
      await importedInstances(USERS_OFF_GRID_FILE, text),
      bundle.parts,
      bundle.trackCatalog,
    );
    const origin = latticeFrame(0, 0, 0);
    if (!origin) throw new Error("the origin is a lattice frame");
    const pieces = [...heldPieces(track, origin, 0), ...heldRuns(track, origin, 0, 1)];
    const frame = pieces[0]?.frame;
    if (!frame || frame.id === 0) throw new Error("the siding sits in its own run frame");
    expect(pieces.every((piece) => piece.frame.id === frame.id)).toBe(true);
    const observed = [];
    for (const [kind, points] of [
      [
        "pressed on",
        [
          [2, -0.8],
          [10, 16],
          [20, 36],
        ],
      ],
      [
        "across",
        [
          [40.5, 24.5],
          [41.1, -7.5],
          [40.5, -55.5],
        ],
      ],
    ] as const) {
      const layout = drawing(true);
      const carrier = carrierAtOrigin(pieces.length);
      layout.syncHeld(pieces, [
        { ...carrier, model: { ...carrier.model, placeable: { label: USERS_OFF_GRID_FILE } } },
      ]);
      const drawn = stroke(layout, polyline(points));
      const { graph, layout: combined } = layout.playTrack();
      const laidCount = layout.pieceCount;
      const endPose = (end: number) =>
        combined.connectorPose(graph.endPlacement[end] ?? 0, graph.endConnector[end] ?? 0);
      const firstModel = graph.endStart[laidCount] ?? 0;
      const modelEnds = Array.from(
        { length: (graph.endStart[graph.placementCount] ?? 0) - firstModel },
        (_v, k) => firstModel + k,
      );
      let joins = 0;
      for (let end = 0; end < firstModel; end++) {
        if (
          modelEnds.some(
            (model) =>
              graph.endFrame[model] === graph.endFrame[end] &&
              posesJoin16(endPose(end), endPose(model)),
          )
        ) {
          joins++;
        }
      }
      observed.push({
        kind,
        joinsModel: joins > 0,
        part: kind === "across" ? drawn.laid.some(isCrossing) : drawn.laid.some(isTurnout),
        inFrame: drawn.outcome.change.lay.every((at) => at.frame?.id === frame.id),
        lifted: drawn.outcome.change.lift.length,
        saved: layout.records().every((record) => record.runFrame !== undefined),
        restored: restoredIn(layout.records(), pieces, frame),
      });
    }
    expect(observed).toEqual(
      ["pressed on", "across"].map((kind) => ({
        kind,
        joinsModel: true,
        part: true,
        inFrame: true,
        lifted: 0,
        saved: true,
        restored: true,
      })),
    );
  },
  TIMEOUT_MS,
);

it(
  "track drawn across the second of two copies of a user's off-grid siding joins that copy again when the world is reopened",
  async () => {
    const runs = [await usersSidingRun(-6400, 1), await usersSidingRun(0, 2)];
    const carriers = runs.map((run) => carrierAtOrigin(run.length));
    const drawn = drawing(true);
    drawn.syncHeld(runs.flat(), carriers);
    const { outcome } = stroke(drawn, ACROSS_USERS_SIDING);
    const reopened = drawing(true);
    const restored = reopened.restore(drawn.records());
    reopened.syncHeld(runs.flat(), carriers);

    const onSecond = outcome.change.lay.map(() => 2);
    expect(onSecond.length).toBeGreaterThan(1);
    expect(restored.ok).toBe(true);
    expect(framesIn(drawn)).toEqual(onSecond);
    expect(framesIn(reopened)).toEqual(onSecond);
  },
  TIMEOUT_MS,
);

it(
  "track drawn across a user's off-grid siding stays with that siding when the world is reopened, though another siding's end touches it at a slant",
  async () => {
    const run = await usersSidingRun(0, 2);
    const drawn = drawing(true);
    drawn.syncHeld(run, [carrierAtOrigin(run.length)]);
    const { outcome } = stroke(drawn, ACROSS_USERS_SIDING);
    const [straight] = run;
    const [crossing] = outcome.change.lay;
    if (!straight || !crossing) throw new Error("a crossing is laid on the siding's straights");
    const { piece, pose, yPlates, rise } = crossing;
    const [straightEnd] = drawn.pieceEndsAt(straight.catalogIndex, POSE16_IDENTITY, 0, 0);
    const siding = run.flatMap((at) =>
      drawn.pieceEndsAt(at.catalogIndex, at.placement, at.yPlates, 0),
    );
    const farEnd = drawn
      .pieceEndsAt(piece, pose, yPlates, rise)
      .find((end) => !siding.some((met) => posesJoin16(met.pose, end.pose)));
    if (!straightEnd || !farEnd) throw new Error("the crossing has an end off the siding");
    const slanted = pose16(farEnd.pose.position, farEnd.pose.heading + ONE_HEADING_STEP);
    const touching = {
      ...straight,
      placement: attachPose16(straightEnd.pose, slanted),
      frame: { ...straight.frame, id: 1 },
    };
    const reopened = drawing(true);
    const restored = reopened.restore(drawn.records());
    reopened.syncHeld([touching, ...run], [carrierAtOrigin(1), carrierAtOrigin(run.length)]);

    expect(restored.ok).toBe(true);
    expect(framesIn(reopened)).toEqual(outcome.change.lay.map(() => 2));
  },
  TIMEOUT_MS,
);

it(
  "crosses a user's own track layout read from their .ldr and laid as track, and every piece it lays is joined exactly or open",
  async () => {
    const layout = drawing(true);
    const yard = await usersYardLaid(layout);
    const crossed = stroke(
      layout,
      polyline([
        [40, 24],
        [40.6, -8],
        [40, -56],
      ]),
    );

    expect(yard).toBe(20);
    expect(crossed.laid.filter(isCrossing)).toHaveLength(2);
    expect(crossed.outcome.change.lift).toHaveLength(2);
    expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "a stroke pressed on laid track lays the catalog switch whose branch leaves on the stroke's side in place of the straights it fits, and the run follows the stroke from its branch",
  () => {
    const sides = [40, -40].map((side) => {
      const layout = drawing(true);
      layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
      const left = stroke(
        layout,
        polyline([
          [40, 0.5],
          [70, side / 4],
          [110, side],
        ]),
      );
      const all = allPieces(layout);
      return {
        left,
        faults: endsJoinedOrOpen(layout, all),
        turnouts: laidTurnouts(layout),
        openEnds: layout.openEnds().length,
      };
    });

    for (const { left, faults, turnouts, openEnds } of sides) {
      expect(left.view).toMatchObject({ replaces: 2, noFit: null, blocked: null });
      expect(
        left.outcome.change.lift.map((at) => bundle.trackCatalog.pieces[at.piece]?.id),
      ).toEqual([STRAIGHT, STRAIGHT]);
      expect(turnouts).toHaveLength(1);
      expect(left.laid.length).toBeGreaterThan(2);
      expect(faults).toEqual([]);
      expect(openEnds).toBe(3);
    }
    expect(sides[0]?.turnouts[0]?.id).not.toBe(sides[1]?.turnouts[0]?.id);
  },
  TIMEOUT_MS,
);

interface SideCase {
  readonly layout: string;
  readonly lay: (layout: TrackDrawing) => Promise<unknown>;
  readonly lineZStuds: number;
  readonly toward: ReadonlyArray<StudPoint>;
  readonly hand: "left" | "right";
  readonly away: ReadonlyArray<StudPoint> | null;
}

function twoLines(metLine: string) {
  return (layout: TrackDrawing): Promise<unknown> => {
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS - 1, 0, metLine);
    layLine(layout, [16, SWITCH_BLOCKING_STUDS], 0, LINE_STRAIGHTS - 2);
    return Promise.resolve();
  };
}

const SIDE_CASES: ReadonlyArray<SideCase> = [
  {
    layout: "two 9V lines, drawn east",
    lay: twoLines(STRAIGHT),
    lineZStuds: 0,
    toward: [
      [10, 0.4],
      [50, SWITCH_BLOCKING_STUDS],
    ],
    hand: "right",
    away: [
      [10, -0.4],
      [50, -SWITCH_BLOCKING_STUDS],
    ],
  },
  {
    layout: "two 9V lines, drawn west",
    lay: twoLines(STRAIGHT),
    lineZStuds: 0,
    toward: [
      [90, 0.4],
      [50, SWITCH_BLOCKING_STUDS],
    ],
    hand: "left",
    away: [
      [90, -0.4],
      [50, -SWITCH_BLOCKING_STUDS],
    ],
  },
  {
    layout: "a 6 Studs Wide run beside a 9V line",
    lay: twoLines(SIX_WIDE_STRAIGHT),
    lineZStuds: 0,
    toward: [
      [10, 0.4],
      [50, SWITCH_BLOCKING_STUDS],
    ],
    hand: "right",
    away: null,
  },
  {
    layout: "a user's own yard with a third line laid beside it",
    lay: async (layout) => {
      await usersYardLaid(layout);
      layLine(layout, [8, SWITCH_BLOCKING_STUDS], 0, 6);
    },
    lineZStuds: 0,
    toward: [
      [80, 0.4],
      [40, SWITCH_BLOCKING_STUDS],
    ],
    hand: "left",
    away: [
      [20, -0.4],
      [60, -20],
    ],
  },
];

function laidViews(layout: TrackDrawing) {
  return allPieces(layout).map((p) => layout.laidPieceView(p));
}

function newlyLaid(
  before: ReturnType<typeof laidViews>,
  after: ReturnType<typeof laidViews>,
): ReturnType<typeof laidViews> {
  const key = (piece: (typeof before)[number]): string =>
    `${piece.piece}@${piece.xLdu},${piece.zLdu}`;
  const kept = new Map<string, number>();
  for (const piece of before) kept.set(key(piece), (kept.get(key(piece)) ?? 0) + 1);
  return after.filter((piece) => {
    const left = kept.get(key(piece)) ?? 0;
    kept.set(key(piece), left - 1);
    return left <= 0;
  });
}

it(
  "chooses a switch's hand only from the stroke's side: pressed on laid track toward a line that blocks the switch toward it, a stroke lays nothing and names that switch and what's in its way, and away from it lays the switch on its own side, on two 9V lines, a 6 Studs Wide run beside a 9V line and a user's own yard",
  async () => {
    const observed = [];
    for (const { layout: name, lay, lineZStuds, toward, away } of SIDE_CASES) {
      const blocked = drawing(true);
      await lay(blocked);
      const records = blocked.records();
      const refused = stroke(blocked, polyline(toward));
      let awaySide = null;
      if (away) {
        const free = drawing(true);
        await lay(free);
        const before = laidViews(free);
        const branched = stroke(free, polyline(away));
        const side = Math.sign((away[away.length - 1]?.[1] ?? 0) - lineZStuds);
        const sides = newlyLaid(before, laidViews(free)).map((piece) =>
          Math.sign(piece.zLdu / STUD_LDU - lineZStuds),
        );
        awaySide = {
          switches: branched.laid.filter(isTurnout).length,
          farSide: sides.filter((laidSide) => laidSide !== 0 && laidSide !== side).length,
          onSide: sides.filter((laidSide) => laidSide === side).length > 0,
        };
      }
      observed.push({
        layout: name,
        laid: refused.laid,
        lifted: refused.outcome.change.lift.length,
        unchanged: isDeepStrictEqual(blocked.records(), records),
        drawing: refused.view?.noFit,
        released: refused.outcome.noFit,
        away: awaySide,
      });
    }

    expect(observed).toEqual(
      SIDE_CASES.map(({ layout, hand, away }) => ({
        layout,
        laid: [],
        lifted: 0,
        unchanged: true,
        drawing: { hand, block: expect.objectContaining({ code: TRACK_REASON.crossesPiece }) },
        released: { hand, block: expect.objectContaining({ code: TRACK_REASON.crossesPiece }) },
        away: away && { switches: 1, farSide: 0, onSide: true },
      })),
    );
  },
  TIMEOUT_MS,
);

interface RecoveredBranch {
  readonly layout: string;
  readonly open?: () => Promise<TrackDrawing>;
  readonly lay: (layout: TrackDrawing) => Promise<unknown>;
  readonly stroke: ReadonlyArray<StudPoint>;
  readonly side: 1 | -1;
  readonly turnout: string | null;
}

const USERS_SHED_FILE = "my-goods-shed.ldr";
const USERS_SHED = new URL(`../../../import/test-data/${USERS_SHED_FILE}`, import.meta.url);
const SHED_AIM: StudPoint = [72, 10];
const HEADLESS_CANVAS = {
  clientWidth: 640,
  clientHeight: 480,
  dataset: {},
} as unknown as HTMLCanvasElement;

afterAll(() => {
  vi.unstubAllGlobals();
});

async function usersShedPlaced(): Promise<TrackDrawing> {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const parts = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(parts, servedConnectors(parts)));
  const editor = container.get(EDITOR);
  await editor.start(HEADLESS_CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  expect(
    await editor.importModelFile({ name: USERS_SHED_FILE, bytes: await readFile(USERS_SHED) }),
  ).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${USERS_SHED_FILE} didn't import`);
  await chosen(editor, item);
  backend.aim(SHED_AIM[0] * STUD_LDU, SHED_AIM[1] * STUD_LDU);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, trackToolId(STRAIGHT));
  await vi.waitFor(
    () => {
      const { detailedPartMeshes } = editor.snapshot().meshes;
      expect(detailedPartMeshes.loaded).toBe(detailedPartMeshes.wanted);
    },
    { timeout: 60_000 },
  );
  const world = container.get(TRACK_WORLD);
  world.ensureObstacles();
  const layout = world.drawing();
  if (!layout) throw new Error(`${USERS_SHED_FILE} left no track drawing`);
  layout.setSmart(true);
  return layout;
}

const RECOVERED_BRANCHES: ReadonlyArray<RecoveredBranch> = [
  {
    layout: "a line 16 studs away that starts past the pressed piece",
    lay: (layout) => {
      layLine(layout, [0, 0], 0, 9);
      layLine(layout, [48, SWITCH_BLOCKING_STUDS], 0, 6);
      return Promise.resolve();
    },
    stroke: [
      [36, 0.4],
      [80, SWITCH_BLOCKING_STUDS],
    ],
    side: 1,
    turnout: null,
  },
  {
    layout: "a stroke aimed at an open end it can't join exactly",
    lay: (layout) => {
      layLine(layout, [0, 0], 0, 9);
      layLine(layout, [100, 32], 0, 3);
      return Promise.resolve();
    },
    stroke: [
      [20, 0.4],
      [100, 32],
    ],
    side: 1,
    turnout: null,
  },
  {
    layout: "a crossing partway along the line",
    lay: (layout) => {
      layLine(layout, [0, 0], 0, 4);
      layLine(layout, [80, 0], 0, 7);
      layout.applyTrack(
        layout.arrangementChange(
          layout.arrangementOfPiece(pieceIndex(CROSSING_PART)),
          studPose(72, -8, 4),
          0,
        ),
      );
      layLine(layout, [0, SWITCH_BLOCKING_STUDS], 0, 4);
      return Promise.resolve();
    },
    stroke: [
      [20, 0.4],
      [100, SWITCH_BLOCKING_STUDS],
    ],
    side: 1,
    turnout: BRANCHING_RIGHT,
  },
  {
    layout: "a user's own long shed beside the line",
    open: usersShedPlaced,
    lay: (layout) => {
      layLine(layout, [0, 0], 0, 12);
      return Promise.resolve();
    },
    stroke: [
      [10, 0.4],
      [70, 10],
    ],
    side: 1,
    turnout: BRANCHING_RIGHT,
  },
  {
    layout: "a user's own yard with a third line laid partway beside it",
    lay: async (layout) => {
      await usersYardLaid(layout);
      layLine(layout, [0, -SWITCH_BLOCKING_STUDS], 0, 4, -1);
    },
    stroke: [
      [20, -0.4],
      [56, -SWITCH_BLOCKING_STUDS],
    ],
    side: -1,
    turnout: null,
  },
];

it(
  "lays an exact switch on the stroke's side when the switch nearest the press is blocked there, and nothing when the branch can't finish where it was aimed",
  async () => {
    const observed = [];
    for (const { layout: name, open, lay, stroke: points, side } of RECOVERED_BRANCHES) {
      const layout = open ? await open() : drawing(true);
      await lay(layout);
      const before = laidViews(layout);
      const drawn = stroke(layout, polyline(points));
      const fresh = newlyLaid(before, laidViews(layout));
      observed.push({
        layout: name,
        turnouts: drawn.laid.filter(isTurnout),
        laid: drawn.laid.length > 0,
        farSide: fresh.filter((piece) => Math.sign(piece.zLdu) === -side).length,
        faults: endsJoinedOrOpen(layout, allPieces(layout)),
      });
    }
    expect(observed).toEqual(
      RECOVERED_BRANCHES.map(({ layout, turnout }) => ({
        layout,
        turnouts: turnout === null ? [] : [turnout],
        laid: turnout !== null,
        farSide: 0,
        faults: [],
      })),
    );
  },
  TIMEOUT_MS,
);

it(
  "a stroke from open ground that ends on laid track merges into it through the catalog switch it fits, joining exactly",
  () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    const merged = stroke(
      layout,
      polyline([
        [10, -50],
        [50, -14],
        [80, 0.5],
      ]),
    );
    const all = allPieces(layout);

    expect(merged.view).toMatchObject({ closure: "exact", replaces: 2, noFit: null });
    expect(merged.outcome.goal).not.toBeNull();
    expect(laidTurnouts(layout)).toHaveLength(1);
    expect(endsJoinedOrOpen(layout, all)).toEqual([]);
    expect(layout.openEnds()).toHaveLength(3);
  },
  TIMEOUT_MS,
);

it(
  "a stroke from one line to a parallel line the crossover blueprint's spacing apart composes a crossover of two switches, and at any other spacing lays nothing, saying no part fits",
  () => {
    const spacing = crossoverSpacingStuds();
    const exact = lineToLine(spacing);
    const wider = lineToLine(spacing + 8);

    expect(exact.drawn.view).toMatchObject({ closure: "exact", replaces: 4, noFit: null });
    expect(laidTurnouts(exact.layout).map((turnout) => Math.sign(turnout.zStuds))).toEqual([0, 1]);
    expect(exact.layout.openEnds()).toHaveLength(4);
    expect(exact.faults).toEqual([]);
    expect(wider.drawn.view).toMatchObject({ closure: "blocked", noFit: "spacing", pieces: 0 });
    expect(wider.drawn.outcome).toMatchObject({ refusal: "blocked", noFit: "spacing" });
    expect(wider.drawn.outcome.change).toEqual({ lift: [], lay: [] });
    expect(wider.faults).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "a stroke from laid track to a line in a user's own model beside it lays nothing and says the lines aren't a crossover's spacing apart only when they share a frame and aren't",
  async () => {
    const spacing = crossoverSpacingStuds();
    const cases = [
      { offGridLdu: 0, apart: spacing + 8, noFit: "spacing" },
      { offGridLdu: 0, apart: spacing, noFit: "no-exact" },
      { offGridLdu: OFF_GRID_LDU, apart: spacing, noFit: "no-exact" },
    ];
    for (const { offGridLdu, apart, noFit } of cases) {
      const layout = drawing(true);
      await placedAsModel(layout, USERS_MAIN_FILE, usersMain(offGridLdu, -STUD_LDU * spacing));
      layLine(layout, [NEXT_STRAIGHT_STUDS / 2, spacing + apart], 0, LINE_STRAIGHTS);
      const { view, outcome } = stroke(
        layout,
        polyline([
          [20, spacing + apart - 0.4],
          [60, spacing + apart / 2],
          [100, spacing + 0.4],
        ]),
      );

      expect({ offGridLdu, apart, shown: view?.noFit, refused: outcome.noFit }).toEqual({
        offGridLdu,
        apart,
        shown: noFit,
        refused: noFit,
      });
      expect(outcome.change).toEqual({ lift: [], lay: [] });
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke that leaves one line of a user's own wide yard, crosses seven more and stops on the next lays nothing when no branch reaches it, and never a switch far from the press",
  async () => {
    const layout = drawing(true);
    await laidAsTrack(layout, USERS_WIDE_YARD_FILE, USERS_WIDE_YARD);
    const { view, lifted, laid } = stroke(
      layout,
      polyline([
        [-10, 0.4],
        [32, 10.2],
        [60, 40],
        [60, 288.4],
      ]),
    );

    expect({ closure: view?.closure, lifted, laid }).toEqual({
      closure: "blocked",
      lifted: [],
      laid: [],
    });
  },
  TIMEOUT_MS,
);

it(
  "a second crossover drawn across the first, the other half of a scissors, meets its curves, so it lays nothing, saying switches and crossings fit only on straight track",
  () => {
    const spacing = crossoverSpacingStuds();
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    layLine(layout, [0, spacing], 0, LINE_STRAIGHTS);
    stroke(
      layout,
      polyline([
        [20, 0.4],
        [60, spacing / 2],
        [100, spacing - 0.4],
      ]),
    );
    const second = stroke(
      layout,
      polyline([
        [100, 0.4],
        [60, spacing / 2],
        [20, spacing - 0.4],
      ]),
    );
    const all = allPieces(layout);

    expect(second.view).toMatchObject({ noFit: "curved", closure: "blocked", pieces: 0 });
    expect(second.outcome.change).toEqual({ lift: [], lay: [] });
    expect(second.laid.filter(isCrossing)).toEqual([]);
    expect(endsJoinedOrOpen(layout, all)).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "on a user's own track layout read from their .ldr and laid as track, a stroke branches off one line, and one from line to line composes a crossover",
  async () => {
    const leaving = drawing(true);
    await usersYardLaid(leaving);
    const left = stroke(
      leaving,
      polyline([
        [40, 0.4],
        [60, 14],
        [90, 40],
      ]),
    );
    const crossing = drawing(true);
    await usersYardLaid(crossing);
    const over = stroke(
      crossing,
      polyline([
        [4, -31.6],
        [30, -16],
        [60, -0.4],
      ]),
    );

    expect(left.view).toMatchObject({ replaces: 2, noFit: null });
    expect(laidTurnouts(leaving)).toHaveLength(1);
    expect(endsJoinedOrOpen(leaving, allPieces(leaving))).toEqual([]);
    expect(over.view).toMatchObject({ closure: "exact", replaces: 4, noFit: null });
    expect(laidTurnouts(crossing)).toHaveLength(2);
    expect(endsJoinedOrOpen(crossing, allPieces(crossing))).toEqual([]);
  },
  TIMEOUT_MS,
);

function kindsOf(counts: ReadonlyArray<PieceCount>): ReadonlyArray<string> {
  return counts.flatMap(({ kind, count }) => Array.from({ length: count }, () => kind)).toSorted();
}

function catalogKinds(pieces: ReadonlyArray<{ readonly piece: number }>): ReadonlyArray<string> {
  return pieces.map((at) => bundle.trackCatalog.pieces[at.piece]?.kind ?? "").toSorted();
}

function crossingIn(run: string, runRailsLdu: string, mixedSystems: boolean): RailMismatch {
  return {
    piece: "9V Crossing",
    part: "32087",
    run,
    pieceRailsLdu: "7",
    runRailsLdu,
    mixedSystems,
  };
}

function nineVoltLine(layout: TrackDrawing): Promise<unknown> {
  layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
  return Promise.resolve();
}

function sixWideLine(layout: TrackDrawing): Promise<unknown> {
  layLine(layout, [0, 0], 0, LINE_STRAIGHTS, 0, SIX_WIDE_STRAIGHT);
  return Promise.resolve();
}

it(
  "while a smart stroke is held its preview names the catalog crossing or switch it inserts, counts the rest of the run and the laid pieces it lifts as release lays and lifts them, names each inserted piece whose measured rail profile differs from the laid run it replaces with both head widths, and its ghost marks exactly the laid pieces release lifts, over a generated 9V line, a 6 Studs Wide run and a user's own track layout read from their .ldr",
  async () => {
    const across: ReadonlyArray<StudPoint> = [
      [64.4, -44],
      [65.1, 0],
      [63.6, 44],
    ];
    const branching: ReadonlyArray<StudPoint> = [
      [40, 0.5],
      [70, 10],
      [110, 40],
    ];
    const strokes = [
      { name: "9V crossing", lay: nineVoltLine, points: across },
      { name: "9V switch", lay: nineVoltLine, points: branching },
      { name: "6-wide crossing", lay: sixWideLine, points: across },
      { name: "6-wide switch", lay: sixWideLine, points: branching },
      {
        name: "yard crossings",
        lay: usersYardLaid,
        points: [
          [40, 24],
          [40.6, -8],
          [40, -56],
        ] satisfies ReadonlyArray<StudPoint>,
      },
      {
        name: "yard crossover",
        lay: usersYardLaid,
        points: [
          [4, -31.6],
          [30, -16],
          [60, -0.4],
        ] satisfies ReadonlyArray<StudPoint>,
      },
      {
        name: "open ground",
        lay: nineVoltLine,
        points: [
          [0, 40],
          [100, 40],
        ] satisfies ReadonlyArray<StudPoint>,
      },
    ];
    const observed = [];
    for (const { name, lay, points } of strokes) {
      const layout = drawing(true);
      await lay(layout);
      const { view, ghost, outcome, lifted } = stroke(layout, polyline(points));
      const smart = view?.smart ?? null;
      observed.push({
        name,
        inserted: smart?.inserted ?? null,
        mismatched: smart?.mismatched ?? null,
        laying: smart ? kindsOf([...smart.inserted, ...smart.leads]) : null,
        lays: catalogKinds(outcome.change.lay),
        lifting: smart ? kindsOf(smart.lifted) : [],
        lifts: catalogKinds(outcome.change.lift),
        marked: liftedMarks(ghost),
        lifted,
      });
    }

    expect(observed.map(({ name, inserted }) => ({ name, inserted }))).toEqual([
      { name: "9V crossing", inserted: [{ kind: "crossing", part: "32087", count: 1 }] },
      { name: "9V switch", inserted: [{ kind: "switch", part: "75541", count: 1 }] },
      { name: "6-wide crossing", inserted: [{ kind: "crossing", part: "32087", count: 1 }] },
      { name: "6-wide switch", inserted: [{ kind: "switch", part: "75541", count: 1 }] },
      { name: "yard crossings", inserted: [{ kind: "crossing", part: "32087", count: 2 }] },
      { name: "yard crossover", inserted: [{ kind: "switch", part: "75541", count: 2 }] },
      { name: "open ground", inserted: null },
    ]);
    expect(observed.map(({ name, mismatched }) => ({ name, mismatched }))).toEqual([
      { name: "9V crossing", mismatched: [crossingIn("9V", "6.25", false)] },
      { name: "9V switch", mismatched: [] },
      {
        name: "6-wide crossing",
        mismatched: [crossingIn("6 Studs Wide", "6.2", false)],
      },
      {
        name: "6-wide switch",
        mismatched: [
          {
            piece: "9V Switch Right",
            part: "75541",
            run: "6 Studs Wide",
            pieceRailsLdu: "6.25",
            runRailsLdu: "6.2",
            mixedSystems: false,
          },
        ],
      },
      { name: "yard crossings", mismatched: [crossingIn("9V", "6.25", false)] },
      { name: "yard crossover", mismatched: [] },
      { name: "open ground", mismatched: null },
    ]);
    expect(
      observed
        .filter(({ name }) => name.startsWith("yard"))
        .map(({ name, lifted }) => ({ name, lifts: lifted.length })),
    ).toEqual([
      { name: "yard crossings", lifts: 2 },
      { name: "yard crossover", lifts: 4 },
    ]);
    for (const { name, laying, lays, lifting, lifts, marked, lifted } of observed) {
      expect({ name, laying: laying ?? lays, lifting, marked }).toEqual({
        name,
        laying: lays,
        lifting: lifts,
        marked: lifted,
      });
    }
    expect(observed.find(({ name }) => name === "6-wide switch")?.lifted).toHaveLength(2);
    expect(observed.find(({ name }) => name === "open ground")?.marked).toEqual([]);
  },
  TIMEOUT_MS,
);

function derivedStraight(
  part: TrackPiece["id"],
  title: string,
  system: TrackPiece["system"],
  rails: readonly [string, string],
): TrackPiece {
  const straight = bundle.trackCatalog.pieces[pieceIndex(STRAIGHT)];
  if (!straight) throw new Error(`${STRAIGHT} is not in the track catalog`);
  return {
    ...straight,
    id: part,
    part,
    title,
    system,
    status: "unverified",
    connectors: straight.connectors.map((connector, end) => ({
      ...connector,
      railPart: rails[end],
    })),
  };
}

function usersStraight(title: string, westRail: string, eastRail: string): TrackPiece {
  return derivedStraight(
    `custom:0123456789ab/${title.toLowerCase().replaceAll(" ", "-")}.dat`,
    title,
    "custom:0123456789ab/my-end-shape.dat",
    [westRail, eastRail],
  );
}

function railsWhereHeld(
  derived: ReadonlyArray<TrackPiece>,
  laid: string,
  held: ReadonlyArray<{ readonly title: string; readonly xStuds: number }>,
): string | null {
  const layout = drawing(false);
  layLine(layout, [0, 0], 0, 1, 0, laid);
  layout.adoptPieces(derived);
  const carried = held.map(({ title, xStuds }, instance) => ({
    catalogIndex:
      bundle.trackCatalog.pieces.length + derived.findIndex((piece) => piece.title === title),
    placement: studPose(xStuds, 0, 0),
    yPlates: 0,
    instance,
  }));
  const met = layout.mixedRailsMeeting(layout.mixedRailsOf(carried), POSE16_IDENTITY, 0);
  return met === null ? null : mixedRailText(met);
}

it("names a user's own track by the title of the piece that joins, though another of their pieces with the same ends has an unlike title, and official track by its system, in the catalog or read from the file", () => {
  const long = "Printed long straight";
  const short = "Club short straight";
  const plain = "Train Track";
  const users = [long, short, plain].map((title) => usersStraight(title, STRAIGHT, STRAIGHT));
  const tapered = "Train Track 4.5V Tapered Straight (Complete)";
  const slotted = [SLOTTED_RAIL, SLOTTED_RAIL] as const;
  const official = [
    derivedStraight("ldraw:3228ac01", tapered, "ldraw:3228ac01", slotted),
    derivedStraight("ldraw:3231a", "Train Track 4.5V Crossing Tapered", "ldraw:3228ac01", slotted),
  ];

  expect([
    railsWhereHeld(users, SIX_WIDE_STRAIGHT, [{ title: long, xStuds: NEXT_STRAIGHT_STUDS }]),
    railsWhereHeld(users, TWELVE_VOLT_STRAIGHT, [{ title: short, xStuds: -NEXT_STRAIGHT_STUDS }]),
    railsWhereHeld(users, SIX_WIDE_STRAIGHT, [{ title: plain, xStuds: NEXT_STRAIGHT_STUDS }]),
    railsWhereHeld(official, STRAIGHT, [{ title: tapered, xStuds: NEXT_STRAIGHT_STUDS }]),
  ]).toEqual([
    "Printed long straight meets 6 Studs Wide (rails 6.25 vs 6.2 LDU wide)",
    "Mixed track systems: Club short straight meets 12V Slotted (rails 6.25 vs 4 LDU wide)",
    "Train Track meets 6 Studs Wide (rails 6.25 vs 6.2 LDU wide)",
    "Mixed track systems: 4.5V meets 9V (rails 4 vs 6.25 LDU wide)",
  ]);
});

it("gives the rail widths of the two ends that join when a user's own adapter carries other rails at each end, against laid track and against another adapter in the same model", () => {
  const title = "My adapter";
  const users = [usersStraight(title, STRAIGHT, SLOTTED_RAIL)];
  const west = { title, xStuds: -NEXT_STRAIGHT_STUDS };
  const east = { title, xStuds: NEXT_STRAIGHT_STUDS };

  expect([
    railsWhereHeld(users, STRAIGHT, [west]),
    railsWhereHeld(users, TWELVE_VOLT_STRAIGHT, [east]),
    railsWhereHeld(users, STRAIGHT, [east, { title, xStuds: 2 * NEXT_STRAIGHT_STUDS }]),
  ]).toEqual([
    "Mixed track systems: My adapter meets 9V (rails 4 vs 6.25 LDU wide)",
    "Mixed track systems: My adapter meets 12V Slotted (rails 6.25 vs 4 LDU wide)",
    "Mixed track systems: two kinds of My adapter track meet (rails 4 vs 6.25 LDU wide)",
  ]);
});

it(
  "keeps a crossing's replacement when a raised block past the crossing cuts a run ramped mid-drag: the change lays the crossing level, lifts exactly the straight it replaces, and one undo restores it, on a generated line and on a user's own layout",
  async () => {
    for (const lay of LINE_AND_USERS_YARD) {
      const layout = drawing(true);
      await lay(layout);
      layLine(layout, [72, 40], 12, 1);
      layout.setBands(raisedOnly([64, -20, 80, -14]));
      const before = layout.records();
      const crossed = pieceAt(layout, 72, 0);
      const points = polyline([
        [72, 24],
        [72.4, 0],
        [72, -24],
      ]);
      layout.beginDrag(72 * STUD_LDU, 24 * STUD_LDU, 72 * STUD_LDU, 24 * STUD_LDU);
      for (const [x, z] of points.slice(1)) layout.moveDrag(x * STUD_LDU, z * STUD_LDU);
      layout.setDrawingPlates(RAMPED_TO_PLATES);
      const outcome = layout.endDrag();
      layout.applyTrack(outcome.change);
      const laid = outcome.change.lay;
      const crossing = laid.find((at) =>
        isCrossing(bundle.trackCatalog.pieces[at.piece]?.id ?? ""),
      );
      const faults = endsJoinedOrOpen(layout, allPieces(layout));
      layout.applyTrack({ lift: outcome.change.lay, lay: outcome.change.lift });

      expect(outcome.blocked).toMatchObject({ code: TRACK_REASON.runsInto });
      expect(crossing).toMatchObject({ yPlates: 0, rise: 0 });
      expect(outcome.change.lift.map((at) => [at.index, at.piece])).toEqual([
        [crossed, pieceIndex(STRAIGHT)],
      ]);
      expect(faults).toEqual([]);
      expect(layout.records()).toEqual(before);
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke traced along laid track without leaving it lays and lifts nothing, while one that leaves the line for open ground still lays its switch, on a generated line and on a user's own layout",
  async () => {
    for (const lay of LINE_AND_USERS_YARD) {
      const traced = drawing(true);
      await lay(traced);
      const before = traced.records();
      const along = stroke(
        traced,
        polyline([
          [24, 0.3],
          [56, -0.4],
          [88, 0.3],
        ]),
      );
      const looped = drawing(true);
      await lay(looped);
      const loop = stroke(
        looped,
        polyline([
          [24, 0.3],
          [40, -12],
          [64, -20],
        ]),
      );

      expect(along.view).toMatchObject({ replaces: 0, noFit: "along", pieces: 0 });
      expect(along.outcome.change).toEqual({ lift: [], lay: [] });
      expect(traced.records()).toEqual(before);
      expect(laidTurnouts(looped)).toHaveLength(1);
      expect(loop.outcome.change.lift).toHaveLength(2);
      expect(endsJoinedOrOpen(looped, allPieces(looped))).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke beside laid track, too close for a second line and never across it, lays and lifts nothing and says it's too close, drawn slow or fast, while one clear of the track lays its own straights and one across it still lays its crossing, on a generated line, a 6 Studs Wide line and a user's own layout",
  async () => {
    const layouts: ReadonlyArray<(layout: TrackDrawing) => Promise<unknown>> = [
      (layout) => {
        layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
        return Promise.resolve();
      },
      (layout) => {
        layLine(layout, [0, 0], 0, LINE_STRAIGHTS, 0, SIX_WIDE_STRAIGHT);
        return Promise.resolve();
      },
      usersYardLaid,
    ];
    for (const lay of layouts) {
      const drawn = async (points: ReadonlyArray<StudPoint>) => {
        const layout = drawing(true);
        await lay(layout);
        const before = layout.records();
        const { view, outcome } = stroke(layout, points);
        return { layout, before, view, outcome };
      };
      for (const beside of TOO_CLOSE_BESIDE_STUDS) {
        const slow = linePoints([24, beside], [88, beside]);
        for (const points of [slow, slow.filter((_point, k) => k % FAST_EVERY_POINT === 0)]) {
          const { layout, before, view, outcome } = await drawn(points);

          expect(view, `${beside} studs beside`).toMatchObject({
            pieces: 0,
            replaces: 0,
            noFit: "too-close",
          });
          expect(outcome.change).toEqual({ lift: [], lay: [] });
          expect(layout.records()).toEqual(before);
        }
      }
      const clear = await drawn(linePoints([24, -CLEAR_BESIDE_STUDS], [88, -CLEAR_BESIDE_STUDS]));
      const across = await drawn(linePoints([56, -40], [56, 8]));

      expect(clear.view).toMatchObject({ straights: 4, curves: 0, replaces: 0, noFit: null });
      expect(across.view).toMatchObject({
        pieces: 3,
        curves: 0,
        noFit: null,
        smart: { inserted: [{ kind: "crossing" }] },
      });
      expect(endsJoinedOrOpen(across.layout, allPieces(across.layout))).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke drawn toward laid track at an angle and stopped short of it lays its run on the side it was drawn on, never past the crossing on the far side, from either side and either way along the track, on a generated line, a 6 Studs Wide line and a user's own layout",
  async () => {
    const lines: ReadonlyArray<{
      readonly lay: (layout: TrackDrawing) => Promise<unknown>;
      readonly x: number;
      readonly z: number;
      readonly sides: ReadonlyArray<number>;
    }> = [
      {
        lay: (layout) => {
          layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
          return Promise.resolve();
        },
        x: STOPPED_SHORT_OF_STUDS,
        z: 0,
        sides: [-1, 1],
      },
      {
        lay: (layout) => {
          layLine(layout, [0, 0], 0, LINE_STRAIGHTS, 0, SIX_WIDE_STRAIGHT);
          return Promise.resolve();
        },
        x: STOPPED_SHORT_OF_STUDS,
        z: 0,
        sides: [-1, 1],
      },
      { lay: usersYardLaid, x: MIDWAY_STUDS, z: USERS_YARD_OUTER_LINE, sides: [-1] },
    ];
    for (const { lay, x, z, sides } of lines) {
      for (const side of sides) {
        for (const way of [-1, 1]) {
          for (const [from, to] of STOPPED_SHORT_STROKES) {
            const layout = drawing(true);
            await lay(layout);
            const before = new Set(layout.openEnds().map((end) => `${end.xLdu},${end.zLdu}`));
            const { view } = stroke(
              layout,
              linePoints(
                [x - way * from[0], z + side * from[1]],
                [x - way * to[0], z + side * to[1]],
              ),
            );
            const past = layout
              .openEnds()
              .filter((end) => !before.has(`${end.xLdu},${end.zLdu}`))
              .filter((end) => side * (end.zLdu / STUD_LDU - z) < -CROSSED_STRAIGHT_STUDS / 2);

            expect(view?.pieces, `${to[1]} studs short`).toBeGreaterThan(0);
            expect(past, `from side ${side}, way ${way}, ${to[1]} studs short`).toEqual([]);
            expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
          }
        }
      }
    }
  },
  TIMEOUT_MS,
);

const IMPORTED_APPROACH_MODELS = [
  { name: "my-approach-yard.ldr", part: "74746", count: 8, turned: false },
  { name: "my-turned-approach-yard.ldr", part: "53401", count: 7, turned: true },
] as const;

async function importedApproachModel(model: (typeof IMPORTED_APPROACH_MODELS)[number], yLdu = 0) {
  const layout = drawing(true);
  const text = [
    "0 My approach yard",
    `0 Name: ${model.name}`,
    ...Array.from({ length: model.count }, (_v, i) => {
      const along = 320 * i - 160 * (model.count - 1);
      return model.turned
        ? `1 72 320 ${yLdu} ${along - 320} 0 0 -1 0 1 0 1 0 0 ${model.part}.dat`
        : `1 72 ${along} ${yLdu} 0 1 0 0 0 1 0 0 0 1 ${model.part}.dat`;
    }),
  ].join("\n");
  await placedAsModel(layout, model.name, text);
  const [a, b] = layout.openEnds();
  if (!a || !b) throw new Error("the imported model has two open ends");
  const ax = a.xLdu / STUD_LDU;
  const az = a.zLdu / STUD_LDU;
  const bx = b.xLdu / STUD_LDU;
  const bz = b.zLdu / STUD_LDU;
  const length = Math.hypot(bx - ax, bz - az);
  const ux = (bx - ax) / length;
  const uz = (bz - az) / length;
  const cx = (ax + bx) / 2;
  const cz = (az + bz) / 2;
  const at = ([x, z]: StudPoint): StudPoint => [cx + ux * x - uz * z, cz + uz * x + ux * z];
  const sideOf = (end: TrackEndView) =>
    -uz * (end.xLdu / STUD_LDU - cx) + ux * (end.zLdu / STUD_LDU - cz);
  const before = new Set(layout.openEnds().map((end) => `${end.xLdu},${end.zLdu}`));
  const draw = (from: StudPoint, to: StudPoint) => {
    const result = stroke(layout, linePoints(at(from), at(to)));
    const ends = layout
      .openEnds()
      .filter((end) => !before.has(`${end.xLdu},${end.zLdu}`))
      .map(sideOf);
    return { ...result, ends };
  };
  const alongOf = (end: TrackEndView) =>
    ux * (end.xLdu / STUD_LDU - cx) + uz * (end.zLdu / STUD_LDU - cz);
  return { layout, at, draw, alongOf };
}

it(
  "short diagonal strokes toward the middle of an imported custom model stay near the drawn stroke on either side",
  async () => {
    for (const model of IMPORTED_APPROACH_MODELS) {
      for (const side of [-1, 1]) {
        const { layout, draw, alongOf } = await importedApproachModel(model);
        const before = new Set(layout.openEnds().map((end) => `${end.xLdu},${end.zLdu}`));
        const result = draw([-8, side * 30], [10, side * 12]);
        const added = layout.openEnds().filter((end) => !before.has(`${end.xLdu},${end.zLdu}`));
        expect(result.laid.length).toBeGreaterThan(0);
        expect(result.laid.filter(isCrossing)).toEqual([]);
        expect(added.length).toBeGreaterThan(0);
        for (const end of added) {
          expect(alongOf(end)).toBeGreaterThanOrEqual(-8 - CROSSED_STRAIGHT_STUDS);
          expect(alongOf(end)).toBeLessThanOrEqual(10 + CROSSED_STRAIGHT_STUDS);
        }
      }
    }
  },
  TIMEOUT_MS,
);

it(
  "short diagonal strokes toward an imported custom model, straight or turned, lay their approach on the side they were drawn from, from either side and in either direction",
  async () => {
    for (const model of IMPORTED_APPROACH_MODELS) {
      let crossings = 0;
      for (const side of [-1, 1]) {
        for (const way of [-1, 1]) {
          for (const [x, far, near, run] of [
            [-28, 28, 10, 18],
            [-8, 30, 12, 18],
            [12, 28, 10, 18],
            [28, 32, 12, 20],
          ] as const) {
            const { layout, draw } = await importedApproachModel(model);
            const from: StudPoint = [x, side * far];
            const to: StudPoint = [x + way * run, side * near];
            const result = draw(from, to);
            const label = `${model.name}: ${from.join(",")} to ${to.join(",")}`;

            expect({
              label,
              laid: result.laid.length > 0,
              past: result.ends.filter((distance) => side * distance < -CROSSED_STRAIGHT_STUDS / 2),
              onDrawnSide: result.ends.some(
                (distance) => side * distance > CROSSED_STRAIGHT_STUDS / 2,
              ),
              lifted: result.lifted,
              faults: endsJoinedOrOpen(layout, allPieces(layout)),
            }).toEqual({
              label,
              laid: true,
              past: [],
              onDrawnSide: true,
              lifted: [],
              faults: [],
            });
            if (result.laid.some(isCrossing)) crossings++;
          }
        }
      }
      expect(crossings, `${model.name} crossings`).toBeGreaterThan(0);
    }
  },
  TIMEOUT_MS,
);

it(
  "straight strokes across an imported custom model, straight or turned, lay straight crossings to both sides, and strokes beside it lay no crossing",
  async () => {
    for (const model of IMPORTED_APPROACH_MODELS) {
      for (const side of [-1, 1]) {
        const across = await importedApproachModel(model);
        const crossed = across.draw([3, side * -48], [3, side * 48]);
        const label = `${model.name}, side ${side}`;

        expect({
          label,
          crossings: crossed.laid.filter(isCrossing).length,
          curves: crossed.view?.curves,
          noFit: crossed.view?.noFit,
          negative: crossed.ends.some((distance) => distance < -CROSSED_STRAIGHT_STUDS),
          positive: crossed.ends.some((distance) => distance > CROSSED_STRAIGHT_STUDS),
          lifted: crossed.lifted,
          faults: endsJoinedOrOpen(across.layout, allPieces(across.layout)),
        }).toEqual({
          label,
          crossings: 1,
          curves: 0,
          noFit: null,
          negative: true,
          positive: true,
          lifted: [],
          faults: [],
        });

        for (const distance of [6, 28]) {
          const beside = await importedApproachModel(model);
          const parallel = beside.draw([-40, side * distance], [24, side * distance]);

          expect({
            label,
            distance,
            crossings: parallel.laid.filter(isCrossing),
            lifted: parallel.lifted,
            past: parallel.ends.filter((end) => side * end < 0),
          }).toEqual({ label, distance, crossings: [], lifted: [], past: [] });
        }
      }
    }
  },
  TIMEOUT_MS,
);

function twinLines(straightId: string): (layout: TrackDrawing) => Promise<unknown> {
  return (layout) => {
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS, 0, straightId);
    layLine(layout, [0, -TWIN_LINE_GAP_STUDS], 0, LINE_STRAIGHTS, 0, straightId);
    return Promise.resolve();
  };
}

it(
  "a stroke that comes at laid track, turns away before it and runs on beside it puts no crossing into track it never crossed: short of the first line it lays on its own side and says it's too close, and between twin lines after crossing the first it lays and lifts nothing, on generated 9V and 6-wide lines and a user's own yard, while a turn that fits is laid and a stroke across both lines crosses both",
  async () => {
    for (const lay of [twinLines(STRAIGHT), twinLines(SIX_WIDE_STRAIGHT), usersYardLaid]) {
      const drawn = async (corners: ReadonlyArray<StudPoint>) => {
        const layout = drawing(true);
        await lay(layout);
        const before = layout.records();
        const { view, outcome } = stroke(layout, polyline(corners));
        return { layout, before, view, outcome };
      };
      for (const short of TURNS_SHORT_OF_THE_LINE_STUDS) {
        const { view, outcome } = await drawn([
          [40, 60],
          [40, short],
          [80, short],
        ]);

        expect(view, `turning ${short} studs short`).toMatchObject({
          replaces: 0,
          noFit: "too-close",
        });
        expect(outcome.change.lift).toEqual([]);
      }
      const between = await drawn([
        [40, 44],
        [40, -TWIN_LINE_GAP_STUDS / 2],
        [80, -TWIN_LINE_GAP_STUDS / 2],
      ]);
      const fits = await drawn([
        [40, 2 * TURN_THAT_FITS_STUDS],
        [40, TURN_THAT_FITS_STUDS],
        [80, TURN_THAT_FITS_STUDS],
      ]);
      const across = await drawn([
        [40, 44],
        [40, -TWIN_LINE_GAP_STUDS - 28],
      ]);

      expect(between.view).toMatchObject({ pieces: 0, replaces: 0, noFit: "too-close" });
      expect(between.outcome.change).toEqual({ lift: [], lay: [] });
      expect(between.layout.records()).toEqual(between.before);
      expect(fits.view).toMatchObject({ replaces: 0, noFit: null, blocked: null });
      expect(fits.view?.curves).toBeGreaterThan(0);
      expect(across.view).toMatchObject({
        curves: 0,
        noFit: null,
        smart: { inserted: [{ kind: "crossing", count: 2 }] },
      });
      expect(endsJoinedOrOpen(across.layout, allPieces(across.layout))).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

it("a stroke moved onto a crossing follows small pointer movements to its end, in the world and in a run frame", () => {
  const layout = drawing(true);
  layout.beginDrag(800, 800, 800, 800);
  const drag = layout["drag"];
  if (!drag) throw new Error("no drag");
  drag["framedMovedFrame"] = { id: 1, xLdu: 100, zLdu: 200 };
  const out = new Float64Array(2);
  const endOf = (path: StrokePath) => {
    path.pointAt(path.length, out);
    return [...out];
  };
  for (const z of [700, 696, 692, 600, 597, 594, 660]) {
    layout.moveDrag(800, z);
    expect(endOf(drag["strokeMovedBy"](40, 0))).toEqual([840, z]);
    expect(endOf(drag["framedStrokeMovedBy"](40, 0))).toEqual([740, z - 200]);
  }
  layout.endDrag();
});

it(
  "a stroke pressed on a line, near its open end or five pieces back, on its middle or off it, and drawn along it and on past that end extends the line from the end with straights and lifts nothing, while one that leaves through the line's side still branches off with a switch, on generated 9V and 6-wide lines and a user's own yard",
  async () => {
    for (const lay of [twinLines(STRAIGHT), twinLines(SIX_WIDE_STRAIGHT), usersYardLaid]) {
      const drawn = async (corners: ReadonlyArray<StudPoint>) => {
        const layout = drawing(true);
        await lay(layout);
        const openEnds = layout.endPoses().length;
        const { view, outcome } = stroke(layout, polyline(corners));
        return { layout, openEnds, view, outcome };
      };
      for (const along of PRESSED_ALONG_THE_LINE_STUDS) {
        for (const off of PRESSED_OFF_THE_MIDDLE_STUDS) {
          const { layout, openEnds, view, outcome } = await drawn([
            [along, off],
            [-60, off],
          ]);

          expect(view, `pressed at ${along}, ${off}`).toMatchObject({
            straights: 4,
            curves: 0,
            replaces: 0,
            noFit: null,
            blocked: null,
          });
          expect(outcome.change.lift).toEqual([]);
          expect(layout.endPoses()).toHaveLength(openEnds);
          expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
        }
      }
      const branch = await drawn([
        [24, 1],
        [54, 14],
        [80, 16],
      ]);

      expect(branch.view).toMatchObject({ smart: { inserted: [{ kind: "switch", count: 1 }] } });
      expect(branch.layout.endPoses()).toHaveLength(branch.openEnds + 1);
    }
  },
  TIMEOUT_MS,
);

const CAME_IN_PAST_THE_END_STUDS = [0, 6, 25] as const;

it(
  "a stroke from open ground that comes round to a line's open end, and stops on it or goes in through it and on along the line, lays a run that joins that end, leaves one new end where the stroke began and lifts nothing, with Smart track on or off, on generated 9V and 6-wide lines, a user's own yard laid piece by piece and an imported custom model",
  async () => {
    const lines = [twinLines(STRAIGHT), twinLines(SIX_WIDE_STRAIGHT), usersYardLaid].map(
      (lay) => async (smart: boolean) => {
        const layout = drawing(smart);
        await lay(layout);
        const [end] = layout
          .openEnds()
          .filter((open) => open.headingRadians === Math.PI)
          .toSorted((a, b) => b.zLdu - a.zLdu);
        if (!end) throw new Error("the line has an open end to its left");
        const [endX, endZ] = [end.xLdu / STUD_LDU, end.zLdu / STUD_LDU];
        return { layout, at: ([x, z]: StudPoint): StudPoint => [endX + x, endZ + z] };
      },
    );
    const models = IMPORTED_APPROACH_MODELS.map((model) => async (smart: boolean) => {
      const { layout, at } = await importedApproachModel(model, -PLATE_LDU);
      layout.setSmart(smart);
      return { layout, at: ([x, z]: StudPoint) => at([x - 8 * model.count, z]) };
    });
    for (const [i, line] of [...lines, ...models].entries()) {
      for (const smart of [true, false]) {
        for (const past of CAME_IN_PAST_THE_END_STUDS) {
          const { layout, at } = await line(smart);
          const open = layout.endPoses().length;
          const corners: StudPoint[] = [
            [-121, 30],
            [-72, 30],
            [-30, 0],
            [past, 0],
          ];
          const { view, outcome } = stroke(layout, polyline(corners.map(at)));
          const said = `line ${i}, smart ${smart}, ${past} studs past its end`;

          expect(view, `${said}`).toMatchObject({ closure: "exact", replaces: 0, blocked: null });
          expect(view?.smart?.inserted ?? [], `${said}`).toEqual([]);
          expect(outcome.change.lift, `${said}`).toEqual([]);
          expect(layout.endPoses(), `${said}`).toHaveLength(open);
          expect(endsJoinedOrOpen(layout, allPieces(layout)), `${said}`).toEqual([]);
        }
      }
    }
  },
  TIMEOUT_MS,
);

const ROUND_CORNER_STUDS = 42;

function standing(layout: TrackDrawing): ReadonlyArray<StudPoint> {
  return allPieces(layout).map((piece): StudPoint => {
    const { xLdu, zLdu } = layout.laidPieceView(piece);
    return [xLdu / STUD_LDU, zLdu / STUD_LDU];
  });
}

function roundedCorners(corners: ReadonlyArray<StudPoint>): StudPoint[] {
  const path: StudPoint[] = [];
  let from = corners[0];
  for (let i = 1; i < corners.length; i++) {
    const [before, corner, after] = [corners[i - 1], corners[i], corners[i + 1]];
    if (!from || !before || !corner) throw new Error("a path runs from corner to corner");
    if (!after) {
      path.push(...linePoints(from, corner));
      break;
    }
    const inX = Math.sign(corner[0] - before[0]);
    const inZ = Math.sign(corner[1] - before[1]);
    const outX = Math.sign(after[0] - corner[0]);
    const outZ = Math.sign(after[1] - corner[1]);
    const centreX = corner[0] + ROUND_CORNER_STUDS * (outX - inX);
    const centreZ = corner[1] + ROUND_CORNER_STUDS * (outZ - inZ);
    const bend = Array.from({ length: 16 }, (_v, k): StudPoint => {
      const turned = ((k + 1) * Math.PI) / 32;
      const [across, along] = [Math.cos(turned), Math.sin(turned)];
      return [
        centreX + ROUND_CORNER_STUDS * (inX * along - outX * across),
        centreZ + ROUND_CORNER_STUDS * (inZ * along - outZ * across),
      ];
    });
    path.push(
      ...linePoints(from, [
        corner[0] - inX * ROUND_CORNER_STUDS,
        corner[1] - inZ * ROUND_CORNER_STUDS,
      ]),
      ...bend,
    );
    from = bend.at(-1);
  }
  return path;
}

it(
  "a stroke drawn from a line's end round and back over that line, round and over another line, or round to just short of the line's other end keeps every piece within one straight of the drawing: it crosses where it was drawn across and lays no crossing where it wasn't, on generated 9V and 6-wide lines and a user's own long main",
  async () => {
    const lines = [
      (layout: TrackDrawing) => layLine(layout, [0, 0], 0, 5, 0, STRAIGHT),
      (layout: TrackDrawing) => layLine(layout, [0, 0], 0, 5, 0, SIX_WIDE_STRAIGHT),
      (layout: TrackDrawing) => laidAsTrack(layout, USERS_MAIN_FILE, USERS_MAIN),
    ];
    for (const [i, line] of lines.entries()) {
      for (const side of [-1, 1]) {
        for (const drawn of ["over its line", "over another line", "short of its other end"]) {
          const layout = drawing(true);
          await line(layout);
          const ends = layout.openEnds().map((end) => end.xLdu / STUD_LDU);
          const [west, east] = [Math.min(...ends), Math.max(...ends)];
          if (drawn === "over another line") layLine(layout, [east - 160, side * 160], 0, 12);
          const round: StudPoint[] = [
            [east, 0],
            [east + 80, 0],
            [east + 80, side * 104],
          ];
          const rest: Record<string, StudPoint[]> = {
            "over its line": [
              [east - 40, side * 104],
              [east - 40, side * -60],
            ],
            "over another line": [
              [east - 40, side * 104],
              [east - 40, side * 220],
            ],
            "short of its other end": [
              [west - 70, side * 104],
              [west - 70, 0],
              [west - 6, 0],
            ],
          };
          const lineAt = new Set(standing(layout).map(([x, z]) => `${x},${z}`));
          const points = roundedCorners([...round, ...(rest[drawn] ?? [])]);
          const { view, laid, lifted } = stroke(layout, points);
          const furthest = Math.max(
            ...standing(layout)
              .filter(([x, z]) => !lineAt.has(`${x},${z}`))
              .map(([x, z]) =>
                Math.min(...points.map((point) => planeHypot(point[0] - x, point[1] - z))),
              ),
          );
          const said = `line ${i}, side ${side}, ${drawn}`;
          const crossings = drawn === "short of its other end" ? 0 : 1;

          expect(view, `${said}`).toMatchObject({ noFit: null, fromOpenEnd: true });
          expect(laid.filter(isCrossing), `${said}`).toHaveLength(crossings);
          expect(lifted, `${said}`).toHaveLength(crossings);
          expect(furthest, `${said}`).toBeLessThanOrEqual(NEXT_STRAIGHT_STUDS);
          expect(endsJoinedOrOpen(layout, allPieces(layout)), `${said}`).toEqual([]);
        }
      }
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke that crosses or leaves a line and later turns back toward its end from far away still crosses or leaves that line",
  () => {
    for (const [from, straights, corners, kind] of [
      [
        0,
        5,
        [
          [72, -80],
          [72, 100],
          [300, 100],
          [300, 0],
          [200, 0],
        ],
        "crossing",
      ],
      [
        -160,
        11,
        [
          [8, 0.4],
          [8, 100],
          [240, 100],
          [240, 0],
          [120, 0],
        ],
        "switch",
      ],
    ] as const) {
      const layout = drawing(true);
      layLine(layout, [from, 0], 0, straights);
      const { view, laid } = stroke(layout, roundedCorners(corners));
      expect(view, `${kind}`).toMatchObject({
        noFit: null,
        smart: { inserted: [{ kind, count: 1 }] },
      });
      expect(laid.length, `${kind}`).toBeGreaterThan(30);
      expect(endsJoinedOrOpen(layout, allPieces(layout)), `${kind}`).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke between two long lines too far apart for a crossover lays nothing, however many switches along the line Smart track tries",
  () => {
    for (const corners of [
      [
        [25, 0.4],
        [83.5, 33.6],
        [220, 111.9],
        [248.8, 111.9],
      ],
      [
        [42, 0.4],
        [84, 33.6],
        [182, 110.2],
        [224.5, 110.2],
      ],
    ] as const) {
      const layout = drawing(true);
      layLine(layout, [-160, 0], 0, 30);
      layLine(layout, [-160, 112], 0, 30);
      const { laid, lifted, outcome } = stroke(layout, polyline(corners));
      expect({ laid, lifted, noFit: outcome.noFit }, `${corners[0].join()}`).toEqual({
        laid: [],
        lifted: [],
        noFit: "spacing",
      });
    }
  },
  TIMEOUT_MS,
);

it(
  "a Smart stroke pressed on a laid line and drawn to another line's open end still branches through a switch or lays nothing, and never lays a loose run beside the pressed line",
  () => {
    for (const [line, other, corners, branches] of [
      [
        12,
        [64, 16],
        [
          [24, 0.4],
          [64, 16],
        ],
        true,
      ],
      [
        12,
        [80, 16],
        [
          [40, 0.4],
          [80, 16],
        ],
        true,
      ],
      [
        12,
        [80, 32],
        [
          [32, 0.4],
          [48, 32],
          [80, 32],
        ],
        false,
      ],
      [
        6,
        [136, 8],
        [
          [88, 0.4],
          [96, 0],
          [116, 8],
          [136, 8],
        ],
        false,
      ],
    ] as const) {
      const layout = drawing(true);
      layLine(layout, [0, 0], 0, line);
      layLine(layout, other, 0, 3);
      const { view, outcome } = stroke(layout, polyline(corners));
      const said = `from ${corners[0].join()} to ${other.join()}`;
      const switches = (view?.smart?.inserted ?? []).filter((part) => part.kind === "switch");
      expect({ laid: outcome.change.lay.length > 0, switches: switches.length }, `${said}`).toEqual(
        { laid: branches, switches: branches ? 1 : 0 },
      );
      expect(endsJoinedOrOpen(layout, allPieces(layout)), `${said}`).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

async function oneBranchDrawn(
  lay: (layout: TrackDrawing) => unknown,
  corners: ReadonlyArray<StudPoint>,
  offTheLine: StudPoint,
  said: string,
) {
  const layout = drawing(true);
  await lay(layout);
  const before = new Set(layout.openEnds().map((end) => `${end.xLdu},${end.zLdu}`));
  const { view } = stroke(layout, polyline(corners));
  const added = layout.openEnds().filter((end) => !before.has(`${end.xLdu},${end.zLdu}`));

  expect(view, `${said}`).toMatchObject({
    smart: { inserted: [{ kind: "switch", count: 1 }] },
    noFit: null,
    blocked: null,
  });
  expect(added, `${said}`).toHaveLength(1);
  expect(
    added.map((end) =>
      planeHypot(end.xLdu / STUD_LDU - offTheLine[0], end.zLdu / STUD_LDU - offTheLine[1]),
    )[0],
    `${said}`,
  ).toBeLessThan(CROSSED_STRAIGHT_STUDS);
  expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
  return view;
}

function longLine(straightId: string) {
  return (layout: TrackDrawing) =>
    layLine(layout, [LONG_LINE_START_STUDS, 0], 0, LONG_LINE_STRAIGHTS, 0, straightId);
}

it(
  "a stroke that follows a line before it leaves, or runs on along a line after it joins, lays its switch where it leaves or joins and its run along the rest of the stroke, however far it followed the line, on generated 9V and 6-wide lines and a user's own yard, and so does one that runs straight on where a line of an oval or of that yard curves away",
  async () => {
    for (const { lay, lengths } of [
      { lay: longLine(STRAIGHT), lengths: FOLLOWED_LONG_LINE_STUDS },
      { lay: longLine(SIX_WIDE_STRAIGHT), lengths: FOLLOWED_LONG_LINE_STUDS },
      { lay: usersYardLaid, lengths: FOLLOWED_LINE_STUDS },
    ]) {
      for (const followed of lengths) {
        for (const off of OFF_THE_LINE_STROKES) {
          const at = FOLLOWED_LINE_FROM_STUDS - followed;
          const leaving: StudPoint[] = [
            [FOLLOWED_LINE_FROM_STUDS, 1],
            [at, 1],
            ...off.map(([x, z]): StudPoint => [at + x, z]),
          ];
          const far = leaving.at(-1) ?? [at, 1];
          await oneBranchDrawn(lay, leaving, far, `leaves after ${followed}, to ${far.join()}`);
          const joined = await oneBranchDrawn(
            lay,
            leaving.toReversed(),
            far,
            `runs on for ${followed}, from ${far.join()}`,
          );

          expect(joined?.closure).toBe("exact");
        }
      }
    }
    for (const lay of [
      (layout: TrackDrawing) => blueprintLaid(layout, "oval", OVAL_SIZE),
      usersYardLaid,
    ]) {
      const far = STRAIGHT_PAST_THE_CURVE.at(-1) ?? [0, 0];
      await oneBranchDrawn(lay, STRAIGHT_PAST_THE_CURVE, far, "straight on past the curve");
      const joined = await oneBranchDrawn(
        lay,
        STRAIGHT_PAST_THE_CURVE.toReversed(),
        far,
        "from ahead of the curve onto the line",
      );

      expect(joined?.closure).toBe("exact");
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke that leaves a main and comes back to it closes a passing loop with a switch at each end, every end joined exactly, on a generated double main and on a user's own main",
  async () => {
    const layouts: ReadonlyArray<
      readonly [(layout: TrackDrawing) => Promise<unknown>, ReadonlyArray<StudPoint>]
    > = [
      [
        (layout) => {
          layLine(layout, [0, 0], 0, 12);
          layLine(layout, [0, 32], 0, 12);
          return Promise.resolve();
        },
        [
          [24, 0.3],
          [40, -30],
          [120, -30],
          [160, 0.3],
        ],
      ],
      [
        (layout) => laidAsTrack(layout, USERS_MAIN_FILE, usersMain()),
        [
          [24, 0.3],
          [40, -30],
          [120, -30],
          [160, 0.3],
        ],
      ],
      [
        (layout) => laidAsTrack(layout, USERS_MAIN_FILE, usersMain()),
        [
          [20, -0.3],
          [44, 28],
          [110, 28],
          [150, -0.3],
        ],
      ],
    ];
    for (const [lay, points] of layouts) {
      const layout = drawing(true);
      await lay(layout);
      const loop = stroke(layout, polyline(points));

      expect(loop.view).toMatchObject({ closure: "exact", noFit: null });
      expect(laidTurnouts(layout).map((turnout) => turnout.zStuds)).toEqual([0, 0]);
      expect(loop.laid.filter(isTurnout)).toHaveLength(2);
      expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
      expect(layout.coincidentEndIssues()).toBe(0);
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke that branches off one line and ends on another it can't reach exactly lays nothing, lifts nothing and says no part fits, on generated lines and on a user's own layout",
  async () => {
    const layouts: ReadonlyArray<
      readonly [(layout: TrackDrawing) => Promise<unknown>, ReadonlyArray<StudPoint>, string | null]
    > = [
      [
        (layout) => {
          layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
          layLine(layout, [0, 40], 0, LINE_STRAIGHTS);
          return Promise.resolve();
        },
        [
          [20, 0.4],
          [60, 20],
          [100, 39.6],
        ],
        "spacing",
      ],
      [
        usersYardLaid,
        [
          [4, 0.4],
          [30, -16],
          [60, -31.6],
        ],
        "no-exact",
      ],
      [
        (layout) => {
          layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
          layLine(layout, [96, -48], 4, 6);
          return Promise.resolve();
        },
        [
          [20, 0.4],
          [96, 40],
        ],
        "no-exact",
      ],
      [
        usersYardLaid,
        [
          [40, 0.4],
          [70, 16],
          [40, 32],
          [10, 16],
          [40, 0.4],
        ],
        "no-exact",
      ],
      [
        (layout) => {
          layLine(layout, [0, 0], 0, 12);
          return Promise.resolve();
        },
        [
          [60, 0.4],
          [100, 20],
          [60, 40],
          [20, 20],
          [60, 0.4],
        ],
        "no-exact",
      ],
    ];
    for (const [lay, points, noFit] of layouts) {
      const layout = drawing(true);
      await lay(layout);
      const before = layout.records();
      const branched = stroke(layout, polyline(points));

      expect(branched.view).toMatchObject({ pieces: 0, closure: "blocked", noFit });
      expect(branched.outcome).toMatchObject({ refusal: "blocked", noFit });
      expect(branched.outcome.change).toEqual({ lift: [], lay: [] });
      expect(layout.records()).toEqual(before);
    }
  },
  TIMEOUT_MS,
);

it(
  "a smart release and its undo rewrite only the plan rows of the pieces they replace and lay, and leave every row as a full rebuild would, on a user's own layout",
  async () => {
    const layout = drawing(true);
    await usersYardLaid(layout);
    const rows = allTrackRows(layout);
    const crossed = stroke(
      layout,
      polyline([
        [40, 24],
        [40.6, -8],
        [40, -56],
      ]),
    );
    const { change } = crossed.outcome;
    const released = new PlanDelta();
    writeTrackChange(released, layout, change);
    const afterRelease = trackRows(released, new Map(rows));
    const rebuiltAfterRelease = allTrackRows(layout);
    const undo = { lift: change.lay, lay: change.lift };
    layout.applyTrack(undo);
    const undone = new PlanDelta();
    writeTrackChange(undone, layout, undo);
    const afterUndo = trackRows(undone, new Map(afterRelease));

    expect(change.lift).toHaveLength(2);
    expect(afterRelease).toEqual(rebuiltAfterRelease);
    expect(released.writeCount).toBe(change.lay.length);
    expect(afterUndo).toEqual(rows);
    expect(undone.writeCount).toBe(change.lift.length);
  },
  TIMEOUT_MS,
);

function tablesSplitAt(seamStuds: number): ReadonlyArray<PlanRegionContext> {
  const plans = clientContainer().get(PLAN_SERVICE);
  plans.drawTable(studRect(-200, -60, seamStuds, 60));
  plans.drawTable(studRect(seamStuds, -60, 300, 60));
  return plans.tableRegions();
}

const LINE_AND_USERS_YARD: ReadonlyArray<(layout: TrackDrawing) => Promise<unknown>> = [
  nineVoltLine,
  usersYardLaid,
];

async function crossingCentres(
  regions: ReadonlyArray<PlanRegionContext> | null,
  points: ReadonlyArray<StudPoint>,
): Promise<ReadonlyArray<number>> {
  const centres: number[] = [];
  for (const lay of LINE_AND_USERS_YARD) {
    const layout = drawing(true);
    await lay(layout);
    if (regions) layout.aimTables(regions);
    const crossed = stroke(layout, polyline(points));
    const crossing = crossed.outcome.change.lay.find((at) =>
      isCrossing(bundle.trackCatalog.pieces[at.piece]?.id ?? ""),
    );
    centres.push(crossing ? layout.laidPieceView(crossing.index).xLdu / STUD_LDU : Number.NaN);
  }
  return centres;
}

it(
  "never lays a crossing further from the stroke to keep it off a seam: a stroke drawn over the seam between a user's own tables crosses where it was drawn, across the seam, on a generated line and on a user's own layout",
  async () => {
    const overTheSeam: ReadonlyArray<StudPoint> = [
      [SEAM_STUDS, 40],
      [SEAM_STUDS + 0.3, 8],
      [SEAM_STUDS, -20],
    ];

    expect(await crossingCentres(null, overTheSeam)).toEqual([56, 56]);
    expect(await crossingCentres(tablesSplitAt(SEAM_STUDS), overTheSeam)).toEqual([56, 56]);
  },
  TIMEOUT_MS,
);

it(
  "ranks a fit wholly on one table first when it's as close to the stroke as the best fit straddling a seam, so a stroke midway between two crossing fits takes the one clear of the seam, whichever side the seam is on, on a generated line and on a user's own layout",
  async () => {
    const midway: ReadonlyArray<StudPoint> = [
      [MIDWAY_STUDS, 40],
      [MIDWAY_STUDS, -20],
    ];

    expect(await crossingCentres(tablesSplitAt(SEAM_STUDS), midway)).toEqual([40, 40]);
    expect(await crossingCentres(tablesSplitAt(SEAM_BEFORE_MIDWAY_STUDS), midway)).toEqual([
      56, 56,
    ]);
  },
  TIMEOUT_MS,
);

it(
  "a stroke pressed on ground track and drawn along a line raised 8 plates over it leaves the ground line, so it branches through a switch, on a generated line and on a user's own layout",
  async () => {
    for (const lay of LINE_AND_USERS_YARD) {
      const layout = drawing(true);
      await lay(layout);
      layLine(layout, [40, -8], 4, RAISED_STRAIGHTS, RAISED_PLATES);
      const branched = stroke(
        layout,
        polyline([
          [40, 0.4],
          [40.3, 30],
          [40, 60],
        ]),
      );

      expect(laidTurnouts(layout)).toHaveLength(1);
      expect(
        branched.outcome.change.lift.map((at) => bundle.trackCatalog.pieces[at.piece]?.id),
      ).toContain(STRAIGHT);
      expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

it(
  "a stroke traced along a user's own layout laid at the height its file gives, a plate below the drag, counts that track as laid and lays and lifts nothing",
  async () => {
    const layout = drawing(true);
    const heights = laidFrom(layout, await usersYardInstances());
    const before = layout.records();
    const along = stroke(
      layout,
      polyline([
        [24, 0.3],
        [56, -0.4],
        [88, 0.3],
      ]),
    );

    expect(new Set(heights)).toEqual(new Set([USERS_YARD_PLATES]));
    expect(along.outcome.change).toEqual({ lift: [], lay: [] });
    expect(layout.records()).toEqual(before);
  },
  TIMEOUT_MS,
);

function lineDrawnAt(
  straightId: string,
  linePlates: number,
  drawingPlates: number,
): (layout: TrackDrawing) => Promise<void> {
  return (layout) => {
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS, linePlates, straightId);
    layout.setDrawingPlates(drawingPlates);
    return Promise.resolve();
  };
}

function usersYardDrawnAt(
  raisedPlates: number,
  drawingPlates: number,
): (layout: TrackDrawing) => Promise<void> {
  return async (layout) => {
    laidFrom(layout, await usersYardInstances(), raisedPlates);
    layout.setDrawingPlates(drawingPlates);
  };
}

it(
  "a Smart stroke across, off or onto a line a plate or two above or below the drawing height lifts none of it and lays what the same stroke lays with Smart off, which then doesn't say Smart track would handle it, on generated 9V and 6-wide lines and a user's own yard at the height its file gives, while a line level with a raised drawing height is still crossed",
  async () => {
    const offLevel = PLATES_OFF_THE_DRAWING_HEIGHT.flatMap((plates) => [
      lineDrawnAt(STRAIGHT, 0, plates),
      lineDrawnAt(STRAIGHT, plates, 0),
      lineDrawnAt(SIX_WIDE_STRAIGHT, 0, plates),
      lineDrawnAt(SIX_WIDE_STRAIGHT, plates, 0),
    ]);
    for (const lay of [...offLevel, usersYardDrawnAt(0, 0), usersYardDrawnAt(0, 1)]) {
      for (const corners of STROKES_AT_A_LINE) {
        const drawn = async (smart: boolean) => {
          const layout = drawing(smart);
          await lay(layout);
          return stroke(layout, polyline(corners));
        };
        const smart = await drawn(true);
        const plain = await drawn(false);

        expect(smart.outcome.change.lift).toEqual([]);
        expect(smart.outcome.change).toEqual(plain.outcome.change);
        expect(smart.view?.smart ?? null).toBeNull();
        expect([plain.view?.smartSkip, plain.outcome.smartSkip]).toEqual([null, null]);
      }
    }
    for (const lay of [
      lineDrawnAt(STRAIGHT, RAISED_LEVEL_PLATES, RAISED_LEVEL_PLATES),
      usersYardDrawnAt(RAISED_LEVEL_PLATES - USERS_YARD_PLATES, RAISED_LEVEL_PLATES),
    ]) {
      const layout = drawing(true);
      await lay(layout);
      const [across] = STROKES_AT_A_LINE;
      if (!across) throw new Error("a stroke across the line is drawn first");
      const { view, outcome } = stroke(layout, polyline(across));

      expect(view?.smart?.inserted.map(({ kind }) => kind)).toContain("crossing");
      expect(outcome.change.lift.length).toBeGreaterThan(0);
      expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

it(
  "a Smart stroke across a ramp puts its crossing only into level track at the drawing height: across the ramp's top piece it goes into the level track beside it, and across that piece drawn at the height of its low end, with the level track two plates up, it lifts nothing and stops short",
  () => {
    const drawnAt = (plates: number) => {
      const layout = drawing(false);
      layLine(layout, [0, 0], 0, 2);
      layout.setRampPlates(RAMP_RISE_PLATES);
      layout.setDrawingPlates(RAMP_TOP_PLATES);
      stroke(
        layout,
        polyline([
          [32, 0],
          [180, 0],
        ]),
      );
      layout.setDrawingPlates(plates);
      layout.setSmart(true);
      const openEnds = layout.endPoses().length;
      const { view, outcome } = stroke(layout, polyline(ACROSS_THE_RAMPS_TOP_PIECE));
      return { layout, openEnds, view, outcome };
    };
    const top = drawnAt(RAMP_TOP_PLATES);
    const lowEnd = drawnAt(RAMP_TOP_PLATES - RAMP_RISE_PLATES);

    expect(top.view?.smart?.inserted.map(({ kind }) => kind)).toEqual(["crossing"]);
    expect(top.outcome.change.lift.map(({ yPlates }) => yPlates)).toEqual([RAMP_TOP_PLATES]);
    expect(top.layout.endPoses()).toHaveLength(top.openEnds + 2);
    expect(lowEnd.outcome.change.lift).toEqual([]);
    expect(lowEnd.view?.blocked).toMatchObject({ code: TRACK_REASON.crossesPiece });
    expect(lowEnd.layout.endPoses()).toHaveLength(lowEnd.openEnds + 2);
  },
  TIMEOUT_MS,
);

function offTheGround({ yPlates, rise }: { yPlates: number; rise?: number }): boolean {
  return yPlates !== 0 || (rise ?? 0) !== 0;
}

it(
  "a stroke that branches off a level line whose switch beside the press is blocked never takes a stretch of the same line past a ramp, at another height",
  () => {
    const layout = drawing(false);
    layLine(layout, [0, 0], 0, 4);
    layLine(layout, [0, SWITCH_BLOCKING_STUDS], 0, 4);
    layout.setRampPlates(RAMP_RISE_PLATES);
    layout.setDrawingPlates(RAMP_TOP_PLATES);
    stroke(
      layout,
      polyline([
        [64, 0],
        [240, 0],
      ]),
    );
    layout.setDrawingPlates(0);
    layout.setSmart(true);
    const raised = layout.records().filter(offTheGround);
    const { outcome } = stroke(layout, polyline(BRANCH_PAST_A_RAMP));

    expect(raised.map(({ rise }) => rise ?? 0)).toContain(RAMP_RISE_PLATES);
    expect(outcome.change.lift.filter(offTheGround)).toEqual([]);
    expect(layout.records().filter(offTheGround)).toEqual(raised);
    expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "a branch held where a model's outline covers its switch lays, once the model's solids arrive and clear it, what the same stroke drawn afresh lays, on a generated line and on a user's own yard",
  async () => {
    for (const lay of LINE_AND_USERS_YARD) {
      const layout = drawing(true);
      await lay(layout);
      let solidsWaiting = true;
      const obstacles = modelOver(BESIDE_THE_LINE);
      layout.setBands(() => ({ obstacles, pending: false }));
      layout.setModelMeets(() => solidsWaiting);
      const shown = () => {
        const view = layout.dragView();
        return { pieces: view?.pieces, closure: view?.closure, noFit: view?.noFit };
      };
      const press = () => {
        const [first, ...rest] = polyline(BRANCH_BESIDE_A_MODEL);
        const [x, z] = first ?? [0, 0];
        layout.beginDrag(x * STUD_LDU, z * STUD_LDU, x * STUD_LDU, Math.round(z) * STUD_LDU);
        for (const [toX, toZ] of rest) layout.moveDrag(toX * STUD_LDU, toZ * STUD_LDU);
      };
      press();
      const waiting = shown();
      solidsWaiting = false;
      layout.modelSolidsChanged();
      const arrived = shown();
      layout.cancelDrag();
      press();

      expect(waiting).toMatchObject({
        pieces: 0,
        noFit: { block: { code: TRACK_REASON.runsInto } },
      });
      expect(arrived.pieces).toBeGreaterThan(0);
      expect(arrived).toEqual(shown());
    }
  },
  TIMEOUT_MS,
);

it(
  "says switches and crossings fit only on straight track when the laid track a stroke crosses or leaves is curved all around, on a generated oval and on a user's own MILS corner module",
  async () => {
    const oval = drawing(true);
    blueprintLaid(oval, "oval", OVAL_SIZE);
    const curves = allPieces(oval).map((placement) => oval.laidPieceView(placement));
    const farthest = Math.max(...curves.map((view) => view.xLdu));
    const end = curves.find((view) => view.xLdu === farthest);
    if (!end) throw new Error("the oval has no far end");
    const [endX, endZ] = [end.xLdu / STUD_LDU, end.zLdu / STUD_LDU];
    const acrossOval = stroke(
      oval,
      polyline([
        [endX - 30, endZ],
        [endX, endZ + 0.3],
        [endX + 30, endZ],
      ]),
    );
    const corner = drawing(true);
    corner.setDrawingPlates(await usersMilsCornerLaid(corner));
    const before = corner.records();
    const offCorner = stroke(
      corner,
      polyline([
        [-10, -0.6],
        [-20, -30],
        [-30, -60],
      ]),
    );

    expect(acrossOval.view).toMatchObject({ noFit: "curved", replaces: 0 });
    expect(acrossOval.outcome.change.lift).toEqual([]);
    expect(offCorner.view).toMatchObject({ noFit: "curved", replaces: 0, pieces: 0 });
    expect(corner.records()).toEqual(before);
  },
  TIMEOUT_MS,
);

it(
  "a stroke across track where it curves lays the run up to the curve and stops short there, saying switches and crossings fit only on straight track, rather than a crossing in a straight near the curve, on a generated oval and on a user's own MILS corner module",
  async () => {
    for (const kind of ["oval", "corner"] as const) {
      const layout = await layoutOf(true, kind);
      const plain = await layoutOf(false, kind);
      const views = allPieces(layout).map((placement) => layout.laidPieceView(placement));
      const landmarks = [...views.filter((other) => other.piece !== CURVE), ...layout.openEnds()];
      const awayFromLandmarks = (view: (typeof views)[number]): number =>
        Math.min(
          ...landmarks.map((other) => planeHypot(other.xLdu - view.xLdu, other.zLdu - view.zLdu)),
        );
      const curve = views
        .filter((view) => view.piece === CURVE)
        .toSorted((a, b) => awayFromLandmarks(b) - awayFromLandmarks(a))[0];
      if (!curve) throw new Error("the layout has no curve");
      const along = zeta16Direction(curve.heading);
      const [x, z] = [curve.xLdu / STUD_LDU, curve.zLdu / STUD_LDU];
      const drawn = polyline([
        [x + along.z * CURVE_APPROACH_STUDS, z - along.x * CURVE_APPROACH_STUDS],
        [x + 0.3, z],
        [x - along.z * CURVE_STROKE_STUDS, z + along.x * CURVE_STROKE_STUDS],
      ]);
      const before = layout.records();
      const short = stroke(
        layout,
        polyline([
          [x + along.z * CURVE_STROKE_STUDS, z - along.x * CURVE_STROKE_STUDS],
          [x + 0.3, z],
          [x - along.z * CURVE_STROKE_STUDS, z + along.x * CURVE_STROKE_STUDS],
        ]),
      );
      expect(short.view).toMatchObject({ noFit: "curved", replaces: 0, pieces: 0 });
      expect(layout.records()).toEqual(before);

      const across = stroke(layout, drawn);
      stroke(plain, drawn);

      expect(across.view).toMatchObject({ noFit: "curved", closure: null, replaces: 0 });
      expect(across.view?.blocked).toBeTruthy();
      expect(across.outcome.change.lift).toEqual([]);
      expect(across.laid.filter((id) => isCrossing(id) || isTurnout(id))).toEqual([]);
      expect(across.laid.length).toBeGreaterThan(0);
      expect(layout.records()).toEqual(plain.records());
      expect(endsJoinedOrOpen(layout, allPieces(layout))).toEqual([]);
    }
  },
  TIMEOUT_MS,
);

const PROPERTY_LAYOUTS: ReadonlyArray<(layout: TrackDrawing) => Promise<unknown>> = [
  ...CORPUS_LAYOUTS.map((corpus) => (layout: TrackDrawing) => {
    corpus.lay(layout, bundle);
    return Promise.resolve();
  }),
  usersYardLaid,
];

function strokeOnOrOffTrack(random: () => number, layout: TrackDrawing, i: number): StudPoint[] {
  const coordinate = (): number => Math.round((random() * 2 - 0.5) * FIELD_STUDS) / 2;
  const corners = Array.from({ length: 2 + Math.floor(random() * 3) }, (): StudPoint => [
    coordinate(),
    coordinate(),
  ]);
  const onTrack = onLaidPiece(layout, random());
  if (i % 3 === 1) corners[0] = onTrack;
  if (i % 3 === 2) corners[corners.length - 1] = onTrack;
  return polyline(corners);
}

it(
  "every piece a smart stroke lays, over generated lines, an oval and a user's own layout, starting, crossing or ending on laid track, has each end joined exactly or reported open",
  async () => {
    const random = seeded(PROPERTY_SEED);
    let crossings = 0;
    let switches = 0;
    let strokes = 0;
    const faults: string[] = [];
    for (let i = 0; i < PROPERTY_STROKES; i++) {
      const layout = drawing(true);
      await PROPERTY_LAYOUTS[i % PROPERTY_LAYOUTS.length]?.(layout);
      const points = strokeOnOrOffTrack(random, layout, i);
      const { outcome, laid, before } = stroke(layout, points);
      strokes++;
      crossings += laid.filter(isCrossing).length;
      switches += laid.filter(isTurnout).length;
      const first = before - outcome.change.lift.length;
      const touched = allPieces(layout).filter((p) => p >= first);
      for (const fault of endsJoinedOrOpen(layout, touched)) faults.push(`stroke ${i}: ${fault}`);
    }

    expect(strokes).toBe(PROPERTY_STROKES);
    expect(crossings).toBeGreaterThan(0);
    expect(switches).toBeGreaterThan(0);
    expect(faults).toEqual([]);
  },
  TIMEOUT_MS,
);

function shownDrag(layout: TrackDrawing) {
  const view = layout.dragView();
  return {
    view: view ? { ...view, solveMs: 0 } : null,
    target: layout.dragTarget(),
    ghost: layout.ghost(),
  };
}

interface PendingTally {
  readonly differences: string[];
  composedMoves: number;
  searchedMoves: number;
}

function compareSliced(
  label: string,
  oracle: TrackDrawing,
  sliced: TrackDrawing,
  points: ReadonlyArray<StudPoint>,
  tally: PendingTally,
): void {
  const { differences } = tally;
  const [first, ...rest] = points;
  if (!first) throw new Error("a stroke has at least one point");
  for (const layout of [oracle, sliced]) {
    layout.beginDrag(
      first[0] * STUD_LDU,
      first[1] * STUD_LDU,
      Math.round(first[0]) * STUD_LDU,
      Math.round(first[1]) * STUD_LDU,
    );
  }
  for (const [move, [x, z]] of rest.entries()) {
    oracle.moveDrag(x * STUD_LDU, z * STUD_LDU);
    sliced.moveDrag(x * STUD_LDU, z * STUD_LDU);
    const expected = shownDrag(oracle);
    const at = `${label}, move ${move}`;
    if ((expected.view?.replaces ?? 0) > 0) {
      tally.composedMoves++;
      if (sliced.dragSearching()) differences.push(`${at}: waited on a composed route`);
      else if (!isDeepStrictEqual(shownDrag(sliced), expected)) {
        differences.push(`${at}: showed another composed route`);
      }
    }
    if (sliced.dragSearching()) {
      tally.searchedMoves++;
      const view = sliced.dragView();
      if (view?.closure !== null || view.replaces !== 0 || sliced.dragTarget()?.joins) {
        differences.push(`${at}: showed ${JSON.stringify(view)} while searching`);
      }
      for (let frame = 0; sliced.dragSearching() && frame < SETTLING_FRAMES; frame++) {
        sliced.continueDragClosure(Number.POSITIVE_INFINITY);
      }
      if (sliced.dragSearching()) differences.push(`${at}: never settled`);
    }
    if (!isDeepStrictEqual(shownDrag(sliced), expected)) differences.push(`${at}: settled apart`);
  }
  const outcome = oracle.endDrag();
  if (!isDeepStrictEqual(sliced.endDrag(), outcome)) differences.push(`${label}: laid apart`);
}

it(
  "while the layout module searches closures frame by frame, a route smart track composes across laid track shows on the move what a search run to the end shows, a stroke it leaves to the plain join shows its run unjoined until the search settles, and every stroke lays what that search lays",
  async () => {
    const searching = await searchingClosures(workerClosures);
    const settled = settledClosures(workerClosures);
    const random = seeded(PENDING_SEED);
    const tally: PendingTally = { differences: [], composedMoves: 0, searchedMoves: 0 };
    for (let i = 0; i < PENDING_STROKES; i++) {
      const oracle = drawing(true, () => settled);
      const sliced = drawing(true, () => searching);
      await PROPERTY_LAYOUTS[i % PROPERTY_LAYOUTS.length]?.(oracle);
      await PROPERTY_LAYOUTS[i % PROPERTY_LAYOUTS.length]?.(sliced);
      const points = strokeOnOrOffTrack(random, oracle, i);
      compareSliced(`stroke ${i}`, oracle, sliced, points, tally);
    }
    const [oracle, sliced] = [drawing(true, () => settled), drawing(true, () => searching)];
    for (const layout of [oracle, sliced]) {
      layLine(layout, [-48, 0], 0, OPEN_GROUND_LINE);
      layLine(layout, OPEN_GROUND_GOAL, 0, OPEN_GROUND_LINE);
    }
    const toGoal = polyline([[0, 0], [OPEN_GROUND_TURN, 0], OPEN_GROUND_GOAL]);
    compareSliced("open ground", oracle, sliced, toGoal, tally);

    expect(tally.differences.slice(0, DIFFERENCES_SHOWN)).toEqual([]);
    expect(tally.composedMoves).toBeGreaterThan(0);
    expect(tally.searchedMoves).toBeGreaterThan(0);
  },
  TIMEOUT_MS,
);

it(
  "draws every corpus stroke exactly as recorded while smart track is off, after it was on",
  async () => {
    const golden: unknown = JSON.parse(await readFile(SMART_OFF_GOLDEN, "utf8"));
    const observed = CORPUS_STROKES.map((corpus) => {
      const colors = new ColorTable(bundle);
      const layout = drawingWith(colors, true);
      const lay = CORPUS_LAYOUTS.find((candidate) => candidate.name === corpus.layout);
      if (!lay) throw new Error(`no corpus layout ${corpus.layout}`);
      lay.lay(layout, bundle);
      layout.setSmart(false);
      return drawCorpusStroke(layout, corpus.points, colors);
    });

    expect(JSON.parse(JSON.stringify(observed))).toEqual(golden);
  },
  TIMEOUT_MS,
);

it(
  "leaves the user's yard through the same switch after a slow spiral as after the same spiral drawn at normal speed",
  async () => {
    const points = slowSpiral();
    const quickPoints = atNormalSpeed(points);
    const slow = drawing(true);
    const quick = drawing(true);
    await usersYardLaid(slow);
    await usersYardLaid(quick);

    const drawnSlowly = stroke(slow, points);
    const drawnQuickly = stroke(quick, quickPoints);

    expect(Math.max(...stepsOf(points))).toBeLessThan(SLOW_STEP_STUDS);
    expect(Math.min(...stepsOf(quickPoints))).toBeGreaterThanOrEqual(SLOW_STEP_STUDS);
    expect(drawnSlowly.laid.filter(isTurnout)).toHaveLength(1);
    expect(drawnSlowly.outcome.change.lift).toEqual(drawnQuickly.outcome.change.lift);
    expect(drawnSlowly.laid).toEqual(drawnQuickly.laid);
  },
  TIMEOUT_MS,
);

it(
  "follows a slow semicircle drawn from the user's yard's open end, with Smart track on or off, laying what the same curve drawn at normal speed lays",
  async () => {
    const drawn = [];
    for (const smart of [false, true]) {
      const slow = drawing(smart);
      const quick = drawing(smart);
      await usersYardLaid(slow);
      await usersYardLaid(quick);
      const end = slow.openEnds()[0];
      if (!end) throw new Error("the user's yard has an open end");
      const points = slowSemicircle(end);
      drawn.push({
        steps: stepsOf(points),
        slowly: stroke(slow, points).laid,
        quickly: stroke(quick, atNormalSpeed(points)).laid,
      });
    }

    for (const { steps, slowly, quickly } of drawn) {
      expect(Math.max(...steps)).toBeLessThan(SLOW_STEP_STUDS);
      expect(slowly).toEqual(quickly);
    }
  },
  TIMEOUT_MS,
);

const CLOSURE_ANSWERS = new URL(
  "../../../test-fixtures/track-drawing/typescript-closure-answers.json.gz",
  import.meta.url,
);
const CLOSURE_SEED = 0xc105_0e5d;
const CLOSURE_RANDOM_STROKES = 20;
const CLOSURE_WINDOW_STUDS = 96;
const CLOSURE_CORNERS = 3;
const FAR_STUDS = 107_000_000;
const PELL_RUN_STRAIGHTS = 3;
const PELL_RUNS = [
  { numerator: 4_478_554_083n, denominator: 3_166_815_962n, zStuds: 100n },
  { numerator: 14_398_739_476_117_879n, denominator: 10_181_446_324_101_389n, zStuds: 200n },
  { numerator: 0n, denominator: 0n, zStuds: 50n },
  { numerator: 0n, denominator: 0n, zStuds: 150n },
] as const;
const STRAIGHT_STUDS = 16n;
const COMB_STRAIGHTS = 4;
const DETOUR_STUDS = 40;

interface ClosureLayout {
  readonly name: string;
  readonly center: StudPoint;
  lay(layout: TrackDrawing): Promise<void> | void;
  readonly aimed: ReadonlyArray<ReadonlyArray<StudPoint>>;
}

function shifted(corners: ReadonlyArray<StudPoint>, dx: number, dz: number): StudPoint[] {
  return corners.map(([x, z]): StudPoint => [x + dx, z + dz]);
}

function blueprintLaid(layout: TrackDrawing, kind: TrackBlueprint, size: number): void {
  const arrangement = layout.blueprint(kind, size, 0);
  if (!arrangement) throw new Error(`the 9V ${kind} blueprint is not offered`);
  layout.applyTrack(layout.arrangementChange(arrangement, studPose(0, 0, 0), 0));
}

function pellRunsLaid(layout: TrackDrawing): void {
  const straight = pieceIndex(STRAIGHT);
  for (const { numerator, denominator, zStuds } of PELL_RUNS) {
    for (let k = 0n; k < BigInt(PELL_RUN_STRAIGHTS); k++) {
      const pose = pose16(
        zeta16([numerator + k * STRAIGHT_STUDS, 0n, -denominator, 0n, zStuds, 0n, denominator, 0n]),
        0,
      );
      layout.applyTrack(layout.arrangementChange(layout.arrangementOfPiece(straight), pose, 0));
    }
  }
}

const CLOSURE_LAYOUTS: ReadonlyArray<ClosureLayout> = [
  {
    name: "far-line",
    center: [FAR_STUDS + 64, 0],
    lay: (layout) => layLine(layout, [FAR_STUDS, 0], 0, LINE_STRAIGHTS),
    aimed: [
      shifted(
        [
          [64, -48],
          [64, 48],
        ],
        FAR_STUDS,
        0,
      ),
      shifted(
        [
          [128, 0],
          [176, 0],
          [176, -40],
        ],
        FAR_STUDS,
        0,
      ),
      shifted(
        [
          [128, 0],
          [160, 0],
          [160, -48],
          [72, -48],
          [72, 40],
        ],
        FAR_STUDS,
        0,
      ),
      shifted(
        [
          [-40, 8],
          [40, 8],
        ],
        FAR_STUDS,
        0,
      ),
    ],
  },
  {
    name: "pell-runs",
    center: [24, 125],
    lay: pellRunsLaid,
    aimed: [
      [
        [48, 100],
        [72, 125],
        [48, 150],
      ],
      [
        [48, 150],
        [72, 175],
        [48, 200],
      ],
      [
        [24, 30],
        [24, 220],
      ],
      [
        [-24, 50],
        [-48, 75],
        [-24, 100],
      ],
      [
        [48, 50],
        [96, 125],
        [48, 200],
      ],
    ],
  },
  {
    name: "users-yard",
    center: [0, 0],
    lay: async (layout) => {
      await usersYardLaid(layout);
    },
    aimed: [],
  },
  {
    name: "reversing-loop",
    center: [0, 0],
    lay: (layout) => blueprintLaid(layout, "reversing-loop", 0),
    aimed: [],
  },
  {
    name: "passing-siding",
    center: [0, 0],
    lay: (layout) => blueprintLaid(layout, "passing-siding", 1),
    aimed: [],
  },
  {
    name: "double-oval",
    center: [0, 0],
    lay: (layout) => blueprintLaid(layout, "double-oval", 0),
    aimed: [],
  },
  {
    name: "comb",
    center: [32, 48],
    lay: (layout) => {
      for (const z of [0, 32, 64, 96]) layLine(layout, [z % 64, z], 0, COMB_STRAIGHTS);
    },
    aimed: [],
  },
];

function laidCenter(layout: TrackDrawing, fallback: StudPoint): StudPoint {
  if (layout.pieceCount === 0) return fallback;
  let x = 0;
  let z = 0;
  for (let p = 0; p < layout.pieceCount; p++) {
    const piece = layout.laidPieceView(p);
    x += piece.xLdu / STUD_LDU;
    z += piece.zLdu / STUD_LDU;
  }
  return [Math.round(x / layout.pieceCount), Math.round(z / layout.pieceCount)];
}

function endAimed(layout: TrackDrawing, center: StudPoint): StudPoint[][] {
  return layout.openEnds().flatMap((end) => {
    const at: StudPoint = [end.xLdu / STUD_LDU, end.zLdu / STUD_LDU];
    return [
      polyline([center, at]),
      polyline([[at[0] + 24, at[1] - 24], center, [at[0] - 24, at[1] + 24]]),
      polyline([center, [at[0] + DETOUR_STUDS, at[1] + DETOUR_STUDS], at]),
      polyline([center, [at[0] - DETOUR_STUDS, at[1] - DETOUR_STUDS], at]),
    ];
  });
}

function randomCorners(random: () => number, center: StudPoint): StudPoint[] {
  const coordinate = (c: number): number =>
    c + Math.round((random() - 0.5) * CLOSURE_WINDOW_STUDS * 2) / 2;
  return Array.from({ length: 2 + Math.floor(random() * CLOSURE_CORNERS) }, (): StudPoint => [
    coordinate(center[0]),
    coordinate(center[1]),
  ]);
}

async function closureLayoutStrokes(): Promise<ReadonlyArray<unknown>> {
  const random = seeded(CLOSURE_SEED);
  const recorded: unknown[] = [];
  for (const closureLayout of CLOSURE_LAYOUTS) {
    const probe = drawing(true);
    await closureLayout.lay(probe);
    const center = laidCenter(probe, closureLayout.center);
    const strokes = [
      ...closureLayout.aimed.map((corners) => polyline(corners)),
      ...endAimed(probe, center),
      ...Array.from({ length: CLOSURE_RANDOM_STROKES }, () =>
        polyline(randomCorners(random, center)),
      ),
    ];
    for (const points of strokes) {
      const colors = new ColorTable(bundle);
      const layout = drawingWith(colors, true);
      await closureLayout.lay(layout);
      recorded.push({
        layout: closureLayout.name,
        from: points[0],
        to: points.at(-1),
        drawn: drawCorpusStroke(layout, points, colors),
      });
    }
  }
  return recorded;
}

function corpusStrokes(): ReadonlyArray<unknown> {
  return CORPUS_STROKES.map((corpus) => {
    const colors = new ColorTable(bundle);
    const layout = drawingWith(colors, true);
    const lay = CORPUS_LAYOUTS.find((candidate) => candidate.name === corpus.layout);
    if (!lay) throw new Error(`no corpus layout ${corpus.layout}`);
    lay.lay(layout, bundle);
    return {
      layout: corpus.layout,
      from: corpus.points[0],
      to: corpus.points.at(-1),
      drawn: drawCorpusStroke(layout, corpus.points, colors),
    };
  });
}

interface RecordedBlueprint {
  readonly system: string;
  readonly kind: string;
  readonly size: number;
  readonly hand: number;
}

function blueprintAnswers(recorded: ReadonlyArray<RecordedBlueprint>): ReadonlyArray<unknown> {
  const layout = drawing(true);
  return recorded.map(({ system, kind, size, hand }) => {
    const blueprint = TRACK_BLUEPRINTS.find((known) => known === kind);
    const arrangement =
      blueprint === undefined ? null : layout.blueprint(blueprint, size, hand, system);
    return {
      system,
      kind,
      size,
      hand,
      pieces:
        arrangement?.pieces.map(({ piece, placement }) => [
          bundle.trackCatalog.pieces[piece]?.id ?? piece,
          placement.heading,
          placement.position.join(","),
        ]) ?? null,
    };
  });
}

it(
  "closes every blueprint, corpus stroke and stroke over far track, the user's yard and laid blueprints exactly as recorded",
  async () => {
    const recorded = gunzipSync(await readFile(CLOSURE_ANSWERS)).toString("utf8");
    const recordedAnswers = JSON.parse(recorded) as {
      readonly blueprints: ReadonlyArray<RecordedBlueprint>;
      readonly corpus: ReadonlyArray<unknown>;
      readonly layouts: ReadonlyArray<unknown>;
    };
    const observed = {
      blueprints: blueprintAnswers(recordedAnswers.blueprints),
      corpus: corpusStrokes(),
      layouts: await closureLayoutStrokes(),
    };
    const text = JSON.stringify(observed);
    for (const part of ["blueprints", "corpus", "layouts"] as const) {
      recordedAnswers[part].forEach((answer, k) => {
        expect(JSON.stringify(observed[part][k])).toBe(JSON.stringify(answer));
      });
      expect(observed[part]).toHaveLength(recordedAnswers[part].length);
    }
    expect(text).toBe(recorded);
  },
  TIMEOUT_MS,
);

function pointsUpTo(points: ReadonlyArray<StudPoint>, studs: number): StudPoint[] {
  const kept: StudPoint[] = [];
  let run = 0;
  for (const point of points) {
    const last = kept.at(-1);
    run += last ? planeHypot(point[0] - last[0], point[1] - last[1]) : 0;
    if (run > studs) break;
    kept.push(point);
  }
  return kept;
}

it(
  "a stroke pulled back along itself, straight back or drifting aside, lays what a stroke that stopped there lays, goes on from there the way it's drawn next, and lays nothing once it's pulled back to where it was pressed, on open ground, from a generated line's end and across a user's own long main",
  async () => {
    const corners: ReadonlyArray<StudPoint> = [
      [0, 100],
      [96, 100],
      [96, -120],
    ];
    const main = await filePieces(USERS_MAIN_FILE, USERS_MAIN);
    const layouts: ReadonlyArray<(layout: TrackDrawing) => void> = [
      () => undefined,
      (layout) => layLine(layout, [-48, 100], 0, 3),
      (layout) => layPieces(layout, main),
    ];
    for (const [i, lay] of layouts.entries()) {
      for (const smart of i === 0 ? [false, true] : [true]) {
        const label = `layout ${i}, smart ${smart}`;
        const drawn = (points: ReadonlyArray<StudPoint>) => {
          const layout = drawing(smart);
          lay(layout);
          return stroke(layout, points).outcome.change;
        };
        const points = roundedCorners(corners).filter((_point, k) => k % 3 === 0);
        const stops: ReadonlyArray<readonly [number, StudPoint]> = [
          [40, [0, 3]],
          [90, [0, 0]],
          [150, [3, 0]],
          [250, [-3, 0]],
        ];
        for (const [studs, [asideX, asideZ]] of stops) {
          const kept = pointsUpTo(points, studs);
          const stopped = drawn(kept);
          const back = points
            .slice(kept.length - 1)
            .toReversed()
            .map(([x, z]): StudPoint => [x + asideX, z + asideZ]);
          expect(drawn([...points, ...back]), `${label}, ${studs} studs`).toEqual(stopped);
        }
        const kept = pointsUpTo(points, 90);
        const [x, z] = kept.at(-1) ?? [0, 0];
        const onward = polyline([
          [x, z],
          [x + 40, z],
        ]);
        expect(
          drawn([...points, ...points.slice(kept.length - 1).toReversed(), ...onward]),
          `${label}, drawn on`,
        ).toEqual(drawn([...kept, ...onward]));
        const [press = [0, 0]] = points;
        const wayBack = points.toReversed();
        const otherWay: StudPoint = [press[0] - 40, press[1]];
        expect(drawn([...points, ...wayBack]).lay, `${label}, all back`).toEqual([]);
        expect(drawn([...points, ...wayBack, otherWay]), `${label}, back past the press`).toEqual(
          drawn([press, otherWay]),
        );
        const near = pointsUpTo(points, 30);
        expect(drawn([...near, otherWay]), `${label}, past the press in one move`).toEqual(
          drawn([press, otherWay]),
        );
      }
    }
  },
  TIMEOUT_MS,
);

it("a loop closed by one long move back to where it was pressed keeps its whole stroke, on open ground", () => {
  const half = Array.from({ length: 91 }, (_v, k): StudPoint => {
    const turned = (k * Math.PI) / 90;
    return [40 - 40 * Math.cos(turned), -40 * Math.sin(turned)];
  });
  for (const smart of [false, true]) {
    const layout = drawing(smart);
    const { laid } = stroke(layout, [...half, [0, 0]]);
    expect(laid, `smart ${smart}`).toHaveLength(16);
    expect(layout.openEnds(), `smart ${smart}`).toHaveLength(0);
  }
});

it(
  "a pointer resting at the end of a stroke with a hand's tremor keeps the track it had, also after it's pulled back beside its stroke, on open ground and from a generated line's end and a user's own long main's",
  async () => {
    const random = seeded(7);
    const main = await filePieces(USERS_MAIN_FILE, USERS_MAIN);
    const layouts: ReadonlyArray<(layout: TrackDrawing) => void> = [
      () => undefined,
      (layout) => layLine(layout, [-80, 0], 0, 5),
      (layout) => layPieces(layout, main),
    ];
    for (const [i, lay] of layouts.entries()) {
      const drawn = (rest: ReadonlyArray<StudPoint>, east: number) => {
        const layout = drawing(true);
        lay(layout);
        const points = polyline([
          [east, 0],
          [east + 100, 0],
        ]);
        return stroke(layout, [...points, ...rest]).outcome.change.lay;
      };
      const east = i === 2 ? 192 : 0;
      for (const [backStuds, aside] of [
        [0, 0],
        [40, 3],
        [40, 7],
      ] as const) {
        const back = polyline([
          [east + 100, aside],
          [east + 100 - backStuds, aside],
        ]).slice(1);
        const still = drawn(back, east);
        for (const tremor of [0.3, 0.6]) {
          let [x, z] = [0, 0];
          const rest = Array.from({ length: 120 }, (): StudPoint => {
            x = 0.75 * x + (random() - 0.5) * tremor;
            z = 0.75 * z + (random() - 0.5) * tremor;
            return [east + 100 - backStuds + x, aside + z];
          });
          expect(
            drawn([...back, ...rest], east),
            `layout ${i}, ${backStuds} back, ${aside} aside, tremor of ${tremor} studs`,
          ).toEqual(still);
        }
      }
    }
  },
  TIMEOUT_MS,
);

function halfCircle(x: number, z: number, from: number): StudPoint[] {
  return Array.from({ length: 91 }, (_v, k): StudPoint => {
    const turned = from + (k * Math.PI) / 90;
    return [x + 40 * Math.sin(turned), z + 40 * Math.cos(turned)];
  });
}

it(
  "a loop that has joined stays joined while the pointer slips up to a stud past the reach that caught the end, on open ground and round a line",
  () => {
    const loops: ReadonlyArray<readonly [string, number, StudPoint[]]> = [
      ["open ground", 0, [...halfCircle(0, -40, 0), ...halfCircle(0, -40, Math.PI).slice(0, -9)]],
      [
        "round a line",
        48,
        [...halfCircle(0, -40, 0), ...halfCircle(-48, -40, Math.PI).slice(0, -9)],
      ],
    ];
    for (const [name, line, points] of loops) {
      const drawn = (rest: ReadonlyArray<StudPoint>) => {
        const layout = drawing(true);
        if (line > 0) layLine(layout, [-line, 0], 0, line / 16);
        const { laid } = stroke(layout, [
          ...points,
          ...rest.map(([x, z]): StudPoint => [x - line, z]),
        ]);
        return { laid, openEnds: layout.openEnds().length };
      };
      for (const [near, slipped] of [
        [
          [-2.9, 0],
          [-3.7, 0],
        ],
        [
          [-2, 2],
          [-2.2, 2.9],
        ],
      ] satisfies ReadonlyArray<readonly [StudPoint, StudPoint]>) {
        const joined = drawn([near]);
        expect(joined.openEnds, `${name}, joined`).toBe(0);
        expect(drawn([near, slipped]), `${name}, slipped`).toEqual(joined);
        expect(drawn([slipped]).openEnds, `${name}, never within reach`).toBe(2);
        expect(drawn([near, [-12, 0]]).openEnds, `${name}, pulled away`).toBe(2);
      }
    }
  },
  TIMEOUT_MS,
);

function turnedAbout(points: ReadonlyArray<StudPoint>, turn: number): StudPoint[] {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return points.map(([x, z]): StudPoint => [x * cos - z * sin, x * sin + z * cos]);
}

it(
  "a turn too tight for the track is followed round by its tightest curve and back to the pointer, on open ground and from a line's end, and so is a stroke drawn back from that end",
  () => {
    const strokes = [20, 32, 44, 56].map((width): readonly [string, StudPoint[]] => {
      const half = width / 2;
      const round = Array.from({ length: 13 }, (_v, k): StudPoint => {
        const turned = (k * Math.PI) / 12;
        return [96 + half * Math.sin(turned), half - half * Math.cos(turned)];
      });
      return [`${width} wide`, polyline([[0, 0], ...round, [0, width]])];
    });
    for (const line of [0, 3]) {
      const back = polyline([
        [0, 0],
        [-140, 30],
      ]);
      const drawn = line === 0 ? strokes : [...strokes, ["back", back] as const];
      for (const [name, points] of drawn) {
        for (const smart of [false, true]) {
          const layout = drawing(smart);
          if (line > 0) layLine(layout, [-16 * line, 0], 0, line);
          const { view, laid } = stroke(layout, points);
          expect(view?.missStuds, `${name}, line of ${line}, smart ${smart}`).toBeLessThan(10);
          expect(laid.length, `${name}, line of ${line}, smart ${smart}`).toBeLessThan(26);
        }
      }
    }
  },
  TIMEOUT_MS,
);

it(
  "a ring drawn too small for the track closes as the smallest one that fits, whichever way it sets off",
  () => {
    for (const smart of [false, true]) {
      for (const radius of [12, 20, 30]) {
        for (let k = 0; k < 6; k++) {
          const ring = Array.from({ length: 73 }, (_v, i): StudPoint => {
            const turned = (i * Math.PI) / 36;
            return [radius * Math.sin(turned), radius - radius * Math.cos(turned)];
          });
          const layout = drawing(smart);
          const { laid } = stroke(layout, turnedAbout(ring, (k * Math.PI) / 3 + 0.1));
          const loop = { openEnds: layout.openEnds().length, small: laid.length <= 20 };
          expect(loop, `radius ${radius}, turned ${k}, smart ${smart}`).toEqual({
            openEnds: 0,
            small: true,
          });
        }
      }
    }
  },
  TIMEOUT_MS,
);

it(
  "a narrow loop that can't close is shown as the same run while the pointer rests",
  () => {
    const layout = drawing(false);
    layout.beginDrag(0, 0, 0, 0);
    for (let k = 1; k <= 72; k++) {
      const turned = (k * Math.PI) / 36;
      const [x, z] = [100 * Math.cos(turned) - 100, 10 * Math.sin(turned)];
      layout.moveDrag(x * STUD_LDU, z * STUD_LDU);
    }
    const [view, ghost] = [layout.dragView(), layout.ghost()];
    layout.moveDrag(0, 0);
    expect(layout.openEnds()).toHaveLength(0);
    expect(view?.closure).not.toBe("exact");
    expect(layout.dragView()).toBe(view);
    expect(layout.ghost()).toBe(ghost);
    layout.endDrag();
  },
  TIMEOUT_MS,
);
