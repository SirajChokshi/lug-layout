import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { importUsersBricks } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import type { PlacementHover } from "./placement-hover.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const SETTLE_FRAMES = 10_000;
const SEAT_TIMEOUT_MS = 120_000;
const STILL_MOVE_WINDOWS = 5;
const STILL_MOVE_WINDOW_MOVES = 1_000;
const STILL_MOVE_WARM_WINDOWS = 4;
const NO_BYTES = Array.from({ length: STILL_MOVE_WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));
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
const BASEPLATE_STUD = 1;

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
  const backend = new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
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

async function queueSettled(editor: IEditor): Promise<void> {
  while (editor.snapshot().queuedPlacement !== null) await frame();
}

async function placeAt(editor: IEditor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await queueSettled(editor);
  expect(editor.lastRefusal?.reason ?? null).toBeNull();
}

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

async function settledAt(editor: IEditor, backend: AimedBackend, x: number, z: number) {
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
  const body = await importUsersBricks(editor, "my-minifig-body.ldr", MINIFIG_BODY);
  const head = await importUsersBricks(editor, "my-minifig-head.ldr", MINIFIG_HEAD);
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
    overOpenBaseplate: { accepted: true, joints: BASEPLATE_STUD, windows: NO_BYTES },
  });
}, 600_000);
