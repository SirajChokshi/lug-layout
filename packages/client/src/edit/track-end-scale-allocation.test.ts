import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  PERSPECTIVE_VIEW,
  SCENE_BACKEND,
  VIEW_AT_X,
  VIEW_AT_Y,
  VIEW_AT_Z,
  VIEW_EYE_X,
  VIEW_EYE_Y,
  VIEW_EYE_Z,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  type BackendInfo,
  type ISceneBackend,
  type LookSettings,
  type TrackEndMarker,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { measureSteady } from "./steady-allocation.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const TRACK_ITEM_ID = trackToolId("ldraw:74746");
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
const RAY_HEIGHT_LDU = 10_000;
const DRAG_STEP_LDU = 40;
const STRAIGHT_LDU = 320;
const YARD_RUNS = 3;
const YARD_RUN_SPACING_LDU = 240;
const LAID_X_LDU = 1280;
const VIEW_WIDTH_PX = 1280;
const VIEW_HEIGHT_PX = 720;
const WINDOW_VIEWS = 2000;
const MAX_WINDOWS = 400;
const NO_TRACK_ENDS: ReadonlyArray<TrackEndMarker> = [];
const NEAR_EYE = [400, 1600, 1800] as const;
const FAR_EYE = [-900, 4200, 5200] as const;
const LOOKED_AT = [400, 0, 240] as const;
const ONE_END: ReadonlyArray<TrackEndMarker> = [
  { xLdu: 160, yLdu: 0, zLdu: 0, headingRadians: 0, kind: "open" },
];
const TWO_ENDS: ReadonlyArray<TrackEndMarker> = [
  ...ONE_END,
  { xLdu: -160, yLdu: 0, zLdu: 0, headingRadians: Math.PI, kind: "open" },
];

class BundleDirectory implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

function windowless(): Promise<BackendInfo> {
  return Promise.resolve({
    requestedApi: "webgl2",
    activeApi: "webgl2",
    adapter: "none",
    backgroundSrgb: 0,
    look: NO_LOOK,
  });
}

function mainThreadContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container;
}

function realScene(): ISceneBackend {
  const scene = mainThreadContainer().get(SCENE_BACKEND);
  scene.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  return scene;
}

function alternatingViews(scene: ISceneBackend): () => void {
  const view = new Float64Array(VIEW_FLOATS);
  view[VIEW_AT_X] = LOOKED_AT[0];
  view[VIEW_AT_Y] = LOOKED_AT[1];
  view[VIEW_AT_Z] = LOOKED_AT[2];
  view[VIEW_PLAN_HALF_HEIGHT] = PERSPECTIVE_VIEW;
  let near = false;
  return () => {
    near = !near;
    const eye = near ? NEAR_EYE : FAR_EYE;
    view[VIEW_EYE_X] = eye[0];
    view[VIEW_EYE_Y] = eye[1];
    view[VIEW_EYE_Z] = eye[2];
    scene.setView(view);
  };
}

function warmUntilSteady(changeView: () => void): void {
  measureSteady(changeView, { windowCalls: WINDOW_VIEWS, maxWindows: MAX_WINDOWS });
}

function bytesPerViewOverNoEnds(scene: ISceneBackend, ends: ReadonlyArray<TrackEndMarker>): number {
  const changeView = alternatingViews(scene);
  const windows = { windowCalls: WINDOW_VIEWS, maxWindows: MAX_WINDOWS };
  scene.setTrackEnds(ends);
  warmUntilSteady(changeView);
  const withEnds = measureSteady(changeView, windows);
  scene.setTrackEnds(NO_TRACK_ENDS);
  const withoutEnds = measureSteady(changeView, windows);
  return Math.abs(Math.round(withEnds - withoutEnds));
}

function aimedOver(scene: ISceneBackend) {
  const aimed = new Float64Array(2);
  const shown = { ends: NO_TRACK_ENDS };
  const overrides: Partial<ISceneBackend> = {
    init: windowless,
    rayThrough: (_ndcX, _ndcY, out) => {
      out[0] = aimed[0] ?? 0;
      out[1] = RAY_HEIGHT_LDU;
      out[2] = aimed[1] ?? 0;
      out[3] = 0;
      out[4] = -1;
      out[5] = 0;
    },
    setTrackEnds: (ends) => {
      shown.ends = ends;
      scene.setTrackEnds(ends);
    },
  };
  const backend = new Proxy(scene, {
    get(target, key) {
      const own: unknown = Reflect.get(overrides, key);
      if (own !== undefined) return own;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    backend,
    shown,
    aim(x: number, z: number) {
      aimed[0] = x;
      aimed[1] = z;
    },
  };
}

async function editorOnRealScene() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = mainThreadContainer();
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectory());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const scene = container.get(SCENE_BACKEND);
  const aimed = aimedOver(scene);
  container.rebind(SCENE_BACKEND).toConstantValue(aimed.backend);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: VIEW_WIDTH_PX,
    clientHeight: VIEW_HEIGHT_PX,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  scene.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  return { editor, scene, aimed };
}

function usersYard(name: string): Uint8Array {
  const straights = Array.from({ length: YARD_RUNS }, (_, run) =>
    [-STRAIGHT_LDU / 2, STRAIGHT_LDU / 2].map(
      (x) => `1 72 ${x} 0 ${run * YARD_RUN_SPACING_LDU} 1 0 0 0 1 0 0 0 1 74746.dat`,
    ),
  ).flat();
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...straights,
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

it("re-scales one open track end, and two, on every 3D view change without allocating anything beyond the view change itself", () => {
  const scene = realScene();

  expect({
    oneEnd: bytesPerViewOverNoEnds(scene, ONE_END),
    twoEnds: bytesPerViewOverNoEnds(scene, TWO_ENDS),
  }).toEqual({ oneEnd: 0, twoEnds: 0 });
});

it("re-scales the open ends of a user's own yard file beside two laid ends on every 3D view change without allocating anything beyond the view change itself", async () => {
  const { editor, scene, aimed } = await editorOnRealScene();
  const yard = await importUsersFile(editor, "my-yard.ldr", usersYard("my-yard.ldr"));
  await chosen(editor, yard);
  aimed.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const yardEnds = aimed.shown.ends.length;
  editor.chooseItem(TRACK_ITEM_ID);
  aimed.aim(LAID_X_LDU, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let along = DRAG_STEP_LDU; along <= STRAIGHT_LDU; along += DRAG_STEP_LDU) {
    aimed.aim(LAID_X_LDU + along, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  editor.chooseItem(null);
  const ends = aimed.shown.ends;

  expect({
    yardEnds,
    ends: ends.length,
    bytesPerView: bytesPerViewOverNoEnds(scene, ends),
  }).toEqual({ yardEnds: YARD_RUNS * 2, ends: YARD_RUNS * 2 + 2, bytesPerView: 0 });
});
