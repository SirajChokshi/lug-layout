import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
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
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { PlacementHover } from "./placement-hover.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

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
const JITTER_POINTER_MOVES: ReadonlyArray<(editor: IEditor) => void> = [
  (editor) => editor.selectDragMove(0.2, 0.194),
  (editor) => editor.selectDragMove(0.203, 0.197),
  (editor) => editor.selectDragMove(0.206, 0.2),
  (editor) => editor.selectDragMove(0.203, 0.203),
  (editor) => editor.selectDragMove(0.2, 0.206),
  (editor) => editor.selectDragMove(0.197, 0.203),
  (editor) => editor.selectDragMove(0.194, 0.2),
  (editor) => editor.selectDragMove(0.197, 0.197),
];
const SAME_STUD_WINDOWS = { windowCalls: 4000, warmWindows: 20, windows: 25 };
const QUIET_WINDOW: HeapAllocation = { young: 0, old: 0, collections: 0 };
const SAME_STUD_DRAG_TIMEOUT_MS = 120_000;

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
  setHoverBoxes(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setPlanOverlays(): void {}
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
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
    }),
  );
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

function sameStudMove(backend: AimedBackend, editor: IEditor): () => void {
  let jitter = 0;
  return () => {
    backend.aim(JITTER_X_LDU[jitter] ?? 0, JITTER_Z_LDU[jitter] ?? 0);
    JITTER_POINTER_MOVES[jitter]?.(editor);
    jitter = (jitter + 1) % JITTER_POINTER_MOVES.length;
  };
}

it(
  "a drag of my own module across a field of plates, its plates lifted, allocates nothing on moves that keep it on the same stud: every measured window allocates no young or old bytes beyond the empty probe's, with no collections, once allocationWindows has settled and confirmed it",
  async () => {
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

    const windows = allocationWindows(sameStudMove(backend, editor), SAME_STUD_WINDOWS);
    const gesture = editor.snapshot().gesture;
    const held = gesture?.kind === "move" ? gesture.placement : null;
    editor.cancelGesture();

    expect({ windows, pose: held?.pose, lifts: held?.lifts.length }).toEqual({
      windows: Array.from({ length: SAME_STUD_WINDOWS.windows }, () => QUIET_WINDOW),
      pose: { x: 0, z: 0, yPlates: 0, rot: 0 },
      lifts: 4,
    });
  },
  SAME_STUD_DRAG_TIMEOUT_MS,
);
