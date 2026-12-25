import { ASSET_FETCHER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows, MIN_WARM_CALLS, type HeapAllocation } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { getHeapSpaceStatistics } from "node:v8";
import { mainThreadModules } from "../src/client.module.ts";
import { EDITOR } from "../src/tokens.ts";
import { defaultTrackTool } from "../src/edit/track-edit-session.ts";
import { MAX_FILL_TILES } from "../src/edit/fill-tool.ts";
import type { IEditor } from "../src/edit/editor.ts";
import { placementChoice, type PlacementChoice } from "../src/connect/placement-search.ts";
import { layoutEngine } from "../src/layout/layout-module.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_MS = 50;
const ITEM = "ldraw:44336p04@72";
const FIELD = Number(process.env["FIELD"] ?? 16);
const TILE = 640;
const HOVER_CALLS = Number(process.env["HOVER_CALLS"] ?? 400);
const SETS = Number(process.env["SETS"] ?? 4);
const SET_ITEM = "omr:10185-1";
const GATE_WARMUP = 1000;
const GATE_MOVES = 100;
const GATE_WINDOWS = 5;
const RECORDED_MOVES = 2;
const COVERAGE_MOVES = 20;
const PER_TILE_CHECK = "checkPlacement";
const GATED_CHECKS: ReadonlyArray<string> = ["restingYPlatesAt", "roadOverlap", "modelTrackBlock"];
const SOLVER = "check";
const SOLVER_FRAME = "atCursor";
const CHOICE_FIELDS: ReadonlyArray<string> = [
  "accepted",
  "x",
  "z",
  "yPlates",
  "rot",
  "votes",
  "walked",
  "overlap",
];
const OVERLAP_FIELDS: ReadonlyArray<string> = [
  "owner",
  "instance",
  "bottomLdu",
  "topLdu",
  "cellX",
  "cellZ",
  "candidateInstance",
  "candidateBottomLdu",
  "candidateTopLdu",
];
const CHOICE_FLOATS = CHOICE_FIELDS.length - 1 + OVERLAP_FIELDS.length;
const TRACK_DRAWING = "modelBlocker";
const HELD_TRACK: ReadonlyArray<string> = ["heldTrackTurn", "heldOutlineInto", "addHeldJoins"];
const CARRIED_TRACK_ITEM = "omr:7936-1";
const RECESSED_ITEM = "ldraw:69958@72";
const TRACK_PIECES_LDU = 4 * 320;
const WARMUP = 40;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const YOUNG: ReadonlyArray<string> = ["new_space", "new_large_object_space"];

class Fetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }
  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class Backend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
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
  rayThrough(_x: number, _y: number, out: Float64Array): void {
    out[0] = this.aimX;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(0, 0, out);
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

let collections = 0;
const observer = new PerformanceObserver((list) => {
  collections += list.getEntries().length;
});
observer.observe({ entryTypes: ["gc"] });

let scheduled: FrameRequestCallback | null = null;
function pumpFrame(): void {
  const callback = scheduled;
  scheduled = null;
  callback?.(0);
}

function young(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

interface Row {
  readonly name: string;
  readonly calls: number;
  readonly medianUs: number;
  readonly p95Us: number;
  readonly meanUs: number;
  readonly bytesPerCall: number;
  readonly gcs: number;
  readonly note: string;
}
const rows: Row[] = [];

async function time(
  name: string,
  calls: number,
  call: (i: number) => void,
  note: () => string,
): Promise<void> {
  for (let i = 0; i < WARMUP; i++) call(i);
  await settle();
  const samples = new Float64Array(calls);
  const gcBefore = collections;
  const bytesBefore = young();
  for (let i = 0; i < calls; i++) {
    const start = performance.now();
    call(i);
    samples[i] = performance.now() - start;
  }
  const bytes = young() - bytesBefore;
  await settle();
  const gcs = collections - gcBefore;
  const sorted = samples.toSorted();
  let total = 0;
  for (const s of sorted) total += s;
  rows.push({
    name,
    calls,
    medianUs: (sorted[Math.floor(calls / 2)] ?? 0) * 1000,
    p95Us: (sorted[Math.min(calls - 1, Math.ceil(calls * 0.95) - 1)] ?? 0) * 1000,
    meanUs: (total / calls) * 1000,
    bytesPerCall: gcs === 0 ? bytes / calls : Number.NaN,
    gcs,
    note: note(),
  });
}

const backend = new Backend();
Object.assign(globalThis, {
  requestAnimationFrame: (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 0;
  },
});
const container = new Container();
container.load(
  ...mainThreadModules({
    bundleBaseUrl: "unused",
    disclaimer: "unused",
    engine: await layoutEngine(),
  }),
);
container.rebind(ASSET_FETCHER).toConstantValue(new Fetcher());
container.rebind(SCENE_BACKEND).toConstantValue(backend);
const editor: IEditor = container.get(EDITOR);
await editor.start(
  { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement,
  {
    api: "webgl2",
    pixelRatio: 1,
    look: NO_LOOK,
    tier: null,
  },
);
if (editor.snapshot().status !== "ready") throw new Error("editor did not start");

async function hold(item: string): Promise<void> {
  editor.chooseItem(item);
  while (editor.snapshot().pendingItem !== null) await settle();
  if (editor.snapshot().activeItem !== item) throw new Error(`could not hold ${item}`);
}

function move(x: number, z: number): void {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
}

await hold(ITEM);
while (editor.snapshot().fillGridStuds !== 8) editor.cycleFillGrid();
editor.cycleFillGrid();
editor.cycleFillGrid();
const grid = editor.snapshot().fillGridStuds;
if (grid !== 32) throw new Error(`fill grid ${grid}`);
const fieldReach = grid * STUD_LDU * FIELD - STUD_LDU;
const bandRows = Math.floor(MAX_FILL_TILES / FIELD);
for (let row = 0; row < FIELD; row += bandRows) {
  const lastRow = Math.min(FIELD, row + bandRows);
  move(0, row * TILE);
  editor.dragStart(0, 0);
  move(fieldReach, lastRow * TILE - STUD_LDU);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
}
const built = editor.dump().roadPlacements;
if (built.length !== FIELD * FIELD) {
  throw new Error(`field laid ${built.length} of ${FIELD * FIELD}: ${editor.lastRefusal?.reason}`);
}
let minX = Infinity;
let minZ = Infinity;
for (const p of built) {
  minX = Math.min(minX, p.x);
  minZ = Math.min(minZ, p.z);
}
const centreOf = (column: number, row: number) => ({
  x: minX + column * TILE,
  z: minZ + row * TILE,
});
const half = Math.floor(FIELD / 2);
const mid = centreOf(half, half);

function snapNote(): string {
  const s = editor.snapshot();
  return `snap=${s.snap?.state ?? "none"} overlap=${s.snap?.overlappingCells ?? "-"} refusal=${s.hover?.refusal ? "yes" : "no"}`;
}

const stepHover =
  (x0: number, z0: number, across = 8) =>
  (i: number): void => {
    move(x0 + (i % across) * STUD_LDU, z0 + (Math.floor(i / across) % across) * STUD_LDU);
    pumpFrame();
  };

await time(
  "hover: road plate over the field (rests on placed road)",
  HOVER_CALLS,
  stepHover(mid.x - 80, mid.z - 80),
  snapNote,
);
await time(
  "hover: road plate 1 to 8 studs clear of the field edge",
  HOVER_CALLS,
  stepHover(minX + FIELD * TILE + STUD_LDU, mid.z - 80),
  snapNote,
);

editor.chooseItem(null);
backend.aim(mid.x, mid.z);
editor.toggleSelected(0, 0);
editor.deleteSelection(0);
if (editor.dump().roadPlacements.length !== FIELD * FIELD - 1) throw new Error("hole not cut");
await hold(ITEM);
await time(
  "hover: road plate within a stud of a one-tile hole in the field",
  HOVER_CALLS,
  stepHover(mid.x - STUD_LDU, mid.z - STUD_LDU, 3),
  snapNote,
);
editor.undo(0);
if (editor.dump().roadPlacements.length !== FIELD * FIELD) throw new Error("hole not refilled");

async function fill(
  name: string,
  side: number,
  pressX: number,
  pressZ: number,
  moves: number,
): Promise<void> {
  await hold(ITEM);
  const reach = grid * STUD_LDU * side - STUD_LDU;
  move(pressX, pressZ);
  editor.dragStart(0, 0);
  const flip = (i: number) => {
    const sign = i % 2 === 0 ? 1 : -1;
    move(pressX + sign * reach, pressZ + sign * reach);
    editor.dragMove(0, 0);
  };
  await time(name, moves, flip, () => {
    const d = editor.snapshot().fillDraft;
    return `wanted=${d?.wanted ?? 0} refused=${d?.refused ?? "-"}`;
  });
  editor.cancelGesture();
}

const fieldCorner = { x: minX - TILE / 2 + half * TILE, z: minZ - TILE / 2 + half * TILE };
await fill(
  "fill preview: 4 x 4 road plates inside the field (16 tiles)",
  4,
  fieldCorner.x,
  fieldCorner.z,
  100,
);
await fill(
  "fill preview: 8 x 8 road plates inside the field (64 tiles)",
  8,
  fieldCorner.x,
  fieldCorner.z,
  60,
);
await fill(
  "fill preview: 8 x 8 road plates on empty ground beside the field (64 tiles)",
  8,
  minX - TILE / 2 - 9 * TILE,
  minZ - TILE / 2 + half * TILE,
  60,
);

async function groupMove(
  name: string,
  block: number,
  dxTiles: number,
  calls: number,
): Promise<void> {
  editor.chooseItem(null);
  for (let r = 0; r < block; r++) {
    for (let c = 0; c < block; c++) {
      const at = centreOf(c, r);
      backend.aim(at.x, at.z);
      editor.toggleSelected(0, 0);
    }
  }
  const picked = editor.snapshot().selection;
  const grab = centreOf(0, 0);
  backend.aim(grab.x, grab.z);
  if (editor.selectDragStart(0, 0, false) !== "move")
    throw new Error(`no move gesture (${JSON.stringify(picked).slice(0, 80)})`);
  await time(
    name,
    calls,
    (i) => {
      backend.aim(grab.x + dxTiles * TILE + (i % 8) * 20, grab.z + ((i >> 3) % 4) * 20 + TILE);
      editor.selectDragMove(0, 0);
    },
    () => {
      const gesture = editor.snapshot().gesture;
      const refused = gesture !== null && gesture.kind !== "box" && gesture.refusal !== null;
      return `refusal=${refused ? "yes" : "no"}`;
    },
  );
  editor.cancelGesture();
  editor.chooseItem(null);
  for (let r = 0; r < block; r++) {
    for (let c = 0; c < block; c++) {
      const at = centreOf(c, r);
      backend.aim(at.x, at.z);
      editor.toggleSelected(0, 0);
    }
  }
}

await groupMove("move gesture: 4 x 4 road plates dragged over the field", 4, half, 200);
await groupMove("move gesture: 8 x 8 road plates dragged over the field", 8, half - 4, 60);
await groupMove("move gesture: 4 x 4 road plates dragged onto empty ground", 4, -8, 200);

await hold(SET_ITEM);
const setsZ = minZ - 3 * TILE;
for (let i = 0; i < SETS; i++) {
  move(minX + i * TILE, setsZ);
  editor.click(0, 0, 0);
}
const setParts = editor.dump().placements.x.length - FIELD * FIELD;
if (setParts !== SETS) throw new Error(`placed ${setParts} of ${SETS} ${SET_ITEM}`);

interface Coverage {
  readonly result: ReadonlyArray<{
    readonly functions: ReadonlyArray<{
      readonly functionName: string;
      readonly ranges: ReadonlyArray<{ readonly count: number }>;
    }>;
  }>;
}

interface Gate {
  readonly name: string;
  readonly atZero: boolean;
  readonly callsPerMove: number;
  readonly windows: ReadonlyArray<HeapAllocation>;
}
const gates: Gate[] = [];

const editorMethods: object = Object.getPrototypeOf(editor);
for (const frame of [PER_TILE_CHECK, ...GATED_CHECKS]) {
  if (typeof Reflect.get(editorMethods, frame) !== "function") {
    throw new Error(`the allocation gate watches ${frame}, which the editor no longer has`);
  }
}
function editorSearch() {
  const found: unknown = Reflect.get(editor, "search");
  const check: unknown = typeof found === "object" && found ? Reflect.get(found, SOLVER) : null;
  if (typeof found !== "object" || found === null || typeof check !== "function") {
    throw new Error(
      `the allocation gate replays the editor's search.${SOLVER}, which it no longer has`,
    );
  }
  return { search: found, solver: check };
}
const { search, solver } = editorSearch();
const unreplayedFields = (fields: ReadonlyArray<string>, value: object): ReadonlyArray<string> =>
  Object.keys(value).filter((key) => !fields.includes(key));
const unreplayedChoice = [
  ...unreplayedFields(CHOICE_FIELDS, placementChoice()),
  ...unreplayedFields(OVERLAP_FIELDS, placementChoice().overlap),
];
if (unreplayedChoice.length > 0) {
  throw new Error(
    `the placement solver's choice gained ${unreplayedChoice.join(", ")}, which the allocation gate's replay doesn't write back`,
  );
}

function keepChoice(choice: PlacementChoice, out: number[]): void {
  const { overlap } = choice;
  out.push(
    choice.accepted ? 1 : 0,
    choice.x,
    choice.z,
    choice.yPlates,
    choice.rot,
    choice.votes,
    choice.walked,
    overlap.owner,
    overlap.instance,
    overlap.bottomLdu,
    overlap.topLdu,
    overlap.cellX,
    overlap.cellZ,
    overlap.candidateInstance,
    overlap.candidateBottomLdu,
    overlap.candidateTopLdu,
  );
}

function writeChoice(kept: Float64Array, at: number, choice: PlacementChoice): void {
  const { overlap } = choice;
  choice.accepted = kept[at] === 1;
  choice.x = kept[at + 1] ?? 0;
  choice.z = kept[at + 2] ?? 0;
  choice.yPlates = kept[at + 3] ?? 0;
  choice.rot = kept[at + 4] ?? 0;
  choice.votes = kept[at + 5] ?? 0;
  choice.walked = kept[at + 6] ?? 0;
  overlap.owner = kept[at + 7] ?? 0;
  overlap.instance = kept[at + 8] ?? 0;
  overlap.bottomLdu = kept[at + 9] ?? 0;
  overlap.topLdu = kept[at + 10] ?? 0;
  overlap.cellX = kept[at + 11] ?? 0;
  overlap.cellZ = kept[at + 12] ?? 0;
  overlap.candidateInstance = kept[at + 13] ?? 0;
  overlap.candidateBottomLdu = kept[at + 14] ?? 0;
  overlap.candidateTopLdu = kept[at + 15] ?? 0;
}

function keptArgument(value: unknown): unknown {
  return value instanceof Float64Array ? value.slice() : value;
}

interface RecordedChecks {
  readonly checks: ReadonlyArray<() => void>;
  readonly choices: Float64Array;
}

function recordedChecks(flip: (i: number) => void): RecordedChecks {
  const checks: Array<() => void> = [];
  const choices: number[] = [];
  const method: unknown = Reflect.get(editorMethods, PER_TILE_CHECK);
  if (typeof method !== "function") throw new Error(`the editor no longer has ${PER_TILE_CHECK}`);
  Reflect.set(search, SOLVER, (...args: unknown[]): void => {
    Reflect.apply(solver, search, args);
    keepChoice(args[7] as PlacementChoice, choices);
  });
  Reflect.set(editor, PER_TILE_CHECK, (...args: unknown[]): unknown => {
    const [a, b, c, d, e, f] = args.map(keptArgument);
    checks.push(() => {
      method.call(editor, a, b, c, d, e, f);
    });
    return method.apply(editor, args);
  });
  try {
    for (let i = 0; i < RECORDED_MOVES; i++) flip(i);
  } finally {
    Reflect.deleteProperty(editor, PER_TILE_CHECK);
    Reflect.deleteProperty(search, SOLVER);
  }
  return { checks, choices: Float64Array.from(choices) };
}

function solverCallsIn(run: () => void): number {
  const real: unknown = Reflect.get(search, SOLVER_FRAME);
  if (typeof real !== "function") {
    throw new Error(
      `the allocation gate counts the placement solver's ${SOLVER_FRAME}, which it no longer has`,
    );
  }
  let calls = 0;
  Reflect.set(search, SOLVER_FRAME, (...args: unknown[]): unknown => {
    calls++;
    return Reflect.apply(real, search, args);
  });
  try {
    run();
  } finally {
    Reflect.deleteProperty(search, SOLVER_FRAME);
  }
  return calls;
}

interface ChoiceReplay {
  readonly replay: () => void;
  readonly replayedChoices: () => number;
  readonly solverReplaced: <T>(run: () => T) => T;
}

function choiceReplay({ checks, choices }: RecordedChecks): ChoiceReplay {
  let next = 0;
  const recordedChoice = (
    _model: unknown,
    _volumes: unknown,
    _boxes: unknown,
    _technic: unknown,
    _studs: unknown,
    _pose: unknown,
    _tableYPlates: unknown,
    out: PlacementChoice,
  ): void => {
    writeChoice(choices, next, out);
    next += CHOICE_FLOATS;
  };
  return {
    replay: () => {
      next = 0;
      for (let k = 0; k < checks.length; k++) checks[k]?.();
    },
    replayedChoices: () => next / CHOICE_FLOATS,
    solverReplaced: <T>(run: () => T): T => {
      Reflect.set(search, SOLVER, recordedChoice);
      try {
        return run();
      } finally {
        Reflect.deleteProperty(search, SOLVER);
      }
    },
  };
}

async function calledIn(flip: (i: number) => void): Promise<ReadonlySet<string>> {
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  for (let i = 0; i < COVERAGE_MOVES; i++) flip(i);
  const taken: unknown = await session.post("Profiler.takePreciseCoverage");
  await session.post("Profiler.stopPreciseCoverage");
  session.disconnect();
  const called = new Set<string>();
  for (const script of (taken as Coverage).result) {
    for (const fn of script.functions) {
      if ((fn.ranges[0]?.count ?? 0) > 0) called.add(fn.functionName);
    }
  }
  return called;
}

interface SampledFill {
  readonly name: string;
  readonly item: string;
  readonly side: number;
  readonly pressX: number;
  readonly pressZ: number;
  readonly mustRun: ReadonlyArray<string>;
  readonly atZero: boolean;
}

async function sampledFill({
  name,
  item,
  side,
  pressX,
  pressZ,
  mustRun,
  atZero,
}: SampledFill): Promise<void> {
  await hold(item);
  const reach = grid * STUD_LDU * side - STUD_LDU;
  move(pressX, pressZ);
  editor.dragStart(0, 0);
  const flip = (i: number) => {
    const sign = i % 2 === 0 ? 1 : -1;
    move(pressX + sign * reach, pressZ + sign * reach);
    editor.dragMove(0, 0);
  };
  for (let i = 0; i < GATE_WARMUP; i++) flip(i);
  const recorded = recordedChecks(flip);
  const { replay, replayedChoices, solverReplaced } = choiceReplay(recorded);
  const ran = await calledIn(flip);
  const replayed = await solverReplaced(() => calledIn(replay));
  editor.cancelGesture();
  const missing = [PER_TILE_CHECK, ...GATED_CHECKS, ...mustRun].filter((frame) => !ran.has(frame));
  if (missing.length > 0) {
    throw new Error(`${name}: ${missing.join(", ")} never ran, so the gate wouldn't watch them`);
  }
  const unreplayed = [PER_TILE_CHECK, ...GATED_CHECKS, ...mustRun].filter(
    (frame) => !replayed.has(frame),
  );
  if (unreplayed.length > 0) {
    throw new Error(`${name}: the measured replay never calls ${unreplayed.join(", ")}`);
  }
  const solverCalls = solverReplaced(() => solverCallsIn(replay));
  if (solverCalls > 0) {
    throw new Error(
      `${name}: the measured replay reached the placement solver's ${SOLVER_FRAME} ${solverCalls} times`,
    );
  }
  const recordedChoices = recorded.choices.length / CHOICE_FLOATS;
  if (replayedChoices() !== recordedChoices) {
    throw new Error(
      `${name}: the replay asked the solver ${replayedChoices()} times, but the recorded moves asked it ${recordedChoices} times`,
    );
  }
  const windowCalls = GATE_MOVES / RECORDED_MOVES;
  gates.push({
    name,
    atZero,
    callsPerMove: recorded.checks.length / RECORDED_MOVES,
    windows: solverReplaced(() =>
      allocationWindows(replay, {
        windowCalls,
        warmWindows: Math.ceil(MIN_WARM_CALLS / windowCalls),
        windows: GATE_WINDOWS,
      }),
    ),
  });
}

const emptyGround = { pressX: minX - TILE / 2 - 9 * TILE, pressZ: minZ - TILE / 2 + half * TILE };
await sampledFill({
  name: "fill move: 8 x 8 road plates on empty ground",
  item: ITEM,
  side: 8,
  ...emptyGround,
  mustRun: [],
  atZero: true,
});
await sampledFill({
  name: "fill move: 4 x 4 69958 plates onto the road field, road at another top",
  item: RECESSED_ITEM,
  side: 4,
  pressX: fieldCorner.x,
  pressZ: fieldCorner.z,
  mustRun: ["roadUnder"],
  atZero: true,
});
editor.chooseItem(defaultTrackTool(editor.snapshot().trackTools));
const trackZ = minZ - 12 * TILE;
backend.aim(minX, trackZ);
editor.pointerMove(0, 0);
editor.dragStart(0, 0);
backend.aim(minX + TRACK_PIECES_LDU, trackZ);
editor.pointerMove(0, 0);
editor.dragMove(0, 0);
editor.dragEnd(0, 0, 0);
if ((editor.snapshot().track?.pieces ?? 0) === 0) throw new Error("no track was laid");
await sampledFill({
  name: "fill move: 8 x 8 road plates on empty ground, with track laid",
  item: ITEM,
  side: 8,
  ...emptyGround,
  mustRun: [TRACK_DRAWING, "solidRectsIn"],
  atZero: true,
});
await sampledFill({
  name: "fill move: 4 x 4 7936-1 level crossings, which carry track, on empty ground, with track laid",
  item: CARRIED_TRACK_ITEM,
  side: 4,
  ...emptyGround,
  mustRun: [TRACK_DRAWING, ...HELD_TRACK],
  atZero: false,
});

function allocates(window: HeapAllocation): boolean {
  return window.young !== 0 || window.old !== 0 || window.collections !== 0;
}

observer.disconnect();
process.stdout.write(
  [
    `cpu: ${cpus()[0]?.model ?? "unknown"} x${cpus().length}, node ${process.version}, field ${FIELD} x ${FIELD} = ${FIELD * FIELD} road placements of ${ITEM}, then ${SETS} ${SET_ITEM}`,
    "",
    "| Operation | Calls | Median µs | p95 µs | Mean µs | Young bytes/call (NaN if GC) | GCs | Last state |",
    "|---|---:|---:|---:|---:|---:|---:|---|",
    ...rows.map(
      (r) =>
        `| ${r.name} | ${r.calls} | ${r.medianUs.toFixed(0)} | ${r.p95Us.toFixed(0)} | ${r.meanUs.toFixed(0)} | ${Number.isNaN(r.bytesPerCall) ? "NaN" : Math.round(r.bytesPerCall)} | ${r.gcs} | ${r.note} |`,
    ),
    "",
    `Allocation gate, through @brr/config/allocation: after ${GATE_WARMUP} warm-up moves, each row records every call the editor makes to ${PER_TILE_CHECK} over ${RECORDED_MOVES} fill moves, one each way, with its arguments, and the choice the placement solver (search.${SOLVER}) writes in each. Its measured run replays those calls through the editor's own ${PER_TILE_CHECK} with the solver replaced by its recorded choice, so ${PER_TILE_CHECK}'s own body and everything it calls except the solver count in the windows, ${GATED_CHECKS.join(", ")} among them. The rest of the move outside ${PER_TILE_CHECK} stays out. allocationWindows checks node's flags, pre-warms the replay and confirms it settles, then reads ${GATE_WINDOWS} windows of ${GATE_MOVES} moves each. Every gated window must read exactly 0 young bytes, 0 old bytes and 0 collections. Placeables that carry track check their held track per tile (${HELD_TRACK.join(", ")}), so their row is reported, not gated. Each row fails if precise coverage over ${COVERAGE_MOVES} further moves shows ${[PER_TILE_CHECK, ...GATED_CHECKS].join(", ")} or its own named functions never called, if the replay never calls ${[PER_TILE_CHECK, ...GATED_CHECKS].join(", ")} or the row's named functions, if a replay reaches the solver's ${SOLVER_FRAME}, or if it asks the solver a different number of times than the recorded moves did.`,
    "",
    `| Row | Gated ${PER_TILE_CHECK} calls per move | Window | Young bytes | Old bytes | Collections |`,
    "|---|---:|---:|---:|---:|---:|",
    ...gates.flatMap((g) =>
      g.windows.map(
        (w, i) =>
          `| ${g.name} | ${g.callsPerMove} | ${i + 1} of ${GATE_WINDOWS} | ${w.young} | ${w.old} | ${w.collections}${g.atZero ? " (gate 0)" : " (reported)"} |`,
      ),
    ),
    "",
  ].join("\n"),
);
const allocating = gates.flatMap((g) =>
  g.atZero
    ? g.windows.flatMap((w, i) =>
        allocates(w)
          ? [
              `${g.name}, window ${i + 1}: ${w.young} young, ${w.old} old, ${w.collections} collections`,
            ]
          : [],
      )
    : [],
);
if (allocating.length > 0) {
  throw new Error(
    `the road and track checks allocate in ${allocating.length} gated windows (${allocating.join("; ")}); the gate is 0 bytes and 0 collections in every window`,
  );
}
process.exit(0);
