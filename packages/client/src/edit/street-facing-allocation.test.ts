import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";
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
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, EDITOR_CAMERA, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { MY_MODULAR_SHOP, MY_WALK_THROUGH_SHOP } from "./user-module-files.test-support.ts";

const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);
const PROBE_WARM_BRACKETS = 4000;
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const AIM_LDU = 4000;
const SETTLE_FRAMES = 10_000;
const WINDOW_FRAMES = 4000;
const WARM_ROUNDS = 5;
const CONFIRM_ROUNDS = 5;
const MAX_ROUNDS = 25;
const ORBIT_STEP_PX = 1;
const FRAME_TICK_MS = 16;
const HALF_TURN_ORBIT_PX = 628;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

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
  aim(x: number, z: number): void {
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

interface Generations {
  readonly young: number;
  readonly old: number;
}

interface WindowReading extends Generations {
  readonly collections: number;
}

function apart(shop: WindowReading, twin: WindowReading): WindowReading {
  return {
    young: shop.young - twin.young,
    old: shop.old - twin.old,
    collections: shop.collections + twin.collections,
  };
}

function nothingApart({ young, old, collections }: WindowReading): boolean {
  return young === 0 && old === 0 && collections === 0;
}

function noQuietRun(rounds: ReadonlyArray<WindowReading>): Error {
  const listed = rounds.map(
    ({ young, old, collections }, round) => `${round}: ${young}/${old}/${collections}`,
  );
  return new Error(
    `ran ${rounds.length} rounds of ${WINDOW_FRAMES} frames without ${CONFIRM_ROUNDS} quiet in a row after ${WARM_ROUNDS} warm-up rounds; the shop minus its twin, young/old/collections, by round: ${listed.join(", ")}`,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(performance, "now");
});

function minorCollectionOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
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

function allocatedBy(run: () => void): WindowReading {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  run();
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

function nothingElse(): void {}

function macrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function startEditor() {
  let scheduled: FrameRequestCallback | null = null;
  let tickMs = 0;
  Object.defineProperty(performance, "now", { configurable: true, value: () => tickMs });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 1;
  });
  const backend = new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
  container.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const step = (): void => {
    const callback = scheduled;
    if (!callback) throw new Error("no frame is scheduled");
    tickMs += FRAME_TICK_MS;
    callback(tickMs);
  };
  return { editor, backend, camera: container.get(EDITOR_CAMERA), step };
}

async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

it("re-reads a held modular's street facing on every frame as the view orbits, building nothing in either generation beyond what its twin with no street side builds, in back-to-back windows that leave no frame unread once each is held and settled, and turns it over a half-turn orbit: a user's shop against its twin, a 1 px orbit before every frame through the frame loop's own step on a whole-number clock the test owns, with inlining off", async () => {
  const minorCollection = minorCollectionOrThrow();
  const { editor, backend, camera, step } = await startEditor();
  const shop = await imported(editor, "my-modular-shop.ldr", MY_MODULAR_SHOP);
  const twin = await imported(editor, "my-walk-through-shop.ldr", MY_WALK_THROUGH_SHOP);
  const sides = () => editor.snapshot().hover?.streetFacing?.sides ?? null;
  let sign = 1;
  const orbitingFrames = (frames: number): void => {
    for (let frame = 0; frame < frames; frame++) {
      camera.orbit(sign * ORBIT_STEP_PX, 0);
      sign = -sign;
      step();
    }
  };
  const held = async (item: string): Promise<void> => {
    await chosen(editor, item);
    backend.aim(AIM_LDU, AIM_LDU);
    editor.pointerMove(0, 0);
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      const placement = editor.snapshot().hover?.placement;
      if (placement?.settled && placement.turnSettled) return;
      step();
      await macrotask();
    }
    throw new Error(`the hover holding ${item} is still unsettled after ${SETTLE_FRAMES} frames`);
  };
  for (let bracket = 0; bracket < PROBE_WARM_BRACKETS; bracket += 2) {
    allocatedBy(nothing);
    allocatedBy(nothingElse);
  }
  const oneWindow = (): void => orbitingFrames(WINDOW_FRAMES);
  const nextWindow = async (): Promise<WindowReading> => {
    await macrotask();
    minorCollection();
    return allocatedBy(oneWindow);
  };
  await held(twin);
  const twinWindows: WindowReading[] = [];
  for (let round = 0; round < MAX_ROUNDS; round++) twinWindows.push(await nextWindow());
  await held(shop);
  const rounds: WindowReading[] = [];
  let confirming = 0;
  for (const twinWindow of twinWindows) {
    const shopApart = apart(await nextWindow(), twinWindow);
    rounds.push(shopApart);
    if (rounds.length > WARM_ROUNDS) confirming = nothingApart(shopApart) ? confirming + 1 : 0;
    if (confirming === CONFIRM_ROUNDS) break;
  }
  if (confirming < CONFIRM_ROUNDS) throw noQuietRun(rounds);
  const shopApartFromTwin = rounds.slice(-CONFIRM_ROUNDS);
  await held(twin);
  const twinFacing = sides();
  await held(shop);
  const before = sides();
  for (let frame = 0; frame < HALF_TURN_ORBIT_PX; frame++) {
    camera.orbit(ORBIT_STEP_PX, 0);
    step();
  }

  expect({ shopApartFromTwin, twinFacing, before, orbited: sides() }).toEqual({
    shopApartFromTwin: Array.from({ length: CONFIRM_ROUNDS }, () => ({
      young: 0,
      old: 0,
      collections: 0,
    })),
    twinFacing: null,
    before: ["right"],
    orbited: ["left"],
  });
}, 240_000);
