import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor, type IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { layoutEngine } from "../engine/layout-engine.test-support.ts";

const LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const SETTLE_FRAMES = 10_000;
const STAGE_READ_WINDOWS = 5;
const STAGE_READ_WINDOW_CALLS = 1_000;
const STAGE_READ_WARM_WINDOWS = 4;
const ON_THE_STAGE_X = 400;
const PAST_ITS_EDGE_X = 1400;

interface HeldEditor {
  readonly editor: IEditor;
  readonly backend: AimedBackend;
  readonly frame: () => Promise<void>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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

async function importUserFile(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function startEditor(): Promise<HeldEditor> {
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
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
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

async function holdingUsersBrickOverTheirBaseplate(): Promise<HeldEditor> {
  const held = await startEditor();
  const { editor, backend } = held;
  const baseplate = await importUserFile(
    editor,
    "my-baseplate.ldr",
    usersModel("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
  );
  await chosen(editor, baseplate);
  editor.chooseItem(baseplate);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const brick = await importUserFile(
    editor,
    "my-brick.ldr",
    usersModel("my-brick.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
  );
  await chosen(editor, brick);
  return held;
}

function unsettled(editor: IEditor): boolean {
  const placement = editor.snapshot().hover?.placement;
  return placement?.settled === false || placement?.turnSettled === false;
}

async function stageReadAt({ editor, backend, frame }: HeldEditor, x: number) {
  backend.aim(x, 0);
  editor.pointerMove(0, 0);
  for (let frames = 0; unsettled(editor); frames++) {
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const { placement, yPlates } = editor["query"];
  let pastStage: boolean | null = null;
  const windows = allocationWindows(
    () => {
      pastStage = editor["heldPastStage"](placement, yPlates);
    },
    {
      windowCalls: STAGE_READ_WINDOW_CALLS,
      warmWindows: STAGE_READ_WARM_WINDOWS,
      windows: STAGE_READ_WINDOWS,
    },
  );
  return { pastStage, shown: editor.snapshot().hover?.pastStage, windows };
}

const NO_BYTES = Array.from({ length: STAGE_READ_WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

it("reads a held model's stage for no bytes in either generation, on it or past its edge: a user's own brick held over their own baseplate", async () => {
  const held = await holdingUsersBrickOverTheirBaseplate();
  const onStage = await stageReadAt(held, ON_THE_STAGE_X);
  const pastEdge = await stageReadAt(held, PAST_ITS_EDGE_X);

  expect({ onStage, pastEdge }).toEqual({
    onStage: { pastStage: false, shown: false, windows: NO_BYTES },
    pastEdge: { pastStage: true, shown: true, windows: NO_BYTES },
  });
}, 240_000);
