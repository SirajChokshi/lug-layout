import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type GhostVerdict,
  type ISceneBackend,
  type LookSettings,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  allocationWindows,
  missingMeasuringFlags,
  type HeapAllocation,
} from "./heap-allocation.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const WALL = "my-long-wall.ldr";
const USERS_WALL = [
  `0 ${WALL}, a user's own 16-stud garden wall of official parts`,
  `0 Name: ${WALL}`,
  "0 Author: lug-layout test",
  "1 4 -80 0 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 4 80 0 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 15 -80 -24 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 15 80 -24 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 14 -80 -48 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 14 80 -48 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "",
].join("\n");
const PAST_THE_STAGE_LDU = 300;
const RAY_HEIGHT_LDU = 10_000;
const WINDOW_CALLS = 10_000;
const WARM_WINDOWS = 20;
const WINDOWS = 5;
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
const REFUSED: GhostVerdict = { tone: "refused", hit: null, precise: true };
const REFUSED_ON_THE_PLACED_WALL: GhostVerdict = {
  tone: "refused",
  hit: { minX: 120, minY: 0, minZ: -20, maxX: 160, maxY: 72, maxZ: 20 },
  precise: true,
};
const REFUSED_ON_A_SIXTEENTHS_BAND_OF_THE_PLACED_WALL: GhostVerdict = {
  tone: "refused",
  hit: { minX: 140, minY: 0.5, minZ: 0, maxX: 160, maxY: 9, maxZ: 20 },
  precise: true,
};
const WARNS: GhostVerdict = { tone: "warns", hit: null, precise: true };
const FITS: GhostVerdict = { tone: "fits", hit: null, precise: false };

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

async function startOnTheRealBackend() {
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
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const backend = container.get(SCENE_BACKEND);
  const aim = { x: 0, z: 0 };
  backend.init = async () => HEADLESS;
  backend.renderFrame = () => undefined;
  backend.rayThrough = (_ndcX, _ndcY, out) => {
    out[0] = aim.x;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = aim.z;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  };
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { editor, backend, aim };
}

async function holdingASecondWallPastTheStage() {
  const { editor, backend, aim } = await startOnTheRealBackend();
  expect(
    await editor.importModelFile({ name: WALL, bytes: new TextEncoder().encode(USERS_WALL) }),
  ).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const wall = editor.snapshot().modelImport?.item;
  if (!wall) throw new Error(`${WALL} didn't import`);
  await chosen(editor, wall);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, wall);
  aim.x = PAST_THE_STAGE_LDU;
  editor.pointerMove(0, 0);
  return { editor, backend, wall };
}

function windowsChanging(
  backend: ISceneBackend,
  verdicts: ReadonlyArray<GhostVerdict | null>,
): ReadonlyArray<HeapAllocation> {
  let call = 0;
  return allocationWindows(
    () => {
      backend.setGhostVerdict(verdicts[call % verdicts.length] ?? null);
      call++;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );
}

const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

it("changes the verdict on a held user's wall past the stage, refused to warned and back, with and without a hit box, whole or on a sixteenths band, repeats it and clears it, and changes it with nothing held, allocating nothing in either generation once warm, in every measured window, with inlining off", async () => {
  expect(missingMeasuringFlags()).toEqual([]);
  const { editor, backend, wall } = await holdingASecondWallPastTheStage();
  const held = { placements: editor.snapshot().placements, holding: editor.snapshot().activeItem };
  const alternating = windowsChanging(backend, [REFUSED, WARNS]);
  const withAHitBox = windowsChanging(backend, [REFUSED_ON_THE_PLACED_WALL, WARNS, FITS]);
  const withASixteenthsHitBox = windowsChanging(backend, [
    REFUSED_ON_A_SIXTEENTHS_BAND_OF_THE_PLACED_WALL,
    WARNS,
    FITS,
  ]);
  const repeated = windowsChanging(backend, [REFUSED]);
  const clearedAndBack = windowsChanging(backend, [null, WARNS]);
  await chosen(editor, null);
  const nothingHeld = windowsChanging(backend, [REFUSED, WARNS]);

  expect({
    held,
    alternating,
    withAHitBox,
    withASixteenthsHitBox,
    repeated,
    clearedAndBack,
    nothingHeld,
  }).toEqual({
    held: { placements: 1, holding: wall },
    alternating: ALLOCATES_NOTHING,
    withAHitBox: ALLOCATES_NOTHING,
    withASixteenthsHitBox: ALLOCATES_NOTHING,
    repeated: ALLOCATES_NOTHING,
    clearedAndBack: ALLOCATES_NOTHING,
    nothingHeld: ALLOCATES_NOTHING,
  });
}, 240_000);
