import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  RAY_NDC_X,
  RAY_NDC_Y,
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const MEASURING_FLAGS: ReadonlyArray<string> = [
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
];
const TRACK_ITEM = trackToolId("ldraw:74746");
const STRAIGHT_LDU = 320;
const STUD = 20;
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const DRAG_STEP_LDU = 40;
const TURBOFAN_TIER_UP_CALLS = 3_000;
const SINGLE_CALL_WARMUPS = 2 * TURBOFAN_TIER_UP_CALLS;
const WINDOW_CALLS = 10_000;
const WARMUP_WINDOWS = 3;
const PROBE_WARMUPS = 2 * TURBOFAN_TIER_UP_CALLS;
const WINDOWS = 5;
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const UNCOUNTED_SPACES: ReadonlySet<string> = new Set(["read_only_space"]);
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";

type Ground = readonly [number, number];
type Window = (calls: number) => void;
type Collect = NonNullable<typeof globalThis.gc>;

interface Generations {
  readonly young: number;
  readonly old: number;
}

interface HeapAllocation extends Generations {
  readonly collections: number;
}

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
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
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setNoteShapes(): void {}
  projectToNdc(): void {}
  aim([x, z]: Ground): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    out[0] = this.aimX + ndcX * NDC_SPAN_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(ndc[RAY_NDC_X] ?? 0, ndc[RAY_NDC_Y] ?? 0, out);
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

afterEach(() => {
  vi.unstubAllGlobals();
});

async function startEditor() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { editor, backend };
}

function usersRun(name: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "",
    ].join("\n"),
  );
}

async function importAndPlace(editor: Editor, backend: AimedBackend, name: string): Promise<void> {
  expect(await editor.importModelFile({ name, bytes: usersRun(name) })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  await chosen(editor, item);
  backend.aim([0, 0]);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function drawTrack(editor: Editor, backend: AimedBackend, from: Ground, to: Ground): void {
  editor.chooseItem(TRACK_ITEM);
  backend.aim(from);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  const steps = Math.ceil(Math.abs(to[0] - from[0]) / DRAG_STEP_LDU);
  for (let step = 1; step <= steps; step++) {
    backend.aim([from[0] + ((to[0] - from[0]) * step) / steps, from[1]]);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

function boxSelect(editor: Editor, backend: AimedBackend, corner: Ground, opposite: Ground): void {
  editor.chooseItem(null);
  backend.aim([0, 0]);
  editor.selectDragStart(corner[0] / NDC_SPAN_LDU, -corner[1] / NDC_SPAN_LDU, false);
  editor.selectDragMove(opposite[0] / NDC_SPAN_LDU, -opposite[1] / NDC_SPAN_LDU);
  editor.selectDragEnd(opposite[0] / NDC_SPAN_LDU, -opposite[1] / NDC_SPAN_LDU, 0);
}

function requireMeasuringFlags(): Collect {
  const missing = [
    ...(globalThis.gc ? [] : ["--expose-gc"]),
    ...MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag)),
  ];
  const collect = globalThis.gc;
  if (!collect || missing.length > 0) {
    throw new Error(`run the allocation tests with ${missing.join(" and ")}`);
  }
  return collect;
}

function generationsAt(spaces: ReadonlyArray<HeapSpaceStatistics>): Generations {
  let young = 0;
  let old = 0;
  for (const space of spaces) {
    if (YOUNG_SPACES.has(space.spaceName)) young += space.spaceUsedSize;
    else if (!UNCOUNTED_SPACES.has(space.spaceName)) old += space.spaceUsedSize;
  }
  return { young, old };
}

function liveGenerations(): Generations {
  let young = 0;
  let old = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_SPACES.has(space.space_name)) young += space.space_used_size;
    else if (!UNCOUNTED_SPACES.has(space.space_name)) old += space.space_used_size;
  }
  return { young, old };
}

function allocatedBy(window: Window, calls: number): HeapAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  window(calls);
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

function windowOf(call: () => void): Window {
  return (calls) => {
    for (let i = 0; i < calls; i++) call();
  };
}

function warmedWindow(call: () => void): Window {
  const window = windowOf(call);
  for (let i = 0; i < SINGLE_CALL_WARMUPS; i++) window(1);
  for (let i = 0; i < WARMUP_WINDOWS; i++) window(WINDOW_CALLS);
  for (let i = 0; i < PROBE_WARMUPS; i++) allocatedBy(window, 0);
  return window;
}

function netOfEmptyBracket(window: Window, collect: Collect): HeapAllocation {
  collect({ type: "minor" });
  const empty = allocatedBy(window, 0);
  const measured = allocatedBy(window, WINDOW_CALLS);
  return {
    young: measured.young - empty.young,
    old: measured.old - empty.old,
    collections: measured.collections - empty.collections,
  };
}

function allocationWindows(call: () => void): ReadonlyArray<HeapAllocation> {
  const collect = requireMeasuringFlags();
  const window = warmedWindow(call);
  collect();
  return Array.from({ length: WINDOWS }, () => netOfEmptyBracket(window, collect));
}

it("counts the joins a held user's own track model and a laid piece would open, with inlining off, allocating nothing young or old and collecting nothing in any window of counts", async () => {
  requireMeasuringFlags();
  const { editor, backend } = await startEditor();
  await importAndPlace(editor, backend, "my-9v-run.ldr");
  drawTrack(editor, backend, [STRAIGHT_LDU, 0], [3 * STRAIGHT_LDU, 0]);
  drawTrack(editor, backend, [-STRAIGHT_LDU, 0], [-3 * STRAIGHT_LDU, 0]);
  boxSelect(
    editor,
    backend,
    [-STRAIGHT_LDU - STUD, -5 * STUD],
    [2 * STRAIGHT_LDU + STUD, 5 * STUD],
  );
  backend.aim([0, 0]);
  editor.selectDragStart(0, 0, false);
  backend.aim([0, 16 * STUD]);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const held = editor["gesture"];
  if (held?.kind !== "move" || !held.placement) throw new Error("the selection isn't held");
  const placement = held.placement;
  let opens = 0;

  const windows = allocationWindows(() => {
    opens = editor["opensJoins"](held, placement);
  });

  expect({ models: held.models.length, pieces: held.pieces.length, opens, windows }).toEqual({
    models: 1,
    pieces: 1,
    opens: 2,
    windows: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  });
}, 120_000);
