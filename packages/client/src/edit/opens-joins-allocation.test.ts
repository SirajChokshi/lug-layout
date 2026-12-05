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
import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const TRACK_ITEM = trackToolId("ldraw:74746");
const STRAIGHT_LDU = 320;
const STUD = 20;
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const DRAG_STEP_LDU = 40;
const WARMUP_CALLS = 20_000;
const WINDOW_CALLS = 10_000;
const WINDOWS = 5;
const YOUNG_GENERATION: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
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

function youngUsed(spaces: ReadonlyArray<HeapSpaceStatistics>): number {
  let bytes = 0;
  for (const space of spaces) {
    if (YOUNG_GENERATION.has(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function youngBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_GENERATION.has(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function youngAllocatedBy(run: () => void): number {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngBytes();
  run();
  const after = youngBytes();
  const collections: GCProfilerResult["statistics"] = profiler.stop().statistics;
  let bytes = 0;
  let segmentStart = before;
  for (const collection of collections) {
    bytes += youngUsed(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = youngUsed(collection.afterGC.heapSpaceStatistics);
  }
  return bytes + after - segmentStart;
}

function medianBytesPerCall(call: () => void, collect: () => void): number {
  for (let i = 0; i < WARMUP_CALLS; i++) call();
  const perCall: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    collect();
    const bytes = youngAllocatedBy(() => {
      for (let i = 0; i < WINDOW_CALLS; i++) call();
    });
    perCall.push(Math.round(bytes / WINDOW_CALLS));
  }
  return perCall.toSorted((a, b) => a - b)[Math.floor(WINDOWS / 2)] ?? Number.NaN;
}

it("counts the joins a held user's own track model and a laid piece would open, with inlining off, allocating nothing per count", async () => {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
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

  const bytesPerCall = medianBytesPerCall(() => {
    opens = editor["opensJoins"](held, placement);
  }, collect);

  expect({ models: held.models.length, pieces: held.pieces.length, opens, bytesPerCall }).toEqual({
    models: 1,
    pieces: 1,
    opens: 2,
    bytesPerCall: 0,
  });
}, 120_000);
