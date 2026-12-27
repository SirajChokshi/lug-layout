import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { placeAt } from "./aimed-editor.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import type { PlacementHover } from "./placement-hover.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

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

const CENTRE_NDC = new Float64Array(2);

class CentredBackend extends AimedBackend {
  override rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    super.rayThroughNdc(CENTRE_NDC, out);
  }
}

async function startEditor() {
  const backend = new CentredBackend();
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
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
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
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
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
    for (const [x, z] of TABLE_QUARTERS) await placeAt(editor, backend, BASEPLATE, x, z);
    const module = await importUserFile(editor, MY_MODULE_FILE, myModuleOnItsOwnBaseplate());
    await placeAt(editor, backend, module, MODULE_AWAY_X, 0);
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
