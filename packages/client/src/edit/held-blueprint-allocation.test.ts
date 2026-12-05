import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { zeta16, zeta16ToStuds } from "@brr/math";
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
import type { TrackBlueprint } from "./track-drawing.ts";
import { TrackEditSession, blueprintId } from "./track-edit-session.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const NINE_VOLT = "ldraw:74746";
const STUD = 20;
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const TABLE_ACROSS = 8;
const TABLE_DEEP = 6;
const BASEPLATE_PITCH_LDU = 640;
const HALF_TURN = 8;
const FREE_SWEEP_STUDS = 10;
const CROSSOVER_SWEEP_STUDS = 160;
const CROSSOVER_SWEEP_STEP_STUDS = 4;
const MIN_SNAPS = 2;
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

function usersTable(name: string): Uint8Array {
  const plates: string[] = [];
  for (let across = 0; across < TABLE_ACROSS; across++) {
    for (let deep = 0; deep < TABLE_DEEP; deep++) {
      const x = (across - (TABLE_ACROSS - 1) / 2) * BASEPLATE_PITCH_LDU;
      const z = (deep - (TABLE_DEEP - 1) / 2) * BASEPLATE_PITCH_LDU;
      plates.push(`1 2 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 3811.dat`);
    }
  }
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...plates,
      "",
    ].join("\n"),
  );
}

async function onUsersTable() {
  const { editor, backend } = await startEditor();
  const name = "my-big-table.ldr";
  expect(await editor.importModelFile({ name, bytes: usersTable(name) })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  await chosen(editor, item);
  backend.aim([0, 0]);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await vi.waitFor(() => {
    expect(editor.dump().studChecks).toBe(0);
    expect(editor.snapshot().track?.unsupported).not.toBeNull();
  });
  const session = editor["tracks"];
  if (!(session instanceof TrackEditSession))
    throw new Error("the track session isn't the real one");
  const track = session["trackWorld"].drawing();
  if (!track) throw new Error("there is no track drawing");
  return { editor, backend, session, track };
}

function lay(editor: Editor, backend: AimedBackend, blueprint: TrackBlueprint, at: Ground): void {
  editor.chooseItem(blueprintId(blueprint, NINE_VOLT));
  backend.aim(at);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function heldSample(session: TrackEditSession) {
  const held = session["held"];
  const snap = held?.snap;
  const aim = held?.aim;
  if (!held || !snap || !aim) throw new Error("no blueprint is held at a snap");
  return { held, snap, aim };
}

type HeldSample = ReturnType<typeof heldSample>;

interface WantedSnap {
  readonly insertion: boolean;
  readonly onLaid: boolean;
}

function checkedPastTheCursor(session: TrackEditSession, wanted: WantedSnap): HeldSample | null {
  const sample = heldSample(session);
  const { held, snap, aim } = sample;
  const track = session["trackWorld"].drawing();
  const under = track?.laidPieceUnder(aim.latticeX, aim.latticeZ) ?? null;
  const qualifies =
    held.blocked?.kind === "track" &&
    held.onLaid === wanted.onLaid &&
    snap.replaces.size > 0 === wanted.insertion &&
    (under === null || !session["laidPieces"].has(under));
  return qualifies ? sample : null;
}

function sampled(
  editor: Editor,
  backend: AimedBackend,
  session: TrackEditSession,
  points: ReadonlyArray<Ground>,
  wanted: WantedSnap,
): ReadonlyArray<HeldSample> {
  const samples: HeldSample[] = [];
  for (const at of points) {
    backend.aim(at);
    editor.pointerMove(0, 0);
    const sample = checkedPastTheCursor(session, wanted);
    if (sample && !samples.some((known) => known.snap.placement === sample.snap.placement)) {
      samples.push(sample);
    }
  }
  return samples;
}

function innerAndOuterSides(editor: Editor): { readonly inner: Ground; readonly outer: Ground } {
  const sides = new Map<number, number[]>();
  for (const record of editor.dump().laidTrack) {
    if (record.ref !== NINE_VOLT || record.heading % HALF_TURN !== 0) continue;
    const { x, z } = zeta16ToStuds(zeta16(record.position.map(BigInt)));
    sides.set(z, [...(sides.get(z) ?? []), x]);
  }
  const [outer, inner] = [...sides]
    .toSorted(([a], [b]) => a - b)
    .map(([z, xs]): Ground => [(xs.reduce((sum, x) => sum + x, 0) / xs.length) * STUD, z * STUD]);
  if (!outer || !inner) throw new Error("the double oval has no near sides");
  return { inner, outer };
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

function bytesPerSnapChange(
  session: TrackEditSession,
  samples: ReadonlyArray<HeldSample>,
  collect: () => void,
): number {
  const track = session["trackWorld"].drawing();
  if (!track) throw new Error("there is no track drawing");
  let next = 0;
  return medianBytesPerCall(() => {
    const sample = samples[next];
    if (!sample) throw new Error("no sample to check");
    next = next + 1 === samples.length ? 0 : next + 1;
    session["sitsOnLaid"](track, sample.held, sample.snap, sample.aim);
  }, collect);
}

function verdicts(session: TrackEditSession, samples: ReadonlyArray<HeldSample>): boolean[] {
  const track = session["trackWorld"].drawing();
  if (!track) throw new Error("there is no track drawing");
  const seen = new Set(
    samples.map((sample) => session["sitsOnLaid"](track, sample.held, sample.snap, sample.aim)),
  );
  return [...seen];
}

function gcOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

async function crossoverJustLaid() {
  const placed = await onUsersTable();
  const { editor, backend } = placed;
  lay(editor, backend, "double-oval", [0, 0]);
  const { inner, outer } = innerAndOuterSides(editor);
  lay(editor, backend, "crossover", inner);
  const points: Ground[] = [];
  for (
    let along = -CROSSOVER_SWEEP_STUDS;
    along <= CROSSOVER_SWEEP_STUDS;
    along += CROSSOVER_SWEEP_STEP_STUDS
  ) {
    for (const z of [inner[1], (inner[1] + outer[1]) / 2, outer[1]]) {
      points.push([inner[0] + along * STUD, z]);
    }
  }
  return { ...placed, points };
}

it("checks a double oval just laid on a user's own table against what it laid without allocating, with inlining off, while the held one moves stud by stud inside it", async () => {
  const collect = gcOrThrow();
  const { editor, backend, session } = await onUsersTable();
  lay(editor, backend, "double-oval", [0, 0]);
  const points: Ground[] = [];
  for (let x = -FREE_SWEEP_STUDS; x <= FREE_SWEEP_STUDS; x++) points.push([x * STUD, STUD]);
  const samples = sampled(editor, backend, session, points, { insertion: false, onLaid: true });

  const bytes = bytesPerSnapChange(session, samples, collect);

  expect({
    snaps: samples.length >= MIN_SNAPS,
    onLaid: verdicts(session, samples),
    bytesPerChange: bytes,
  }).toEqual({ snaps: true, onLaid: [true], bytesPerChange: 0 });
}, 240_000);

it("checks a crossover dropped beside a crossover just laid into a user's double oval against what it laid without allocating, with inlining off, across the drops it snaps to", async () => {
  const collect = gcOrThrow();
  const { editor, backend, session, points } = await crossoverJustLaid();
  const samples = sampled(editor, backend, session, points, { insertion: true, onLaid: true });

  const bytes = bytesPerSnapChange(session, samples, collect);

  expect({
    snaps: samples.length >= MIN_SNAPS,
    onLaid: verdicts(session, samples),
    bytesPerChange: bytes,
  }).toEqual({ snaps: true, onLaid: [true], bytesPerChange: 0 });
}, 240_000);

it("finds a crossover held free over a user's double oval blocked by the oval, not by the crossover just laid, without allocating, with inlining off, across the snaps it moves through", async () => {
  const collect = gcOrThrow();
  const { editor, backend, session, points } = await crossoverJustLaid();
  const samples = sampled(editor, backend, session, points, { insertion: false, onLaid: false });

  const bytes = bytesPerSnapChange(session, samples, collect);

  expect({
    snaps: samples.length >= MIN_SNAPS,
    onLaid: verdicts(session, samples),
    bytesPerChange: bytes,
  }).toEqual({ snaps: true, onLaid: [false], bytesPerChange: 0 });
}, 240_000);
