import { readFile } from "node:fs/promises";
import { ASSET_FETCHER, type IAssetFetcher } from "@brr/catalog";
import { SCENE_BACKEND, type BackendInfo, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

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

function ghostMedian(bytes: ReadonlyArray<number>): number {
  return bytes.toSorted((a, b) => a - b)[Math.floor(bytes.length / 2)] ?? 0;
}

function probeOnly(): number {
  let counted = 0;
  for (let m = 0; m < GHOST_WINDOW_MOVES; m++) counted++;
  return counted;
}

const CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE = 64;
const GHOST_WINDOWS = 5;
const GHOST_WINDOW_MOVES = 4000;
const GHOST_WARM_WINDOWS = 15;
const SIDE_RAY_PX_A_TENTH_OF_NDC_ACROSS_THE_CANVAS = 32;
const SIDE_RAY_WARM_UP_CASTS = 200_000;
const SIDE_RAY_WINDOW_CASTS = 100_000;
const SIDE_RAY_WINDOWS = 5;
const SETTLE_MS = 50;
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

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
    shadows: false,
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
  const unchangedMoves = () => {
    for (let m = 0; m < GHOST_WINDOW_MOVES; m++) editor.pointerMove(0, 0);
  };
  const bytesPerMoveAt = (widthPx: number) => {
    Object.assign(canvas, { clientWidth: widthPx });
    for (let w = 0; w < GHOST_WARM_WINDOWS; w++) unchangedMoves();
    const moved: number[] = [];
    const probed: number[] = [];
    for (let w = 0; w < GHOST_WINDOWS; w++) {
      probed.push(youngAllocatedBy(probeOnly).bytes);
      moved.push(youngAllocatedBy(unchangedMoves).bytes);
    }
    return Math.round((ghostMedian(moved) - ghostMedian(probed)) / GHOST_WINDOW_MOVES);
  };
  const atNdcOne = bytesPerMoveAt(CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_ONE);
  const atNdcATenth = bytesPerMoveAt(CANVAS_PX_PUTTING_THE_ASSIST_SIDE_RAY_ON_NDC_A_TENTH);

  expect({
    hovering: editor.snapshot().hover !== null,
    sideRayBytesPerMove: atNdcATenth - atNdcOne,
  }).toEqual({
    hovering: true,
    sideRayBytesPerMove: 0,
  });
}, 120_000);

it("casts the editor's assist side ray for a held part through the real backend for no bytes at all, collected and settled before every window, even when V8 inlines nothing", async () => {
  const collect = collectOrThrow();
  const { editor } = await heldBaseplateOnRealBackend();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  editor.pointerMove(0, 0);
  const cast = (casts: number): boolean => {
    let everyCast = true;
    for (let c = 0; c < casts; c++) {
      everyCast = editor["castSideRay"](SIDE_RAY_PX_A_TENTH_OF_NDC_ACROSS_THE_CANVAS) && everyCast;
    }
    return everyCast;
  };
  const warmed = cast(SIDE_RAY_WARM_UP_CASTS);
  const bytesPerCast: number[] = [];
  for (let w = 0; w < SIDE_RAY_WINDOWS; w++) {
    collect();
    await settle();
    const { bytes } = youngAllocatedBy(() => cast(SIDE_RAY_WINDOW_CASTS));
    bytesPerCast.push(Math.round(bytes / SIDE_RAY_WINDOW_CASTS));
  }

  expect({
    hovering: editor.snapshot().hover !== null,
    warmed,
    sideRayDown: (editor["sideRay"][4] ?? 0) < 0,
    bytesPerCast,
  }).toEqual({
    hovering: true,
    warmed: true,
    sideRayDown: true,
    bytesPerCast: Array.from({ length: SIDE_RAY_WINDOWS }, () => 0),
  });
}, 120_000);
