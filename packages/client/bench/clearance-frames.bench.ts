import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { STUD_LDU, ZETA16_ORDER } from "@brr/math";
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
import { performance } from "node:perf_hooks";
import { mainThreadModules } from "../src/client.module.ts";
import { EDITOR, ENGINE_MODULE_SOURCES, MODEL_IMPORTER } from "../src/tokens.ts";
import { InThreadModelImporter } from "../src/import/in-thread-importer.test-support.ts";
import { trackToolId } from "../src/edit/track-edit-session.ts";
import type { IEditor } from "../src/edit/editor.ts";
import { layoutEngine } from "../src/layout/layout-module.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const layoutModule = new URL("../../../engine-wasm/dist/brick-layout.wasm", import.meta.url);
const TRACK_ITEM = trackToolId("ldraw:74746");
const CABOOSE = "omr:10014-1";
const POST_FILE = "my-post.ldr";
const POST_BRICKS = 8;
const POST_X_LDU = 860;
const POST_Z_LDU = 340;
const RAY_HEIGHT_LDU = 10_000;
const HALF_STRAIGHT_LDU = 400;
const DRAG_STEPS = 8;
const BRICK_LDU = 24;
const WARMUP_ROUNDS = Number(process.env["WARMUP_ROUNDS"] ?? 3000);
const GATE_ROUNDS = 30;
const GATE_WINDOWS = 3;
const SAMPLING_BYTES = 64;
const FRAME_LIMIT = 20_000;
const SETTLE_MS = 20;
const SETTLE_EVERY_FRAMES = 100;
const CLOCK_CALLS_PER_MS = 64;
const GATED_ENTRIES: ReadonlyArray<string> = [
  "clearanceFrame",
  "envelopeFrame",
  "publishTrainClearance",
];
const ANNOUNCED = "announceTrainClearance";
const MUST_RUN: ReadonlyArray<string> = [
  ...GATED_ENTRIES,
  "queueTrainClearance",
  "recordVerdict",
  "writeObstacleBoxes",
  "startCheck",
  "continueCheck",
  "envelopeCheckStart",
  "envelopeCheckResume",
];
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

const MEASURING_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
];

const missingFlags = MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag));
if (missingFlags.length > 0) {
  throw new Error(
    `the clearance bench needs ${missingFlags.join(" and ")}; run it with pnpm bench:clearance`,
  );
}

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
      look: NO_LOOK,
      shadows: false,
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
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  setShadows(): void {}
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

interface ProfileNode {
  readonly id: number;
  readonly callFrame: { readonly functionName: string };
  readonly children: ReadonlyArray<ProfileNode>;
}

interface HeapSample {
  readonly size: number;
  readonly nodeId: number;
}

interface Coverage {
  readonly result: ReadonlyArray<{
    readonly functions: ReadonlyArray<{
      readonly functionName: string;
      readonly ranges: ReadonlyArray<{ readonly count: number }>;
    }>;
  }>;
}

type Charge = "outside" | "gated" | "announced";

function chargeOf(parent: Charge, name: string): Charge {
  if (parent === "announced" || name === ANNOUNCED) return "announced";
  if (parent === "gated" || GATED_ENTRIES.includes(name)) return "gated";
  return "outside";
}

function charges(node: ProfileNode, parent: Charge, out: Map<number, Charge>): void {
  const here = chargeOf(parent, node.callFrame.functionName);
  out.set(node.id, here);
  for (const child of node.children) charges(child, here, out);
}

let scheduled: FrameRequestCallback | null = null;
const realNow = performance.now.bind(performance);
const clock = { startMs: 0, calls: 0 };

function wholeMillisecondNow(): number {
  clock.calls++;
  return clock.startMs + ((clock.calls / CLOCK_CALLS_PER_MS) | 0);
}

Object.assign(globalThis, {
  requestAnimationFrame: (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 0;
  },
});

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

const backend = new Backend();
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
container
  .rebind(MODEL_IMPORTER)
  .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
const layoutBytes = await readFile(layoutModule);
container.rebind(ENGINE_MODULE_SOURCES).toConstantValue({
  layout: {
    bytes: new Uint8Array(
      layoutBytes.buffer.slice(
        layoutBytes.byteOffset,
        layoutBytes.byteOffset + layoutBytes.byteLength,
      ),
    ),
  },
  compiler: null,
  sim: null,
});
const editor: IEditor = container.get(EDITOR);
await editor.start(
  { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement,
  { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null },
);
if (editor.snapshot().status !== "ready") throw new Error("editor did not start");
while (editor.snapshot().engine.layout.state === "loading") await settle();
if (editor.snapshot().engine.layout.state !== "loaded") {
  throw new Error(`the layout module is ${editor.snapshot().engine.layout.state}`);
}

function pumpFrame(): void {
  const callback = scheduled;
  scheduled = null;
  callback?.(0);
}

function move(x: number, z: number): void {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
}

async function hold(item: string): Promise<void> {
  editor.chooseItem(item);
  while (editor.snapshot().pendingItem !== null) await settle();
  if (editor.snapshot().activeItem !== item) throw new Error(`could not hold ${item}`);
}

async function tryPlacing(item: string, x: number, z: number): Promise<boolean> {
  await hold(item);
  const before = editor.snapshot().placements + editor.snapshot().trains.length;
  move(x, z);
  editor.click(0, 0, 0);
  while (editor.snapshot().queuedPlacement !== null) await settle();
  return editor.snapshot().placements + editor.snapshot().trains.length > before;
}

async function placeAt(item: string, x: number, z: number): Promise<void> {
  if (!(await tryPlacing(item, x, z))) {
    throw new Error(`${item} wasn't placed: ${editor.lastRefusal?.reason ?? "no reason"}`);
  }
}

async function checked(): Promise<number> {
  for (let frames = 1; frames <= FRAME_LIMIT; frames++) {
    pumpFrame();
    const clearance = editor.snapshot().trainClearance;
    if (clearance.state === "ready" && !clearance.checking) return frames;
    await Promise.resolve();
    if (frames % SETTLE_EVERY_FRAMES === 0) await settle();
  }
  throw new Error(
    `the trains were still being checked after ${FRAME_LIMIT} frames: ${JSON.stringify(editor.snapshot().trainClearance)}`,
  );
}

function post(): Uint8Array {
  const column: string[] = [];
  for (let k = 0; k < POST_BRICKS; k++) {
    column.push(`1 4 0 ${-BRICK_LDU * k} 0 1 0 0 0 1 0 0 0 1 3005.dat`);
  }
  return new TextEncoder().encode(
    [`0 ${POST_FILE}`, `0 Name: ${POST_FILE}`, "0 Author: A Builder", ...column, ""].join("\n"),
  );
}

function onLattice(ldu: number): number {
  return Math.round(ldu / STUD_LDU) * STUD_LDU;
}

function drag(fromX: number, fromZ: number, toX: number, toZ: number): void {
  move(fromX, fromZ);
  if (!editor.dragStart(0, 0)) throw new Error("the track tool didn't start a drag");
  for (let step = 1; step <= DRAG_STEPS; step++) {
    const t = step / DRAG_STEPS;
    move(fromX + (toX - fromX) * t, fromZ + (toZ - fromZ) * t);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

editor.chooseItem(TRACK_ITEM);
drag(-HALF_STRAIGHT_LDU, 0, HALF_STRAIGHT_LDU, 0);
const ends = editor.dump().trackEnds;
const east = ends.find((end) => end.heading === 0);
const west = ends.find((end) => end.heading === ZETA16_ORDER / 2);
if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
drag(onLattice(east.xLdu), onLattice(east.zLdu), onLattice(west.xLdu), onLattice(west.zLdu));
if (editor.dump().trackEnds.length !== 0) throw new Error("the oval didn't close");
await placeAt(CABOOSE, -8 * STUD_LDU, 0);
if (!(await editor.importModelFile({ name: POST_FILE, bytes: post() }))) {
  throw new Error(`${POST_FILE} didn't import`);
}
while (editor.snapshot().studChecks > 0) await settle();
const postItem = editor.snapshot().modelImport?.item;
if (!postItem) throw new Error(`${POST_FILE} offers no item`);
await placeAt(postItem, POST_X_LDU, POST_Z_LDU);
editor.chooseItem(null);
await checked();
backend.aim(POST_X_LDU, POST_Z_LDU);
editor.toggleSelected(0, 0);
if (editor.snapshot().selection?.primary.kind !== "model") {
  throw new Error("the post inside the curve isn't selected");
}

let frames = 0;
let dirties = 0;
async function round(): Promise<void> {
  for (const step of [STUD_LDU, -STUD_LDU]) {
    editor.moveSelectionBy(step, 0, 0);
    dirties++;
    frames += await checked();
  }
}

clock.startMs = Math.ceil(realNow()) | 0;
Object.defineProperty(performance, "now", {
  configurable: true,
  writable: true,
  value: wholeMillisecondNow,
});
for (let i = 0; i < WARMUP_ROUNDS; i++) await round();
if (editor.snapshot().trainClearance.blocked.length > 0) {
  throw new Error("the nudged post is in the way of the train; the gate needs it clear");
}

interface Window {
  readonly gated: number;
  readonly where: ReadonlyArray<readonly [string, number]>;
  readonly announced: number;
  readonly frames: number;
  readonly dirties: number;
}

async function sampledWindow(): Promise<Window> {
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: SAMPLING_BYTES,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  frames = 0;
  dirties = 0;
  for (let i = 0; i < GATE_ROUNDS; i++) await round();
  const heap: unknown = await session.post("HeapProfiler.stopSampling");
  session.disconnect();
  const { profile } = heap as {
    readonly profile: { readonly head: ProfileNode; readonly samples: ReadonlyArray<HeapSample> };
  };
  const charged = new Map<number, Charge>();
  charges(profile.head, "outside", charged);
  const paths = new Map<number, string>();
  const name = (node: ProfileNode, parent: string) => {
    const here =
      parent === "" ? node.callFrame.functionName : `${parent} > ${node.callFrame.functionName}`;
    paths.set(node.id, here);
    for (const child of node.children) name(child, here);
  };
  name(profile.head, "");
  const byPath = new Map<string, number>();
  const bytes: Record<Charge, number> = { outside: 0, gated: 0, announced: 0 };
  for (const sample of profile.samples) {
    const charge = charged.get(sample.nodeId) ?? "outside";
    bytes[charge] += sample.size;
    if (charge === "gated") {
      const path = (paths.get(sample.nodeId) ?? "").split(" > ").slice(-4).join(" > ");
      byPath.set(path, (byPath.get(path) ?? 0) + sample.size);
    }
  }
  const where = [...byPath].toSorted((a, b) => b[1] - a[1]).slice(0, 8);
  return { gated: bytes.gated, where, announced: bytes.announced, frames, dirties };
}

async function calledIn(): Promise<ReadonlySet<string>> {
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  await round();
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

const windows: Window[] = [];
for (let window = 0; window < GATE_WINDOWS; window++) windows.push(await sampledWindow());
const ran = await calledIn();
const missing = MUST_RUN.filter((name) => !ran.has(name));
if (missing.length > 0) {
  throw new Error(`${missing.join(", ")} never ran, so the gate wouldn't watch them`);
}
process.stdout.write(
  [
    "| Window | Dirties | Frames | Clearance bytes | Clearance bytes per frame | Clearance bytes per dirty | Announced bytes per dirty |",
    "|---|---|---|---|---|---|---|",
    ...windows.map(
      (sampled, index) =>
        `| ${index + 1} of ${GATE_WINDOWS} | ${sampled.dirties} | ${sampled.frames} | ${sampled.gated} | ${(sampled.gated / sampled.frames).toFixed(1)} | ${(sampled.gated / sampled.dirties).toFixed(1)} | ${(sampled.announced / sampled.dirties).toFixed(0)} |`,
    ),
    "",
    "Clearance bytes: everything allocated under clearanceFrame, envelopeFrame and publishTrainClearance, sampled every 64 bytes by V8's heap profiler, except announceTrainClearance, which hands Plan rules and the editor snapshot a new view only when what they show changes (here twice a dirty: checking, then checked). Every window must read 0.",
    "",
  ].join("\n"),
);
const allocating = windows.filter((sampled) => sampled.gated > 0);
for (const [index, sampled] of windows.entries()) {
  for (const [path, size] of sampled.where) {
    process.stdout.write(`window ${index + 1}: ${size} bytes in ${path}\n`);
  }
}
if (allocating.length > 0) {
  throw new Error(
    `clearance frames allocate in ${allocating.length} of ${GATE_WINDOWS} windows (${allocating.map((sampled) => sampled.gated).join(", ")} bytes); the gate is 0 bytes in every window`,
  );
}
process.exit(0);
