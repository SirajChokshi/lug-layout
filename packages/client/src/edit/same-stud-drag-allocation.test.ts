import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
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
import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { PlacementHover } from "./placement-hover.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_FRAMES = 10_000;
const BASEPLATE = "ldraw:3811@2";
const MY_MODULE_FILE = "my-module.ldr";
const TABLE_QUARTERS = [
  [-320, -320],
  [320, -320],
  [-320, 320],
  [320, 320],
] as const;
const MODULE_AWAY_X = 2560;
const JITTER_X_LDU = [0, 3, 6, 3, 0, -3, -6, -3];
const JITTER_Z_LDU = [6, 3, 0, -3, -6, -3, 0, 3];
const RESTING_POINTER_NDC = 0.2;
const NDC_PER_JITTER_LDU = 0.001;
const JITTER_NDC_X = JITTER_X_LDU.map((ldu) => RESTING_POINTER_NDC + ldu * NDC_PER_JITTER_LDU);
const JITTER_NDC_Y = JITTER_Z_LDU.map((ldu) => RESTING_POINTER_NDC - ldu * NDC_PER_JITTER_LDU);
const SAME_STUD_WINDOW_MOVES = 4000;
const QUIET_WINDOWS_IN_A_ROW = 20;
const MAX_WINDOWS = 400;
const MEASURING_BUDGET_MS = 60_000;
const WINDOW_WARM_CALLS = 4000;
const BRACKET_WARM_CALLS = 10_000;
const MEASURING_FLAGS = ["--expose-gc", "--no-turbo-inlining", "--no-maglev-inlining"];
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);

interface Generations {
  readonly young: number;
  readonly old: number;
}

interface WindowBytes extends Generations {
  readonly collections: number;
}

type MovesWindow = (moves: number) => void;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class AimedBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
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
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setGround(): void {}
  setPlanOverlays(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setNoteShapes(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(_ndcX: number, _ndcY: number, out: Float64Array): void {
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
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  forceTier(): void {}
  setFarModel(): void {}
}

async function startEditor() {
  const backend = new AimedBackend();
  let scheduled: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 1;
  });
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const frame = async (): Promise<void> => {
    const callback = scheduled;
    if (!callback) throw new Error("no frame is scheduled");
    scheduled = null;
    callback(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { editor, backend, frame };
}

function myModuleOnItsOwnBaseplate(): Uint8Array {
  return new TextEncoder().encode(
    [
      "0 My module on its own baseplate",
      `0 Name: ${MY_MODULE_FILE}`,
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
      "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
  );
}

async function importUserFile(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function place(editor: IEditor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

async function settledGesture(editor: IEditor, frame: () => Promise<void>) {
  for (let frames = 0; ; frames++) {
    const gesture = editor.snapshot().gesture;
    const placement =
      gesture?.kind === "move" || gesture?.kind === "paste" ? gesture.placement : null;
    if (!unsettled(placement)) return gesture;
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the held group is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
}

type DragTarget = Pick<IEditor, "selectDragMove">;
const NO_EDITOR: DragTarget = { selectDragMove: () => {} };

function sameStudMoves(backend: AimedBackend, target: DragTarget): MovesWindow {
  let step = 0;
  return (moves) => {
    for (let move = 0; move < moves; move++, step++) {
      const jitter = step % JITTER_X_LDU.length;
      backend.aim(JITTER_X_LDU[jitter] ?? 0, JITTER_Z_LDU[jitter] ?? 0);
      target.selectDragMove(JITTER_NDC_X[jitter] ?? 0, JITTER_NDC_Y[jitter] ?? 0);
    }
  };
}

function minorCollectionOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(`run the allocation tests with ${missing.join(" and ")}`);
  }
  return () => collect({ type: "minor" });
}

function liveGenerations(): Generations {
  let young = 0;
  let old = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_SPACES.has(space.space_name)) young += space.space_used_size;
    else if (OLD_SPACES.has(space.space_name)) old += space.space_used_size;
  }
  return { young, old };
}

function generationsAt(spaces: ReadonlyArray<HeapSpaceStatistics>): Generations {
  let young = 0;
  let old = 0;
  for (const space of spaces) {
    if (YOUNG_SPACES.has(space.spaceName)) young += space.spaceUsedSize;
    else if (OLD_SPACES.has(space.spaceName)) old += space.spaceUsedSize;
  }
  return { young, old };
}

function allocatedBy(window: MovesWindow, moves: number): WindowBytes {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  window(moves);
  const after = liveGenerations();
  const { statistics } = profiler.stop();
  let young = 0;
  let old = 0;
  let segmentStart = before;
  for (const collection of statistics) {
    const atCollection = generationsAt(collection.beforeGC.heapSpaceStatistics);
    young += atCollection.young - segmentStart.young;
    old += atCollection.old - segmentStart.old;
    segmentStart = generationsAt(collection.afterGC.heapSpaceStatistics);
  }
  return {
    young: young + after.young - segmentStart.young,
    old: old + after.old - segmentStart.old,
    collections: statistics.length,
  };
}

function nothing(): void {}

function settlesToPointerOnlyProbe(
  drag: MovesWindow,
  pointerOnly: MovesWindow,
  minorCollection: () => void,
): boolean {
  const readings: string[] = [];
  const startedMs = performance.now();
  let quietInARow = 0;
  for (
    let window = 0;
    window < MAX_WINDOWS && performance.now() - startedMs < MEASURING_BUDGET_MS;
    window++
  ) {
    minorCollection();
    const dragged = allocatedBy(drag, SAME_STUD_WINDOW_MOVES);
    minorCollection();
    const probe = allocatedBy(pointerOnly, SAME_STUD_WINDOW_MOVES);
    const quiet =
      dragged.collections === 0 &&
      probe.collections === 0 &&
      dragged.young === probe.young &&
      dragged.old === probe.old;
    readings.push(
      `${dragged.young - probe.young}/${dragged.old - probe.old}/${dragged.collections}+${probe.collections}`,
    );
    quietInARow = quiet ? quietInARow + 1 : 0;
    if (quietInARow === QUIET_WINDOWS_IN_A_ROW) return true;
  }
  throw new Error(
    `the drag never read ${QUIET_WINDOWS_IN_A_ROW} windows in a row of exactly the pointer-only probe's young and old bytes with no collections, within ${readings.length} windows of ${SAME_STUD_WINDOW_MOVES} moves (at most ${MAX_WINDOWS} windows or ${MEASURING_BUDGET_MS} ms); young bytes/old bytes beyond the probe and the drag+probe collections, window by window: ${readings.join(", ")}`,
  );
}

it("a drag of my own module across a field of plates, its plates lifted, allocates nothing on moves that keep it on the same stud: its windows settle to exactly the pointer-only probe's young and old bytes, with no collections, 20 windows in a row", async () => {
  const minorCollection = minorCollectionOrThrow();
  const { editor, backend, frame } = await startEditor();
  for (const [x, z] of TABLE_QUARTERS) await place(editor, backend, BASEPLATE, x, z);
  const module = await importUserFile(editor, MY_MODULE_FILE, myModuleOnItsOwnBaseplate());
  await place(editor, backend, module, MODULE_AWAY_X, 0);
  editor.chooseItem(null);
  backend.aim(MODULE_AWAY_X, 0);
  editor.click(0, 0, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(0, 0);
  editor.selectDragMove(0, 0);
  await settledGesture(editor, frame);
  const drag = sameStudMoves(backend, editor);
  const pointerOnly = sameStudMoves(backend, NO_EDITOR);
  for (let bracket = 0; bracket < BRACKET_WARM_CALLS; bracket++) allocatedBy(nothing, 0);
  for (let call = 0; call < WINDOW_WARM_CALLS; call++) {
    drag(1);
    pointerOnly(1);
  }
  const settled = settlesToPointerOnlyProbe(drag, pointerOnly, minorCollection);
  const gesture = editor.snapshot().gesture;
  const held = gesture?.kind === "move" ? gesture.placement : null;
  editor.cancelGesture();

  expect({ settled, pose: held?.pose, lifts: held?.lifts.length }).toEqual({
    settled: true,
    pose: { x: 0, z: 0, yPlates: 0, rot: 0 },
    lifts: 4,
  });
}, 120_000);
