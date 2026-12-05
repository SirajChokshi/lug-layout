import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND, type BackendInfo, type LookSettings } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import type { PlacementMode } from "./placement-hover.ts";

const LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const HEADLESS: BackendInfo = {
  requestedApi: "webgl2",
  activeApi: "webgl2",
  adapter: "none",
  backgroundSrgb: 0,
  look: NO_LOOK,
};
const POINTER_NDC_X = 0.137;
const POINTER_NDC_Y = -0.061;
const STILL_MOVE_WINDOWS = 5;
const STILL_MOVE_WINDOW_MOVES = 1_000;
const STILL_MOVE_WARM_WINDOWS = 4;
const NO_BYTES = Array.from({ length: STILL_MOVE_WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

afterAll(() => {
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

async function editorOnTheRealBackend(): Promise<IEditor> {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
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
  return editor;
}

async function holdingUsersBrickOverTheirBaseplate(): Promise<IEditor> {
  const editor = await editorOnTheRealBackend();
  const baseplate = await importUserFile(
    editor,
    "my-baseplate.ldr",
    usersModel("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
  );
  await chosen(editor, baseplate);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const brick = await importUserFile(
    editor,
    "my-brick.ldr",
    usersModel("my-brick.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
  );
  await chosen(editor, brick);
  return editor;
}

function stillMovesIn(editor: IEditor, mode: PlacementMode) {
  editor.setPlacementMode(mode);
  editor.pointerMove(POINTER_NDC_X, POINTER_NDC_Y);
  const windows = allocationWindows(() => editor.pointerMove(POINTER_NDC_X, POINTER_NDC_Y), {
    windowCalls: STILL_MOVE_WINDOW_MOVES,
    warmWindows: STILL_MOVE_WARM_WINDOWS,
    windows: STILL_MOVE_WINDOWS,
  });
  const { hover, placements } = editor.snapshot();
  return { restsOn: hover?.placement?.restsOn.length, placements, windows };
}

it("moves the pointer to where it already is, with a user's own brick held over their own baseplate, for no bytes in either generation and no collection, in assist and precise placement", async () => {
  const editor = await holdingUsersBrickOverTheirBaseplate();

  expect({
    assist: stillMovesIn(editor, "assist"),
    precise: stillMovesIn(editor, "precise"),
  }).toEqual({
    assist: { restsOn: 1, placements: 1, windows: NO_BYTES },
    precise: { restsOn: 1, placements: 1, windows: NO_BYTES },
  });
}, 240_000);
