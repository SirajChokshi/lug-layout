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
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { measureSteady } from "./steady-allocation.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE = 64;
const CANVAS_HEIGHT_PX = 480;
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
const PLATE_AT_LDU = 320;
const PAST_THE_TABLE_EDGE_LDU = 4160;
const SETTLE_FRAMES = 10_000;
const WARM_UP_WINDOWS = 15;
const WINDOW_MOVES = 4000;
const MAX_WINDOWS = 400;
const TIMEOUT_MS = 240_000;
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

afterAll(() => {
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

function usersFile(name: string, parts: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...parts,
      "",
    ].join("\n"),
  );
}

async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function startEditor() {
  let scheduled: FrameRequestCallback | null = null;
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
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE,
    clientHeight: CANVAS_HEIGHT_PX,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const frame = async (): Promise<void> => {
    const callback = scheduled;
    scheduled = null;
    callback?.(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { editor, backend, frame };
}

async function settledAt(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  x: number,
  z: number,
) {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  for (let frames = 0; ; frames++) {
    const placement = editor.snapshot().hover?.placement;
    if (placement?.settled !== false && placement?.turnSettled !== false) break;
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
  const pose = editor.snapshot().hover?.placement?.pose;
  return { pose: pose ? [pose.x, pose.z] : null, snap: editor.snapshot().snap?.state ?? null };
}

it(
  "holds a user's own model still past the table's edge, beside a user's own placed plate, without the held ghost allocating on pointer moves that leave its hover unchanged, even when V8 inlines nothing",
  async () => {
    const collect = collectOrThrow();
    const { editor, backend, frame } = await startEditor();
    const plate = await imported(
      editor,
      "my-plain-plate.ldr",
      usersFile("my-plain-plate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    const shed = await imported(
      editor,
      "my-shed.ldr",
      usersFile("my-shed.ldr", [
        "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 14 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
      ]),
    );
    await chosen(editor, plate);
    backend.aim(PLATE_AT_LDU, PLATE_AT_LDU);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await chosen(editor, shed);
    const at = await settledAt(
      editor,
      backend,
      frame,
      PAST_THE_TABLE_EDGE_LDU,
      PAST_THE_TABLE_EDGE_LDU,
    );
    const unchangedMoves = () => {
      for (let move = 0; move < WINDOW_MOVES; move++) editor.pointerMove(0, 0);
    };
    for (let window = 0; window < WARM_UP_WINDOWS; window++) unchangedMoves();
    const shown = editor.snapshot();
    collect();
    const bytesPerMove = measureSteady(() => editor.pointerMove(0, 0), {
      windowCalls: WINDOW_MOVES,
      maxWindows: MAX_WINDOWS,
    });

    expect({
      placements: editor.snapshot().placements,
      at,
      bytesPerMove,
      sameSnapshot: editor.snapshot() === shown,
    }).toEqual({
      placements: 1,
      at: { pose: [PAST_THE_TABLE_EDGE_LDU, PAST_THE_TABLE_EDGE_LDU], snap: null },
      bytesPerMove: 0,
      sameSnapshot: true,
    });
  },
  TIMEOUT_MS,
);
