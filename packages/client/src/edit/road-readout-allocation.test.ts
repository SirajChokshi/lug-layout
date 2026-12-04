import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { SCENE_BACKEND, type BackendInfo, type LookSettings } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_FRAMES = 10_000;
const READOUT_WINDOWS = 5;
const READOUT_WINDOW_MOVES = 4000;
const READOUT_WARM_MOVES = 20_000;

class BundleDirectory implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class AimedBackend extends RecordingBackend {
  private readonly aimed = new Float64Array(2);

  override init(): Promise<never> {
    const windowless: BackendInfo = {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      look: NO_LOOK,
    };
    return Promise.resolve(windowless as never);
  }

  aim(x: number, z: number): void {
    this.aimed[0] = x;
    this.aimed[1] = z;
  }

  override rayThrough(_ndcX?: number, _ndcY?: number, out?: Float64Array): void {
    if (!out) return;
    out[0] = this.aimed[0] ?? 0;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimed[1] ?? 0;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
}

async function startAimedEditor() {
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
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectory());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const backend = new AimedBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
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

function usersPlate(name: string, line: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      line,
      "",
    ].join("\n"),
  );
}

async function importUsersFile(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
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
    if (frames >= SETTLE_FRAMES) throw new Error(`still unsettled after ${SETTLE_FRAMES} frames`);
    await frame();
  }
  const pose = editor.snapshot().hover?.placement?.pose;
  return { pose: pose ? [pose.x, pose.z] : null, snap: editor.snapshot().snap?.state ?? null };
}

it("holds a user's own road model over pointer moves that leave its road readout unchanged without the readout allocating or publishing a new snapshot, allocating what a plain baseplate held there does, and still updates the readout when the hover changes", async () => {
  const { editor, backend, frame } = await startAimedEditor();
  const street = await importUsersFile(
    editor,
    "my-street.ldr",
    usersPlate("my-street.ldr", "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat"),
  );
  const plain = await importUsersFile(
    editor,
    "my-plain-plate.ldr",
    usersPlate("my-plain-plate.ldr", "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"),
  );
  await chosen(editor, street);
  backend.aim(320, 320);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const unchangedMoves = () => {
    for (let m = 0; m < READOUT_WINDOW_MOVES; m++) editor.pointerMove(0, 0);
  };
  const heldAway = async (item: string) => {
    await chosen(editor, item);
    const away = await settledAt(editor, backend, frame, 4160, 4160);
    for (let m = 0; m < READOUT_WARM_MOVES; m++) editor.pointerMove(0, 0);
    const shown = editor.snapshot();
    const windows: number[] = [];
    for (let w = 0; w < READOUT_WINDOWS; w++) windows.push(youngAllocatedBy(unchangedMoves).bytes);
    const median = windows.toSorted((x, y) => x - y)[Math.floor(READOUT_WINDOWS / 2)] ?? 0;
    return {
      away,
      bytesPerMove: Math.round(median / READOUT_WINDOW_MOVES),
      sameSnapshot: editor.snapshot() === shown,
    };
  };
  const plainHeld = await heldAway(plain);
  const streetHeld = await heldAway(street);
  const beside = await settledAt(editor, backend, frame, 320, 960);

  expect({
    placed: editor.snapshot().placements,
    plain: plainHeld.away,
    street: streetHeld.away,
    bytesPerMoveOverPlain: streetHeld.bytesPerMove - plainHeld.bytesPerMove,
    sameSnapshot: streetHeld.sameSnapshot,
    beside,
  }).toEqual({
    placed: 1,
    plain: { pose: [4160, 4160], snap: null },
    street: { pose: [4160, 4160], snap: "free" },
    bytesPerMoveOverPlain: 0,
    sameSnapshot: true,
    beside: { pose: [320, 960], snap: "snapped" },
  });
}, 120_000);
