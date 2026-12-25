import { preloadedLayoutEngine } from "../src/layout/layout-engine.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationSession, MIN_WARM_CALLS, type SessionWindow } from "@brr/config/allocation";
import {
  RAY_NDC_X,
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mainThreadModules } from "../src/client.module.ts";
import type { IEditor } from "../src/edit/editor.ts";
import type { IStarterFiles } from "../src/starters/starter-files.ts";
import {
  InThreadModelImporter,
  starterImporter,
} from "../src/import/in-thread-importer.test-support.ts";
import { declareStarterOutsideParts } from "../src/starters/starter-outside-parts.test-support.ts";
import {
  EDITOR,
  HOLE_PINS,
  MODEL_IMPORTER,
  PLAN_SERVICE,
  STARTER_FILES,
  STARTER_WORLDS,
  TRACK_WORLD,
} from "../src/tokens.ts";
import { chainedPoses } from "../src/connect/track-instances.test-support.ts";
import { pose16, zeta16 } from "@brr/math";

const useTestEngine = await preloadedLayoutEngine();

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const startersRoot = new URL("../../../../apps/web/starters/", import.meta.url);
const FIXTURE_STARTER = "train-loop";
const SHELF_WAITS = 500;
const SHELF_WAIT_MS = 10;
const LOAD_WAIT_MS = 10;
const TRACK_ITEM = "track:ldraw:74746";
const ROAD_PLATE = "ldraw:44336p04@72";
const ROAD_TILES = [2, 3, 4, 5];
const SWITCH_PIECE = /^track-piece:ldraw:7554[12]-/u;
const CURVE_PIECE = "track-piece:ldraw:74747";
const CURVE_END_HEADING = 1;
const SNAP_X = 9600;
const SNAP_Z = 9600;
const RAY_HEIGHT_LDU = 10_000;
const TILE_LDU = 640;
const RUN_SPACING_LDU = 640;
const RUN_STEPS_LDU = [-5760, -5120, -4480, -3840];
const FIXTURE_RUNS = 24;
const FIXTURE_SWITCHES = 16;
const SWITCH_GRID = 4;
const SWITCH_SPACING_LDU = 1600;
const CIRCLE_RADIUS_LDU = 2400;
const DEGREES = 360;
const SESSION_DRAGS = 100;
const SESSION_MOVES_PER_DRAG = 200;
const SESSION_REPORT_MOVES = 2_000;
const SESSION_CONFIRM_WINDOWS = 3;
const SESSION_BUDGET_MS = 600_000;
const TABLE_EDGE_Z = 6400;
const TABLE_BACK_Z = 4480;
const DEEP_TABLE_EDGE_LDU = 120;
const SHALLOW_TABLE_EDGE_LDU = 40;
const TABLE_SEAM_X = 3200;
const TABLE_END_X = 6400;
const OFF_PLAN_Z = -9600;
const NEAR_ENDS_Z = 12800;
const BETWEEN_Z = 19200;
const ON_LINE_Z = 22400;
const LINES_APART_LDU = 640;
const ACROSS_Z = 32_000;
const ACROSS_X = 160;
const ACROSS_REACH_LDU = 1280;
const BRANCH_Z = 35_200;
const MERGE_Z = 38_400;
const CROSSOVER = "track-blueprint:crossover:ldraw:74746";
const NEAR_END_RUNS = 6;
const SELECTION_Z = 25600;
const SELECTION_RUN_START_X = -3840;
const SELECTED_FROM_PIECE = 4;
const SELECTED_PIECES = 4;
const STRAIGHT_LDU = 320;
const DOUBLE_OVAL = "track-blueprint:double-oval:ldraw:74746";
const BASEPLATE = "ldraw:3811@2";
const MODULAR = "omr:10185-1";
const PLATES_X = -32_000;
const PLATES_ACROSS = 5;
const MAGNETIC_VIEW_HALF_WIDTH_LDU = 4000;
const SETTLE_FRAMES = 1000;
const WARM_AIMS = 50;
const USER_ROAD_MODE = "user-road-hover";
const USER_ROAD_FILE = "my-road-layout.ldr";
const USER_ROAD_PATH = new URL(
  `../../../test-fixtures/user-files/${USER_ROAD_FILE}`,
  import.meta.url,
);
const USER_ROAD_X = 9 * 640;
const USER_ROAD_Z = 3 * 640;
const USER_ROAD_SWEEP_STUDS = 23;
const USER_ROAD_SWEEP_ROWS = 7;
const SWEEP_STUD_LDU = 20;
const SWEEP_ROW_LDU = 340;
const IMPORT_WAITS = 6_000;
const USER_TRACK_MODE = "user-track-hover";
const USER_TRACK_FILE = "my-twin-line-yard.ldr";
const USER_TRACK_PATH = new URL(`../../../import/test-data/${USER_TRACK_FILE}`, import.meta.url);
const FAR_STRAIGHT = "ldraw:74746";
const FAR_STRAIGHTS = 2;
const FAR_EAST_STUDS = 16n;
const FAR_FIRST_ROW_STUDS = -400n;
const FAR_ROW_STEP_STUDS = -100n;
const FAR_RUNS: ReadonlyArray<readonly [bigint, bigint]> = [
  [4_478_554_083n, 3_166_815_962n],
  [14_398_739_476_117_879n, 10_181_446_324_101_389n],
];
const NEAR_CELLS = 9;
const STUD_OFF_LDU = 20;
const P95 = 0.95;
const MICROSECONDS_PER_MS = 1000;
const TYPED_ARRAYS = [
  Float64Array,
  Float32Array,
  Int32Array,
  Uint32Array,
  Int16Array,
  Uint16Array,
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
];
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class DirectoryStarterFiles implements IStarterFiles {
  private readonly files = readdirSync(fileURLToPath(startersRoot), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(fileURLToPath(startersRoot), join(entry.parentPath, entry.name))
        .split(sep)
        .join("/"),
    );

  paths(): ReadonlyArray<string> {
    return this.files;
  }

  async read(path: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(new URL(path, startersRoot)));
  }

  url(path: string): string | null {
    return this.files.includes(path) ? new URL(path, startersRoot).href : null;
  }
}

class AimedBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  viewHalfWidthLdu = 0;
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
      look: NO_LOOK,
    };
  }
  setPalette(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  placeFitGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(ndcX: number, _ndcY: number, out: Float64Array): void {
    out[0] = this.aimX + ndcX * this.viewHalfWidthLdu;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    out[0] = this.aimX + (ndc[RAY_NDC_X] ?? 0) * this.viewHalfWidthLdu;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(): void {}
}

function flag(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index < 0 ? null : (process.argv[index + 1] ?? null);
}

function report(value: object): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function median(values: ReadonlyArray<number>): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const mode = process.argv[2] ?? "held";
const fixture = process.argv.includes("--fixture");
const far = process.argv.includes("--far");
const straightRuns = Number(flag("--straight-runs") ?? (fixture ? FIXTURE_RUNS : 0));
const warmupMoves = Number(flag("--warmup") ?? 400);
const windowMoves = Number(flag("--window") ?? 200);
const windowCount = Number(flag("--windows") ?? 5);
const collect = globalThis.gc;
if (!collect) throw new Error("run with --expose-gc");
const gc: () => void = collect;

let scheduledFrame: FrameRequestCallback | null = null;
Reflect.set(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => {
  scheduledFrame = callback;
  return 0;
});
const smart = flag("--smart") !== "off";
const container = new Container();
container.load(
  ...mainThreadModules({
    bundleBaseUrl: "unused",
    disclaimer: "unused",
    engine: { layout: { bytes: await engineModuleBytes("layout") }, compiler: null, sim: null },
  }),
);
useTestEngine(container);
container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
if (fixture) {
  const loader = container.get(PART_BUNDLE_LOADER);
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(STARTER_FILES).toConstantValue(new DirectoryStarterFiles());
  container.rebind(MODEL_IMPORTER).toConstantValue(
    starterImporter(loader, {
      read: (partId) => loader.readPartConnectors("standard", partId),
    }),
  );
}
if (mode === USER_ROAD_MODE || mode === USER_TRACK_MODE) {
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
}
const backend = new AimedBackend();
container.rebind(SCENE_BACKEND).toConstantValue(backend);
const editor: IEditor = container.get(EDITOR);
const canvas = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
while (editor.snapshot().engine.layout.state === "loading") {
  await new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS));
}
if (editor.snapshot().engine.layout.state !== "loaded") throw new Error("no layout module");
editor.setSmartTrack(smart);
async function openStarter(id: string): Promise<void> {
  const starters = container.get(STARTER_WORLDS);
  starters.show();
  for (let wait = 0; wait < SHELF_WAITS && starters.view().shelf !== "ready"; wait++) {
    await new Promise((resolve) => setTimeout(resolve, SHELF_WAIT_MS));
  }
  if (!(await starters.open(id))) throw new Error(`the ${id} starter did not open`);
}

if (fixture) {
  await declareStarterOutsideParts(FIXTURE_STARTER);
  await openStarter(FIXTURE_STARTER);
}

async function layFarRuns(): Promise<void> {
  const { trackCatalog } = await container.get(PART_BUNDLE_LOADER).loadIndex("standard");
  const world = container.get(TRACK_WORLD);
  const drawing = world.drawing();
  const straight = trackCatalog.pieces.findIndex((piece) => piece.part === FAR_STRAIGHT);
  if (!drawing || straight < 0) throw new Error("the track world has no 9V straight to lay far");
  FAR_RUNS.forEach(([numerator, denominator], row) => {
    const origin = zeta16([
      numerator + FAR_EAST_STUDS,
      0n,
      -denominator,
      0n,
      FAR_FIRST_ROW_STUDS + BigInt(row) * FAR_ROW_STEP_STUDS,
      0n,
      denominator,
      0n,
    ]);
    const run = chainedPoses(
      { parts: [], trackCatalog },
      pose16(origin, 0),
      Array.from({ length: FAR_STRAIGHTS }, () => FAR_STRAIGHT),
    );
    for (const [, placement] of run) {
      world.apply(drawing.arrangementChange(drawing.arrangementOfPiece(straight), placement, 0));
    }
  });
}

if (far) await layFarRuns();

function aimAt(x: number, z: number): void {
  backend.aim(x, z);
}

function stroke(points: ReadonlyArray<readonly [number, number]>): void {
  const [first, ...rest] = points;
  if (!first) return;
  aimAt(...first);
  editor.dragStart(0, 0);
  for (const point of rest) {
    aimAt(...point);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 1);
}

function switchItem(): string {
  const item = editor.snapshot().catalog.find((entry) => SWITCH_PIECE.test(entry.id));
  if (!item) throw new Error("the catalog has no switch piece");
  return item.id;
}

async function hold(item: string): Promise<void> {
  editor.chooseItem(item);
  while (editor.snapshot().pendingItem !== null) {
    await new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS));
  }
  if (editor.snapshot().activeItem !== item) throw new Error(`could not hold ${item}`);
}

await container.get(HOLE_PINS).start();
await hold(ROAD_PLATE);
editor.rotate(0, 1);
for (const tile of ROAD_TILES) {
  aimAt(TILE_LDU * tile + TILE_LDU / 2, TILE_LDU * 2 + TILE_LDU / 2);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 1);
}
if (editor.dump().roadPlacements.length !== ROAD_TILES.length) {
  throw new Error(
    `placed ${editor.dump().roadPlacements.length} of ${ROAD_TILES.length} road plates`,
  );
}
editor.chooseItem(TRACK_ITEM);
for (let run = 0; run < straightRuns; run++) {
  const z = -12_800 - run * RUN_SPACING_LDU;
  stroke([[-6400, z], ...RUN_STEPS_LDU.map((x): readonly [number, number] => [x, z])]);
}
if (fixture) {
  editor.dropTrackEnd();
  editor.chooseItem(switchItem());
  for (let k = 0; k < FIXTURE_SWITCHES; k++) {
    aimAt(
      20_000 + (k % SWITCH_GRID) * SWITCH_SPACING_LDU,
      20_000 + Math.floor(k / SWITCH_GRID) * SWITCH_SPACING_LDU,
    );
    editor.pointerMove(0, 0);
    editor.click(0, 0, 1);
  }
}
editor.chooseItem(null);
const track = editor.snapshot().track;
const laidPieces = (track?.pieces ?? 0) + (track?.modelPieces ?? 0);

function dragFrom(x: number, z: number): void {
  editor.chooseItem(TRACK_ITEM);
  aimAt(x, z);
  editor.dragStart(0, 0);
}

function drawTablesAlongEdge(): void {
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({
    minX: 0,
    minZ: TABLE_BACK_Z,
    maxX: TABLE_SEAM_X,
    maxZ: TABLE_EDGE_Z + DEEP_TABLE_EDGE_LDU,
  });
  plans.drawTable({
    minX: TABLE_SEAM_X,
    minZ: TABLE_BACK_Z,
    maxX: TABLE_END_X,
    maxZ: TABLE_EDGE_Z + SHALLOW_TABLE_EDGE_LDU,
  });
}

async function fillPlates(): Promise<void> {
  await hold(BASEPLATE);
  for (let i = 0; i < PLATES_ACROSS; i++) {
    for (let j = 0; j < PLATES_ACROSS; j++) {
      aimAt(PLATES_X + i * TILE_LDU, j * TILE_LDU);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 1);
    }
  }
}

function hoverSettled(): boolean {
  const placement = editor.snapshot().hover?.placement;
  return placement?.settled === true && placement.turnSettled;
}

let settleFrames = 0;

function framesUntilSettled(): void {
  for (let f = 0; f < SETTLE_FRAMES && !hoverSettled(); f++) {
    const frame = scheduledFrame;
    scheduledFrame = null;
    if (!frame) throw new Error("the hover is unsettled with no frame scheduled");
    frame(performance.now());
    settleFrames++;
  }
  if (!hoverSettled())
    throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
}

async function settledAfterLoads(): Promise<void> {
  for (let f = 0; f < SETTLE_FRAMES && !hoverSettled(); f++) {
    const frame = scheduledFrame;
    scheduledFrame = null;
    frame?.(performance.now());
    await new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS));
  }
}

function aimOverPlates(i: number): void {
  aimAt(PLATES_X + TILE_LDU + (i % 41) * 23.7, TILE_LDU + (i % 37) * 31.3);
  editor.pointerMove(0, 0);
}

function aimNearCells(i: number): void {
  const cell = i % NEAR_CELLS;
  aimAt(
    PLATES_X + TILE_LDU * (1 + (cell % 3)) + ((i % 5) - 2) * STUD_OFF_LDU + 3.7,
    TILE_LDU * (1 + Math.floor(cell / 3)) + ((i % 7) % 5) * STUD_OFF_LDU - 2 * STUD_OFF_LDU + 5.3,
  );
  editor.pointerMove(0, 0);
}

async function modularOverPlates(
  aim: (i: number) => void,
  settle: boolean,
): Promise<(i: number) => void> {
  await fillPlates();
  await hold(MODULAR);
  backend.viewHalfWidthLdu = MAGNETIC_VIEW_HALF_WIDTH_LDU;
  for (let i = 0; i < WARM_AIMS; i++) {
    aim(i);
    await settledAfterLoads();
  }
  return (i) => {
    aim(i);
    if (settle) framesUntilSettled();
  };
}

async function importedUserRoads(): Promise<string> {
  const bytes = new Uint8Array(await readFile(USER_ROAD_PATH));
  if (!(await editor.importModelFile({ name: USER_ROAD_FILE, bytes }))) {
    throw new Error(`${USER_ROAD_FILE} didn't import`);
  }
  for (let wait = 0; wait < IMPORT_WAITS; wait++) {
    const item = editor.snapshot().modelImport?.item;
    if (item && editor.snapshot().studChecks === 0) return item;
    await new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS));
  }
  throw new Error(`${USER_ROAD_FILE} didn't settle after import`);
}

async function importedUserTrack(): Promise<string> {
  const bytes = new Uint8Array(await readFile(USER_TRACK_PATH));
  if (!(await editor.importModelFile({ name: USER_TRACK_FILE, bytes }))) {
    throw new Error(`${USER_TRACK_FILE} didn't import`);
  }
  for (let wait = 0; wait < IMPORT_WAITS; wait++) {
    const item = editor.snapshot().modelImport?.item;
    if (item && editor.snapshot().studChecks === 0) return item;
    await new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS));
  }
  throw new Error(`${USER_TRACK_FILE} didn't settle after import`);
}

async function userTrackNearEnds(): Promise<(i: number) => void> {
  editor.chooseItem(TRACK_ITEM);
  for (let run = 0; run < NEAR_END_RUNS; run++) {
    const z = NEAR_ENDS_Z + run * RUN_SPACING_LDU;
    stroke([
      [-1280, z],
      [-640, z],
      [0, z],
    ]);
  }
  editor.dropTrackEnd();
  await hold(await importedUserTrack());
  return (i) => {
    aimAt(-1600 + (i % 37) * 53.1, NEAR_ENDS_Z - 320 + (i % 13) * 241.3);
    editor.pointerMove(0, 0);
  };
}

async function userRoadsBesideTheRoadRow(): Promise<(i: number) => void> {
  const userRoads = await importedUserRoads();
  await hold(userRoads);
  const before = editor.snapshot().placements;
  aimAt(USER_ROAD_X, USER_ROAD_Z);
  editor.pointerMove(0, 0);
  framesUntilSettled();
  editor.click(0, 0, 1);
  if (editor.snapshot().placements !== before + 1) {
    throw new Error(`${USER_ROAD_FILE} was refused: ${editor.lastRefusal?.reason}`);
  }
  await hold(ROAD_PLATE);
  return (i) => {
    const stud = i % USER_ROAD_SWEEP_STUDS;
    const row = Math.floor(i / USER_ROAD_SWEEP_STUDS) % USER_ROAD_SWEEP_ROWS;
    aimAt(
      USER_ROAD_X - 1280 + stud * 7 * SWEEP_STUD_LDU,
      USER_ROAD_Z - 1280 + row * SWEEP_ROW_LDU + (stud % 3) * SWEEP_STUD_LDU,
    );
    editor.pointerMove(0, 0);
  };
}

async function moves(): Promise<(i: number) => void> {
  switch (mode) {
    case "held": {
      editor.chooseItem(switchItem());
      return (i) => {
        aimAt(-2560 + (i % 17) * 23.7, -2560 + (i % 11) * 31.3);
        editor.pointerMove(0, 0);
      };
    }
    case "held-snap": {
      editor.chooseItem(CURVE_PIECE);
      aimAt(SNAP_X, SNAP_Z);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 1);
      const end = editor.dump().trackEnds.find((open) => open.heading === CURVE_END_HEADING);
      if (!end) throw new Error("the laid curve has no 22.5 degree end");
      editor.chooseItem(switchItem());
      return (i) => {
        aimAt(end.xLdu + ((i % 7) - 3) * 9.7, end.zLdu + ((i % 5) - 2) * 11.3);
        editor.pointerMove(0, 0);
      };
    }
    case "stationary": {
      editor.chooseItem(switchItem());
      return () => {
        aimAt(-2560, -2560);
        editor.pointerMove(0, 0);
      };
    }
    case "track-hover": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [320, 6400],
        [1600, 6400],
      ]);
      const ends = editor.dump().trackEnds;
      return (i) => {
        const end = ends[i % ends.length];
        aimAt((end?.xLdu ?? 0) + (i % 5) * 13.1, (end?.zLdu ?? 0) + (i % 3) * 17.7);
        editor.pointerMove(0, 0);
      };
    }
    case "road-stationary":
      editor.chooseItem(ROAD_PLATE);
      return () => {
        aimAt(-3200, 3200);
        editor.pointerMove(0, 0);
      };
    case USER_ROAD_MODE:
      return userRoadsBesideTheRoadRow();
    case USER_TRACK_MODE:
      return userTrackNearEnds();
    case "road-hover":
      editor.chooseItem(ROAD_PLATE);
      return (i) => {
        aimAt(TILE_LDU * (1 + (i % 7)) + 320, TILE_LDU * (1 + (i % 3)) + 320);
        editor.pointerMove(0, 0);
      };
    case "drag":
      dragFrom(320, 6400);
      return (i) => {
        aimAt(320 + (i % 23) * 97.3, 6400 + (i % 7) * 41.9);
        editor.dragMove(0, 0);
      };
    case "drag-across": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [-3840, ACROSS_Z],
        [0, ACROSS_Z],
        [3840, ACROSS_Z],
      ]);
      editor.dropTrackEnd();
      dragFrom(ACROSS_X, ACROSS_Z - ACROSS_REACH_LDU);
      return (i) => {
        aimAt(ACROSS_X + (i % 5) * 7.1, ACROSS_Z - ACROSS_REACH_LDU + (i % 31) * 83.3);
        editor.dragMove(0, 0);
      };
    }
    case "drag-branch": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [-3840, BRANCH_Z],
        [0, BRANCH_Z],
        [3840, BRANCH_Z],
      ]);
      editor.dropTrackEnd();
      dragFrom(ACROSS_X, BRANCH_Z + 10);
      return (i) => {
        aimAt(ACROSS_X + 400 + (i % 23) * 53.1, BRANCH_Z + 400 + (i % 31) * 61.3);
        editor.dragMove(0, 0);
      };
    }
    case "drag-merge": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [-3840, MERGE_Z],
        [0, MERGE_Z],
        [3840, MERGE_Z],
      ]);
      editor.dropTrackEnd();
      dragFrom(-1600, MERGE_Z - ACROSS_REACH_LDU);
      for (let step = 1; step <= 12; step++) {
        aimAt(-1600 + step * 100, MERGE_Z - ACROSS_REACH_LDU + step * 105);
        editor.dragMove(0, 0);
      }
      return (i) => {
        aimAt(-400 + (i % 23) * 37.3, MERGE_Z + ((i % 5) - 2) * 3.1);
        editor.dragMove(0, 0);
      };
    }
    case "drag-table-edge":
      drawTablesAlongEdge();
      dragFrom(320, TABLE_EDGE_Z);
      return (i) => {
        aimAt(320 + (i % 61) * 97.3, TABLE_EDGE_Z + (i % 7) * 5.9);
        editor.dragMove(0, 0);
      };
    case "held-near-ends": {
      editor.chooseItem(TRACK_ITEM);
      for (let run = 0; run < NEAR_END_RUNS; run++) {
        const z = NEAR_ENDS_Z + run * RUN_SPACING_LDU;
        stroke([
          [-1280, z],
          [-640, z],
          [0, z],
        ]);
      }
      editor.dropTrackEnd();
      editor.chooseItem(switchItem());
      return (i) => {
        aimAt(-1600 + (i % 37) * 53.1, NEAR_ENDS_Z - 320 + (i % 13) * 241.3);
        editor.pointerMove(0, 0);
      };
    }
    case "crossover-between": {
      editor.chooseItem(TRACK_ITEM);
      for (const z of [BETWEEN_Z - LINES_APART_LDU / 2, BETWEEN_Z + LINES_APART_LDU / 2]) {
        stroke([
          [-3840, z],
          [-1920, z],
          [0, z],
        ]);
      }
      editor.dropTrackEnd();
      editor.chooseItem(CROSSOVER);
      return (i) => {
        aimAt(-3200 + (i % 37) * 53.1, BETWEEN_Z + ((i % 7) - 3) * 23.7);
        editor.pointerMove(0, 0);
      };
    }
    case "crossover-on-line": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [-3840, ON_LINE_Z],
        [-1920, ON_LINE_Z],
        [0, ON_LINE_Z],
      ]);
      stroke([
        [-3840, ON_LINE_Z + LINES_APART_LDU],
        [-3200, ON_LINE_Z + LINES_APART_LDU],
      ]);
      editor.dropTrackEnd();
      editor.chooseItem(CROSSOVER);
      return (i) => {
        aimAt(-3680 + (i % 61) * 59.3, ON_LINE_Z + ((i % 5) - 2) * 13.7);
        editor.pointerMove(0, 0);
      };
    }
    case "drag-off-plan":
      drawTablesAlongEdge();
      dragFrom(320, OFF_PLAN_Z);
      return (i) => {
        aimAt(320 + (i % 23) * 97.3, OFF_PLAN_Z + (i % 7) * 41.9);
        editor.dragMove(0, 0);
      };
    case "held-table-edge":
      drawTablesAlongEdge();
      editor.chooseItem(DOUBLE_OVAL);
      return (i) => {
        aimAt(1600 + (i % 61) * 67.3, TABLE_EDGE_Z - 1200 + (i % 7) * 41.9);
        editor.pointerMove(0, 0);
      };
    case "drag-circle":
      dragFrom(320, 6400);
      return (i) => {
        const angle = ((i % DEGREES) * Math.PI) / 180;
        aimAt(
          320 + CIRCLE_RADIUS_LDU * Math.cos(angle) + CIRCLE_RADIUS_LDU,
          6400 + CIRCLE_RADIUS_LDU * Math.sin(angle),
        );
        editor.dragMove(0, 0);
      };
    case "modular-over-plates":
      return modularOverPlates(aimOverPlates, false);
    case "modular-over-plates-settled":
      return modularOverPlates(aimOverPlates, true);
    case "modular-near-cells":
      return modularOverPlates(aimNearCells, false);
    case "modular-near-cells-settled":
      return modularOverPlates(aimNearCells, true);
    case "drag-join": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [320, 6400],
        [1600, 6400],
      ]);
      const [end] = editor.dump().trackEnds.toSorted((a, b) => a.xLdu - b.xLdu);
      if (!end) throw new Error("no open end to join");
      dragFrom(end.xLdu - 1920, end.zLdu - 1280);
      for (let step = 1; step <= 12; step++) {
        aimAt(end.xLdu - 1920 + step * 120, end.zLdu - 1280 + step * 100);
        editor.dragMove(0, 0);
      }
      return (i) => {
        aimAt(end.xLdu + ((i % 5) - 2) * 6.1, end.zLdu + ((i % 3) - 1) * 5.3);
        editor.dragMove(0, 0);
      };
    }
    case "selection-held": {
      editor.chooseItem(TRACK_ITEM);
      stroke([
        [SELECTION_RUN_START_X, SELECTION_Z],
        [SELECTION_RUN_START_X / 2, SELECTION_Z],
        [0, SELECTION_Z],
      ]);
      editor.dropTrackEnd();
      editor.chooseItem(null);
      const centre = (piece: number): number =>
        SELECTION_RUN_START_X + (piece + 0.5) * STRAIGHT_LDU;
      for (let k = 0; k < SELECTED_PIECES; k++) {
        aimAt(centre(SELECTED_FROM_PIECE + k), SELECTION_Z);
        editor.toggleSelected(0, 0);
      }
      const grab = centre(SELECTED_FROM_PIECE);
      aimAt(grab, SELECTION_Z);
      if (editor.selectDragStart(0, 0, false) !== "move") {
        throw new Error("the selection was not held for a move");
      }
      return (i) => {
        aimAt(grab + (i % 23) * 53.1, SELECTION_Z + 640 + (i % 7) * 41.9);
        editor.selectDragMove(0, 0);
      };
    }
    default:
      throw new Error(`unknown mode ${mode}`);
  }
}

interface Windows {
  readonly youngBytesPerMove: number[];
  readonly oldBytesPerMove: number[];
  readonly collections: number;
}

function movesThrough(session: { call(): void }, count: number): void {
  for (let m = 0; m < count; m++) session.call();
}

function windowBytes(move: (i: number) => void, first: number): Windows {
  let i = first;
  const session = allocationSession(() => move(i++), {
    windowCalls: windowMoves,
    budgetMs: SESSION_BUDGET_MS,
  });
  for (let warm = 0; warm < MIN_WARM_CALLS; warm++) movesThrough(session, 1);
  movesThrough(session, MIN_WARM_CALLS);
  const windows = Array.from({ length: windowCount }, () => {
    const stop = session.startAllocationWindow();
    movesThrough(session, windowMoves);
    return stop();
  });
  return {
    youngBytesPerMove: windows.map(({ young }) => young / windowMoves),
    oldBytesPerMove: windows.map(({ old }) => old / windowMoves),
    collections: windows.reduce((sum, { collections }) => sum + collections, 0),
  };
}

function countTypedArrayBytes(run: () => void): number {
  let bytes = 0;
  const PlainArrayBuffer = ArrayBuffer;
  for (const constructor of TYPED_ARRAYS) {
    const counting = new Proxy(constructor, {
      construct(target, args, newTarget) {
        const made: object = Reflect.construct(target, args, newTarget);
        if (PlainArrayBuffer.isView(made) && !(args[0] instanceof PlainArrayBuffer)) {
          bytes += made.byteLength;
        }
        return made;
      },
    });
    Object.defineProperty(globalThis, constructor.name, { value: counting, writable: true });
  }
  const countingBuffer = new Proxy(PlainArrayBuffer, {
    construct(target, args, newTarget) {
      const made: object = Reflect.construct(target, args, newTarget);
      if (made instanceof PlainArrayBuffer) bytes += made.byteLength;
      return made;
    },
  });
  Object.defineProperty(globalThis, "ArrayBuffer", { value: countingBuffer, writable: true });
  run();
  return bytes;
}

interface MoveTimes {
  readonly medianUs: number;
  readonly p95Us: number;
  readonly meanUs: number;
}

function microseconds(ms: number): number {
  return Math.round(ms * MICROSECONDS_PER_MS);
}

function timedMoves(move: (i: number) => void, first: number, count: number): MoveTimes {
  const times = new Float64Array(count);
  for (let m = 0; m < count; m++) {
    const began = performance.now();
    move(first + m);
    times[m] = performance.now() - began;
  }
  times.sort();
  return {
    medianUs: microseconds(times[Math.floor(count / 2)] ?? 0),
    p95Us: microseconds(times[Math.floor(count * P95)] ?? 0),
    meanUs: microseconds(times.reduce((sum, ms) => sum + ms, 0) / count),
  };
}

function measureWindows(move: (i: number) => void): void {
  for (let i = 0; i < warmupMoves; i++) move(i);
  const harness = windowBytes(() => undefined, 0);
  const windows = windowBytes(move, warmupMoves);
  const counted = windowMoves * windowCount;
  let i = warmupMoves + counted;
  const times = timedMoves(move, i, counted);
  i += counted;
  const framesBefore = settleFrames;
  timedMoves(move, i, counted);
  const framesPerMove = (settleFrames - framesBefore) / counted;
  i += counted;
  const typedArrayBytes = countTypedArrayBytes(() => {
    for (let m = 0; m < counted; m++) move(i++);
  });
  const perMove = windows.youngBytesPerMove;
  report({
    mode,
    smart,
    fixture,
    far,
    straightRuns,
    warmupMoves,
    laidPieces,
    windowMoves,
    youngBytesPerMove: median(perMove),
    oldBytesPerMove: median(windows.oldBytesPerMove),
    meanYoungBytesPerMove: perMove.reduce((sum, bytes) => sum + bytes, 0) / perMove.length,
    harnessYoungBytesPerMove: median(harness.youngBytesPerMove),
    harnessOldBytesPerMove: median(harness.oldBytesPerMove),
    collectionsInWindows: windows.collections,
    typedArrayBytesPerMove: Math.round(typedArrayBytes / counted),
    framesPerMove,
    ...times,
    youngWindows: perMove,
    oldWindows: windows.oldBytesPerMove,
  });
}

function measureLongSession(): void {
  const session = allocationSession(
    () => {
      const moved = session.calls;
      aimAt(320 + (moved % 23) * 97.3, 6400 + (moved % 7) * 41.9);
      editor.dragMove(0, 0);
    },
    {
      windowCalls: windowMoves,
      budgetMs: SESSION_BUDGET_MS,
      confirmCalls: SESSION_CONFIRM_WINDOWS * windowMoves,
    },
  );
  let stopWindow: (() => SessionWindow) | null = null;
  for (let drag = 0; drag < SESSION_DRAGS; drag++) {
    dragFrom(320, 6400);
    for (let m = 0; m < SESSION_MOVES_PER_DRAG; m++) {
      const windowOpens =
        session.calls % SESSION_REPORT_MOVES === SESSION_REPORT_MOVES - windowMoves;
      if (windowOpens && session.calls >= MIN_WARM_CALLS) {
        stopWindow = session.startAllocationWindow();
      }
      session.call();
      if (session.calls % SESSION_REPORT_MOVES === 0 && stopWindow) {
        const window = stopWindow();
        stopWindow = null;
        gc();
        const retainedHeap = process.memoryUsage().heapUsed;
        const solve = editor.snapshot().track?.solve ?? null;
        report({
          mode,
          moves: session.calls,
          youngBytesInWindow: window.young,
          oldBytesInWindow: window.old,
          youngBytesPerMove: window.young / windowMoves,
          oldBytesPerMove: window.old / windowMoves,
          collectionsInWindow: window.collections,
          heldMoves: window.heldCalls,
          confirmed: window.confirmed,
          retainedHeap,
          solveSamples: solve?.samples ?? 0,
        });
      }
    }
    editor.dragEnd(0, 0, 1);
    editor.undo(1);
  }
}

if (mode === "long-session") measureLongSession();
else measureWindows(await moves());
process.exit(0);
