import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { importUsersBricks } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE = 64;
const CANVAS_HEIGHT_PX = 480;
const STREET_AT_LDU = 320;
const BESIDE_THE_STREET_Z_LDU = 960;
const PAST_THE_TABLE_EDGE_LDU = 4160;
const SETTLE_FRAMES = 10_000;
const WARM_UP_WINDOWS = 15;
const WINDOW_MOVES = 4000;
const WINDOWS = 5;

afterAll(() => {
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
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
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

it("holds a user's own road model past the table's edge, beside its own placed copy, without its road readout allocating in either generation, collecting or publishing a new snapshot on pointer moves that leave the readout unchanged, even when V8 inlines nothing, and updates the readout when the hover changes", async () => {
  const { editor, backend, frame } = await startEditor();
  const street = await importUsersBricks(editor, "my-street.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
  ]);
  await chosen(editor, street);
  backend.aim(STREET_AT_LDU, STREET_AT_LDU);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, street);
  const away = await settledAt(
    editor,
    backend,
    frame,
    PAST_THE_TABLE_EDGE_LDU,
    PAST_THE_TABLE_EDGE_LDU,
  );
  editor.pointerMove(0, 0);
  const shown = editor.snapshot();
  const windows = allocationWindows(() => editor.pointerMove(0, 0), {
    windowCalls: WINDOW_MOVES,
    warmWindows: WARM_UP_WINDOWS,
    windows: WINDOWS,
  });
  const sameSnapshot = editor.snapshot() === shown;
  const beside = await settledAt(editor, backend, frame, STREET_AT_LDU, BESIDE_THE_STREET_Z_LDU);

  expect({
    placements: editor.snapshot().placements,
    away,
    windows,
    sameSnapshot,
    beside,
  }).toEqual({
    placements: 1,
    away: { pose: [PAST_THE_TABLE_EDGE_LDU, PAST_THE_TABLE_EDGE_LDU], snap: "free" },
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
    sameSnapshot: true,
    beside: { pose: [STREET_AT_LDU, BESIDE_THE_STREET_Z_LDU], snap: "snapped" },
  });
}, 240_000);
