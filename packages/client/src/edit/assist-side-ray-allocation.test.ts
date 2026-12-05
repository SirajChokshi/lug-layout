import { readFile } from "node:fs/promises";
import { ASSET_FETCHER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { SCENE_BACKEND, type BackendInfo, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const BASEPLATE = "ldraw:3811@2";
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const CANVAS_HEIGHT_PX = 480;
const CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_A_TENTH = 640;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

function median(bytes: ReadonlyArray<number>): number {
  return bytes.toSorted((a, b) => a - b)[Math.floor(bytes.length / 2)] ?? 0;
}

function medianPerMove(windows: ReadonlyArray<HeapAllocation>) {
  return {
    young: Math.round(median(windows.map(({ young }) => young)) / GHOST_WINDOW_MOVES),
    old: Math.round(median(windows.map(({ old }) => old)) / GHOST_WINDOW_MOVES),
  };
}

const CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE = 64;
const GHOST_WINDOWS = 5;
const GHOST_WINDOW_MOVES = 4000;
const GHOST_WARM_WINDOWS = 15;
const SIDE_RAY_PX_A_TENTH_OF_NDC_ACROSS_THE_CANVAS = 32;
const SIDE_RAY_WARM_UP_WINDOWS = 2;
const SIDE_RAY_WINDOW_CASTS = 100_000;
const SIDE_RAY_WINDOWS = 5;

afterAll(() => {
  vi.unstubAllGlobals();
});

async function heldBaseplateOnRealBackend() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const backend = container.get(SCENE_BACKEND);
  const headless: BackendInfo = {
    requestedApi: "webgl2",
    activeApi: "webgl2",
    adapter: "none",
    backgroundSrgb: 0,
    look: NO_LOOK,
  };
  backend.init = async () => headless;
  backend.renderFrame = () => undefined;
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_A_TENTH,
    clientHeight: CANVAS_HEIGHT_PX,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await chosen(editor, BASEPLATE);
  return { editor, canvas };
}

it("casts the assist reach's side ray for a held part through the real backend at a fractional NDC for no more bytes than at a whole one, even when V8 inlines nothing", async () => {
  const { editor, canvas } = await heldBaseplateOnRealBackend();
  const unchangedMove = (): void => {
    editor.pointerMove(0, 0);
  };
  const bytesPerMoveAt = (widthPx: number) => {
    Object.assign(canvas, { clientWidth: widthPx });
    return medianPerMove(
      allocationWindows(unchangedMove, {
        windowCalls: GHOST_WINDOW_MOVES,
        warmWindows: GHOST_WARM_WINDOWS,
        windows: GHOST_WINDOWS,
      }),
    );
  };
  const atNdcOne = bytesPerMoveAt(CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE);
  const atNdcATenth = bytesPerMoveAt(CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_A_TENTH);

  expect({
    hovering: editor.snapshot().hover !== null,
    sideRayBytesPerMove: {
      young: atNdcATenth.young - atNdcOne.young,
      old: atNdcATenth.old - atNdcOne.old,
    },
  }).toEqual({
    hovering: true,
    sideRayBytesPerMove: { young: 0, old: 0 },
  });
}, 120_000);

it("casts the editor's assist side ray for a held part through the real backend for no bytes at all in either generation, with a minor collection before every window, even when V8 inlines nothing", async () => {
  const { editor } = await heldBaseplateOnRealBackend();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  editor.pointerMove(0, 0);
  let everyCast = true;
  const cast = (): void => {
    everyCast = editor["castSideRay"](SIDE_RAY_PX_A_TENTH_OF_NDC_ACROSS_THE_CANVAS) && everyCast;
  };
  const bytesPerCast = allocationWindows(cast, {
    windowCalls: SIDE_RAY_WINDOW_CASTS,
    warmWindows: SIDE_RAY_WARM_UP_WINDOWS,
    windows: SIDE_RAY_WINDOWS,
  }).map(({ young, old }) => ({
    young: Math.round(young / SIDE_RAY_WINDOW_CASTS),
    old: Math.round(old / SIDE_RAY_WINDOW_CASTS),
  }));

  expect({
    hovering: editor.snapshot().hover !== null,
    everyCast,
    sideRayDown: (editor["sideRay"][4] ?? 0) < 0,
    bytesPerCast,
  }).toEqual({
    hovering: true,
    everyCast: true,
    sideRayDown: true,
    bytesPerCast: Array.from({ length: SIDE_RAY_WINDOWS }, () => ({ young: 0, old: 0 })),
  });
}, 120_000);
