import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";
import {
  layoutConfig,
} from "../layout/layout-module.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const TRACK_ITEM = trackToolId("ldraw:74746");
const STRAIGHT_LDU = 320;
const STUD = 20;
const NDC_SPAN_LDU = 4000;
const DRAG_STEP_LDU = 40;
const WINDOW_CALLS = 10_000;
const WARM_WINDOWS = 3;
const WINDOWS = 5;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";

type Ground = readonly [number, number];

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function startEditor() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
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
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { editor, backend };
}

function usersRun(name: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "",
    ].join("\n"),
  );
}

async function importAndPlace(editor: Editor, backend: AimedBackend, name: string): Promise<void> {
  expect(await editor.importModelFile({ name, bytes: usersRun(name) })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function drawTrack(editor: Editor, backend: AimedBackend, from: Ground, to: Ground): void {
  editor.chooseItem(TRACK_ITEM);
  backend.aim(from[0], from[1]);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  const steps = Math.ceil(Math.abs(to[0] - from[0]) / DRAG_STEP_LDU);
  for (let step = 1; step <= steps; step++) {
    backend.aim(from[0] + ((to[0] - from[0]) * step) / steps, from[1]);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

function boxSelect(editor: Editor, backend: AimedBackend, corner: Ground, opposite: Ground): void {
  editor.chooseItem(null);
  backend.aim(0, 0);
  editor.selectDragStart(corner[0] / NDC_SPAN_LDU, -corner[1] / NDC_SPAN_LDU, false);
  editor.selectDragMove(opposite[0] / NDC_SPAN_LDU, -opposite[1] / NDC_SPAN_LDU);
  editor.selectDragEnd(opposite[0] / NDC_SPAN_LDU, -opposite[1] / NDC_SPAN_LDU, 0);
}

it("counts the joins a held user's own track model and a laid piece would open, with inlining off, allocating nothing young or old and collecting nothing in any window of counts", async () => {
  const { editor, backend } = await startEditor();
  await importAndPlace(editor, backend, "my-9v-run.ldr");
  drawTrack(editor, backend, [STRAIGHT_LDU, 0], [3 * STRAIGHT_LDU, 0]);
  drawTrack(editor, backend, [-STRAIGHT_LDU, 0], [-3 * STRAIGHT_LDU, 0]);
  boxSelect(
    editor,
    backend,
    [-STRAIGHT_LDU - STUD, -5 * STUD],
    [2 * STRAIGHT_LDU + STUD, 5 * STUD],
  );
  backend.aim(0, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(0, 16 * STUD);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const held = editor["gesture"];
  if (held?.kind !== "move" || !held.placement) throw new Error("the selection isn't held");
  const placement = held.placement;
  let opens = 0;

  const windows = allocationWindows(
    () => {
      opens = editor["opensJoins"](held, placement);
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({ models: held.models.length, pieces: held.pieces.length, opens, windows }).toEqual({
    models: 1,
    pieces: 1,
    opens: 2,
    windows: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  });
}, 120_000);
