import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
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
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { PlacementHover } from "./placement-hover.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const BASEPLATE = "ldraw:3811@2";
const NDC_SPAN_LDU = 4_000;
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_FRAMES = 10_000;
const SEAT_TIMEOUT_MS = 120_000;
const LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const STILL_MOVE_WINDOWS = 5;
const STILL_MOVE_WINDOW_MOVES = 1_000;
const STILL_MOVE_WARM_WINDOWS = 4;
const NO_BYTES = Array.from({ length: STILL_MOVE_WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const MINIFIG_BODY = [
  "1 2 0 -40 0 0 0 -1 0 1 0 1 0 0 3815.dat",
  "1 2 0 -28 0 0 0 -1 0 1 0 1 0 0 3817.dat",
  "1 2 0 -28 0 0 0 -1 0 1 0 1 0 0 3816.dat",
  "1 1 0 -72 0 0 0 -1 0 1 0 1 0 0 973.dat",
];
const MINIFIG_HEAD = ["1 14 0 -24 0 0 0 -1 0 1 0 1 0 0 3626bp03.dat"];
const FIGURE_X = 320;
const FIGURE_Z = 320;
const OPEN_BASEPLATE_X = 120;
const OPEN_BASEPLATE_Z = 120;
const NECK_PEG = 1;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class StraightDownBackend implements ISceneBackend {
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

  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    out[0] = this.aimX + ndcX * NDC_SPAN_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }

  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    out[0] = this.aimX + (ndc[RAY_NDC_X] ?? 0) * NDC_SPAN_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - (ndc[RAY_NDC_Y] ?? 0) * NDC_SPAN_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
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

let scheduledFrame: FrameRequestCallback | null = null;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function frame(): Promise<void> {
  const callback = scheduledFrame;
  scheduledFrame = null;
  callback?.(performance.now());
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function startEditor() {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduledFrame = callback;
    return 1;
  });
  const backend = new StraightDownBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { editor, backend };
}

function usersModel(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${LICENSE}`,
      ...lines,
      "",
    ].join("\n"),
  );
}

async function importUserFile(editor: IEditor, name: string, lines: ReadonlyArray<string>) {
  expect(await editor.importModelFile({ name, bytes: usersModel(name, lines) })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function queueSettled(editor: IEditor): Promise<void> {
  while (editor.snapshot().queuedPlacement !== null) await frame();
}

async function placeAt(
  editor: IEditor,
  backend: StraightDownBackend,
  item: string,
  x: number,
  z: number,
) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await queueSettled(editor);
  expect(editor.snapshot().lastRefusal?.reason ?? null).toBeNull();
}

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

async function settledAt(editor: IEditor, backend: StraightDownBackend, x: number, z: number) {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  for (let frames = 0; unsettled(editor.snapshot().hover?.placement); frames++) {
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
}

async function seatedOnTheNeck(editor: IEditor): Promise<void> {
  await vi.waitFor(
    async () => {
      editor.pointerMove(0, 0);
      await frame();
      const placement = editor.snapshot().hover?.placement;
      if (!placement?.accepted || placement.joints === 0) throw new Error("not seated yet");
    },
    { timeout: SEAT_TIMEOUT_MS, interval: 20 },
  );
}

function stillMoves(editor: IEditor) {
  const windows = allocationWindows(() => editor.pointerMove(0, 0), {
    windowCalls: STILL_MOVE_WINDOW_MOVES,
    warmWindows: STILL_MOVE_WARM_WINDOWS,
    windows: STILL_MOVE_WINDOWS,
  });
  const placement = editor.snapshot().hover?.placement;
  return { accepted: placement?.accepted, joints: placement?.joints, windows };
}

it("moves the pointer to where it already is, with a user's own minifig head held over the neck of the user's own figure on a 3811, for no bytes in either generation and no collection: while the head's frame variant is still building, once the head sits on the neck, and over open baseplate", async () => {
  const { editor, backend } = await startEditor();
  const body = await importUserFile(editor, "my-minifig-body.ldr", MINIFIG_BODY);
  const head = await importUserFile(editor, "my-minifig-head.ldr", MINIFIG_HEAD);
  await placeAt(editor, backend, BASEPLATE, FIGURE_X, FIGURE_Z);
  await placeAt(editor, backend, body, FIGURE_X, FIGURE_Z);
  await chosen(editor, head);
  editor.setPlacementMode("assist");

  await settledAt(editor, backend, FIGURE_X, FIGURE_Z);
  const variantBuilding = stillMoves(editor);
  await seatedOnTheNeck(editor);
  const onTheNeck = stillMoves(editor);
  await settledAt(editor, backend, OPEN_BASEPLATE_X, OPEN_BASEPLATE_Z);
  const overOpenBaseplate = stillMoves(editor);

  expect({ variantBuilding, onTheNeck, overOpenBaseplate }).toEqual({
    variantBuilding: { accepted: false, joints: 0, windows: NO_BYTES },
    onTheNeck: { accepted: true, joints: NECK_PEG, windows: NO_BYTES },
    overOpenBaseplate: { accepted: true, joints: 0, windows: NO_BYTES },
  });
}, 600_000);
