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
  type TrackEndMarker,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER, TRACK_EDIT_SESSION, TRACK_WORLD } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { TrackDrawing } from "./track-drawing.ts";
import { trackToolId } from "./track-edit-session.ts";
import type { ITrackWorld } from "./track-world.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const CRANE_YARD = "my-wagon-in-a-crane-yard.ldr";
const CRANE_YARD_FILE = new URL(`../../../import/test-data/${CRANE_YARD}`, import.meta.url);
const TRACK_ITEM_ID = trackToolId("ldraw:74746");
const STUD_LDU = 20;
const ONE_STRAIGHT_LDU = 320;
const STRAIGHTS_FROM_YARD = 3;
const STRAIGHTS_A_ROW = 16;
const ROWS = 13;
const FIRST_ROW_Z = 4_000;
const ROW_PITCH_LDU = 400;
const EAST_HEADING = 0;
const WEST_HEADING = 8;
const NDC_SPAN_LDU = 4_000;
const RAY_HEIGHT_LDU = 10_000;
const WARM_UP_FLIPS = 20_000;
const NEW_WORLD_SHOWS = 3;
const WINDOW_FLIPS = 10_000;
const WINDOWS = 5;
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

class AimedBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  trackEnds: ReadonlyArray<TrackEndMarker> = [];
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
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(markers: ReadonlyArray<TrackEndMarker>): void {
    this.trackEnds = markers;
  }
  setShadows(): void {}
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

afterEach(() => {
  vi.unstubAllGlobals();
});

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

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
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return {
    editor,
    backend,
    tracks: container.get(TRACK_EDIT_SESSION),
    trackWorld: container.get(TRACK_WORLD),
  };
}

async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

function dragTrack(
  editor: IEditor,
  backend: AimedBackend,
  from: readonly [number, number],
  to: readonly [number, number],
): void {
  backend.aim(...from);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(...to);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
}

function markedAs(markers: ReadonlyArray<TrackEndMarker>, kind: TrackEndMarker["kind"]) {
  return markers.flatMap((marker, end) => (marker.kind === kind ? [end] : []));
}

async function pasteHeldOnLaidRunsEnd() {
  const { editor, backend, tracks } = await startEditor();
  const yard = await imported(editor, CRANE_YARD, await readFile(CRANE_YARD_FILE));
  await chosen(editor, yard);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const placedAt = editor.dump().placements;
  const placed = { x: placedAt.x[0] ?? 0, z: placedAt.z[0] ?? 0 };
  const yardEnds = editor.dump().trackEnds;
  const east = yardEnds.find((end) => end.heading === EAST_HEADING);
  const west = yardEnds.find((end) => end.heading === WEST_HEADING);
  if (!east || !west) throw new Error(`${CRANE_YARD} has no east and west track ends`);
  const runEndX = east.xLdu + STRAIGHTS_FROM_YARD * ONE_STRAIGHT_LDU;
  await chosen(editor, TRACK_ITEM_ID);
  dragTrack(editor, backend, [east.xLdu, east.zLdu], [runEndX, east.zLdu]);
  const halfRow = (STRAIGHTS_A_ROW / 2) * ONE_STRAIGHT_LDU;
  for (let row = 0; row < ROWS; row++) {
    const z = FIRST_ROW_Z + row * ROW_PITCH_LDU;
    dragTrack(editor, backend, [-halfRow, z], [halfRow, z]);
  }
  editor.chooseItem(null);
  backend.aim(placed.x, placed.z);
  editor.click(0, 0, 0);
  editor.copySelection();
  editor.pasteClipboard();
  backend.aim(placed.x + runEndX - west.xLdu + STUD_LDU, placed.z + east.zLdu - west.zLdu);
  editor.pointerMove(0, 0);
  const ends = editor.dump().trackEnds;
  return {
    editor,
    backend,
    tracks,
    laid: editor.dump().laidTrack.length,
    openEnds: ends.length,
    runEnd: ends.findIndex((end) => end.heading === EAST_HEADING && end.xLdu === runEndX),
  };
}

function bytesPerFlip(flips: (count: number) => void): number {
  return Math.round(youngAllocatedBy(() => flips(WINDOW_FLIPS)).bytes / WINDOW_FLIPS);
}

it("shows and hides a held paste's join target on a laid run's open end, flip after flip, from a new but equal list of targets each time as the editor hands them, without allocating once warm, however much track is laid, with inlining off", async () => {
  const collect = collectOrThrow();
  const { editor, backend, tracks, laid, openEnds, runEnd } = await pasteHeldOnLaidRunsEnd();
  const heldGesture = editor.snapshot().gesture?.kind ?? null;
  const shownWhileHeld = markedAs(backend.trackEnds, "target");
  const targetsThisMove = [runEnd];
  const targetsNextMove = [runEnd];
  const flips = (count: number): void => {
    for (let flip = 0; flip < count; flip++) {
      if (flip % 2 === 1) tracks.clearEnds();
      else tracks.targetEnds(flip % 4 === 0 ? targetsThisMove : targetsNextMove);
    }
  };
  flips(WARM_UP_FLIPS);
  collect();
  const lastWarmUp = bytesPerFlip(flips);
  const measured: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    collect();
    measured.push(bytesPerFlip(flips));
  }
  tracks.targetEnds(targetsThisMove);
  const targeted = markedAs(backend.trackEnds, "target");
  const markedWhenTargeted = backend.trackEnds.length;
  tracks.clearEnds();
  const cleared = markedAs(backend.trackEnds, "target");

  expect({
    heldGesture,
    laidOver200: laid > 200,
    shownWhileHeld,
    targeted,
    markedWhenTargeted,
    cleared,
    lastWarmUpBytesPerFlip: lastWarmUp,
    measuredBytesPerFlip: measured,
  }).toEqual({
    heldGesture: "paste",
    laidOver200: true,
    shownWhileHeld: [runEnd],
    targeted: [runEnd],
    markedWhenTargeted: openEnds,
    cleared: [],
    lastWarmUpBytesPerFlip: 0,
    measuredBytesPerFlip: Array.from({ length: WINDOWS }, () => 0),
  });
}, 240_000);

function weakDrawingOf(trackWorld: ITrackWorld): WeakRef<TrackDrawing> {
  const drawing = trackWorld.drawing();
  if (!drawing) throw new Error("the editor has no track drawing");
  return new WeakRef(drawing);
}

async function nextTask(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("lets the previous world's track drawing be collected once a new world shows its track ends, after a target was shown and cleared on the old world's laid track", async () => {
  const collect = collectOrThrow();
  const { editor, backend, tracks, trackWorld } = await startEditor();
  await chosen(editor, TRACK_ITEM_ID);
  const halfRow = (STRAIGHTS_A_ROW / 2) * ONE_STRAIGHT_LDU;
  dragTrack(editor, backend, [-halfRow, FIRST_ROW_Z], [halfRow, FIRST_ROW_Z]);
  editor.chooseItem(null);
  const laid = editor.dump().laidTrack.length;
  tracks.targetEnds([0]);
  tracks.clearEnds();
  const previous = weakDrawingOf(trackWorld);
  const opened = await editor.newWorld("Second");
  for (let shown = 0; shown < NEW_WORLD_SHOWS; shown++) tracks.clearEnds();
  const newDrawing = trackWorld.drawing() !== previous.deref();
  await nextTask();
  collect();
  await nextTask();

  expect({ laid, opened, newDrawing, previousCollected: previous.deref() === undefined }).toEqual({
    laid: STRAIGHTS_A_ROW,
    opened: true,
    newDrawing: true,
    previousCollected: true,
  });
}, 240_000);
