import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND, type BackendInfo } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { NO_LOOK } from "./aimed-backend.test-support.ts";
import { importUsersBricks } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import type { PlacementMode } from "./placement-hover.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const HEADLESS: BackendInfo = {
  requestedApi: "webgl2",
  activeApi: "webgl2",
  adapter: "none",
  backgroundSrgb: 0,
  shadows: false,
  look: NO_LOOK,
};
const OVER_THE_BASEPLATE_NDC_X = 0.137;
const OVER_THE_BASEPLATE_NDC_Y = -0.061;
const HOUSE_NDC_X = 0.21;
const HOUSE_NDC_Y = 0.13;
const OVER_THE_HOUSE_TOP_NDC_X = 0.187;
const OVER_THE_HOUSE_TOP_NDC_Y = 0.19;
const HOUSE_TOP_Y_PLATES = 9;
const PROBE_VIEW_DISTANCE_LDU = 2_600;
const STILL_MOVE_WINDOWS = 5;
const STILL_MOVE_WINDOW_MOVES = 1_000;
const STILL_MOVE_WARM_WINDOWS = 4;
const SETTLE_FRAMES = 10_000;
const NO_BYTES = Array.from({ length: STILL_MOVE_WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

let scheduledFrame: FrameRequestCallback | null = null;

afterAll(() => {
  vi.unstubAllGlobals();
});

async function frame(): Promise<void> {
  const callback = scheduledFrame;
  scheduledFrame = null;
  callback?.(performance.now());
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function framesUntil(ready: () => boolean, waitingFor: string): Promise<void> {
  for (let frames = 0; !ready(); frames++) {
    if (frames >= SETTLE_FRAMES) throw new Error(`${waitingFor} after ${SETTLE_FRAMES} frames`);
    await frame();
  }
}

function hoverSettled(editor: IEditor): boolean {
  return editor.snapshot().hover?.placement?.settled === true;
}

async function editorOnTheRealBackend(): Promise<IEditor> {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduledFrame = callback;
    return 1;
  });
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
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  const backend = container.get(SCENE_BACKEND);
  backend.init = async () => HEADLESS;
  backend.renderFrame = () => undefined;
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  editor.setViewDistance(PROBE_VIEW_DISTANCE_LDU);
  editor.goTo(0, 0);
  return editor;
}

async function withUsersBaseplate(): Promise<IEditor> {
  const editor = await editorOnTheRealBackend();
  const baseplate = await importUsersBricks(editor, "my-baseplate.ldr", [
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ]);
  await chosen(editor, baseplate);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  return editor;
}

async function placingUsersHouse(editor: IEditor): Promise<void> {
  const house = await importUsersBricks(editor, "my-house.ldr", [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 15 0 -48 0 1 0 0 0 1 0 0 0 1 3020.dat",
  ]);
  await chosen(editor, house);
  editor.pointerMove(HOUSE_NDC_X, HOUSE_NDC_Y);
  await framesUntil(() => hoverSettled(editor), "the held house's hover is still unsettled");
  editor.click(HOUSE_NDC_X, HOUSE_NDC_Y, 0);
  await framesUntil(
    () => editor.snapshot().queuedPlacement === null,
    "the house's queued placement is still waiting",
  );
}

async function holdingUsersBrick(editor: IEditor): Promise<void> {
  const brick = await importUsersBricks(editor, "my-brick.ldr", [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  await chosen(editor, brick);
}

async function stillMovesIn(editor: IEditor, mode: PlacementMode, ndcX: number, ndcY: number) {
  editor.setPlacementMode(mode);
  editor.pointerMove(ndcX, ndcY);
  await framesUntil(() => hoverSettled(editor), "the held brick's hover is still unsettled");
  const windows = allocationWindows(() => editor.pointerMove(ndcX, ndcY), {
    windowCalls: STILL_MOVE_WINDOW_MOVES,
    warmWindows: STILL_MOVE_WARM_WINDOWS,
    windows: STILL_MOVE_WINDOWS,
  });
  const { hover, placements } = editor.snapshot();
  return {
    yPlates: hover?.placement?.pose.yPlates,
    restsOn: hover?.placement?.restsOn.length,
    placements,
    windows,
  };
}

it("moves the pointer to where it already is, with a user's own brick held over their own baseplate, for no bytes in either generation and no collection, in assist and precise placement", async () => {
  const editor = await withUsersBaseplate();
  await holdingUsersBrick(editor);
  const stillMovesAt = (mode: PlacementMode) =>
    stillMovesIn(editor, mode, OVER_THE_BASEPLATE_NDC_X, OVER_THE_BASEPLATE_NDC_Y);

  const assist = await stillMovesAt("assist");
  const precise = await stillMovesAt("precise");

  expect({ assist, precise }).toEqual({
    assist: { yPlates: 0, restsOn: 1, placements: 1, windows: NO_BYTES },
    precise: { yPlates: 0, restsOn: 1, placements: 1, windows: NO_BYTES },
  });
}, 240_000);

it("moves the pointer to where it already is, with a user's own brick held over the top of their own house, which it aims at through the top face, for no bytes in either generation and no collection", async () => {
  const editor = await withUsersBaseplate();
  await placingUsersHouse(editor);
  await holdingUsersBrick(editor);

  expect(
    await stillMovesIn(editor, "assist", OVER_THE_HOUSE_TOP_NDC_X, OVER_THE_HOUSE_TOP_NDC_Y),
  ).toEqual({ yPlates: HOUSE_TOP_Y_PLATES, restsOn: 1, placements: 2, windows: NO_BYTES });
}, 240_000);
