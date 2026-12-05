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
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const BASEPLATE = "ldraw:3811@2";
const STUD = 20;
const NDC_SPAN_LDU = 4_000;
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_FRAMES = 10_000;
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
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

afterEach(() => {
  vi.unstubAllGlobals();
});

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
  const frame = async (): Promise<void> => {
    const callback = scheduled;
    if (!callback) throw new Error("no frame is scheduled");
    scheduled = null;
    callback(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { editor, backend, frame };
}

function userRoadFile(name: string, parts: ReadonlyArray<string>): Uint8Array {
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

async function importUserFile(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function queueSettled(editor: IEditor): Promise<void> {
  while (editor.snapshot().queuedPlacement !== null) {
    await new Promise<void>((resolve) => {
      const stop = editor.subscribe(() => {
        stop();
        resolve();
      });
    });
  }
}

function settledPlacer(editor: IEditor, backend: AimedBackend) {
  return async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    editor.chooseItem(item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await queueSettled(editor);
    return { reason: editor.snapshot().lastRefusal?.reason ?? null };
  };
}

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

async function settledAt(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  x: number,
  z: number,
): Promise<void> {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  for (let frames = 0; unsettled(editor.snapshot().hover?.placement); frames++) {
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
}

const MY_SIXTEEN_BY_SIXTEEN_PLATE = [
  "1 71 0 0 -80 1 0 0 0 1 0 0 0 1 92438.dat",
  "1 71 0 0 80 1 0 0 0 1 0 0 0 1 92438.dat",
];
const MY_ONE_BY_ONE_PLATE = ["1 71 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat"];
const STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE = 256;
const STUDS_UNDER_A_ONE_BY_ONE_PLATE = 1;
const SMALLEST_HEAP_OBJECT_BYTES = 16;
const TALLY_WINDOWS = 5;
const TALLY_WINDOW_MOVES = 200;
const TALLY_WARM_MOVES = 200;
const TALLY_CELLS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [STUD, 0],
];

it("tallies the 256 studs a user's own 16 x 16 plate takes on a 3811 without allocating a heap object for any of them on pointer moves that seat it afresh: over a user's own 1 x 1 plate on the same studs, each move's extra bytes come to less than the smallest heap object per extra stud", async () => {
  const { editor, backend, frame } = await startEditor();
  const big = await importUserFile(
    editor,
    "my-16x16-plate.ldr",
    userRoadFile("my-16x16-plate.ldr", MY_SIXTEEN_BY_SIXTEEN_PLATE),
  );
  const small = await importUserFile(
    editor,
    "my-1x1-plate.ldr",
    userRoadFile("my-1x1-plate.ldr", MY_ONE_BY_ONE_PLATE),
  );
  expect((await settledPlacer(editor, backend)(BASEPLATE, 0, 0)).reason).toBeNull();
  const seatAfresh = (moves: number) => {
    for (let m = 0; m < moves; m++) {
      const [x, z] = TALLY_CELLS[m % TALLY_CELLS.length] ?? [0, 0];
      backend.aim(x, z);
      editor.pointerMove(0, 0);
    }
  };
  const studsHeld = () => {
    let studs = 0;
    for (const mate of editor.snapshot().hover?.placement?.mates ?? []) studs += mate.connectors;
    return studs;
  };
  const windowBytes = new Map<string, number[]>([
    [small, []],
    [big, []],
  ]);
  const held = new Map<string, number>();
  for (let w = 0; w < TALLY_WINDOWS; w++) {
    for (const item of [small, big]) {
      await chosen(editor, item);
      await settledAt(editor, backend, frame, 0, 0);
      seatAfresh(TALLY_WARM_MOVES);
      windowBytes.get(item)?.push(youngAllocatedBy(() => seatAfresh(TALLY_WINDOW_MOVES)).bytes);
      held.set(item, studsHeld());
    }
  }
  const median = (item: string) =>
    (windowBytes.get(item) ?? []).toSorted((a, b) => a - b)[Math.floor(TALLY_WINDOWS / 2)] ?? 0;
  const extraStuds = STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE - STUDS_UNDER_A_ONE_BY_ONE_PLATE;
  const objectsPerExtraStud = Math.floor(
    Math.max(0, median(big) - median(small)) /
      TALLY_WINDOW_MOVES /
      extraStuds /
      SMALLEST_HEAP_OBJECT_BYTES,
  );

  expect({ objectsPerExtraStud, big: held.get(big), small: held.get(small) }).toEqual({
    objectsPerExtraStud: 0,
    big: STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE,
    small: STUDS_UNDER_A_ONE_BY_ONE_PLATE,
  });
}, 240_000);
