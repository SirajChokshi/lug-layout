import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  GHOST_PART_REFUSED,
  SCENE_BACKEND,
  type BackendInfo,
  type ChunkInstances,
  type GhostGlyphs,
  type LookSettings,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const NO_INLINING: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const TRACK_TOOL = trackToolId("ldraw:74746");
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
const DRAG_FROM_X = -900;
const SHORT_OF_THE_WALL_X = -500;
const INTO_THE_WALL_X = 300;
const RAY_HEIGHT_LDU = 10_000;
const WARM_UP_DRAGS = 600;
const MEASURED_DRAGS = 200;
const ALLOCATION_SAMPLING_BYTES = 1_024;
const WINDOWS = 5;
const PER_PIECE_FRAMES: ReadonlyArray<string> = ["writePieceStageAmber", "studMarks"];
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

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

interface AllocationNode {
  readonly selfSize: number;
  readonly callFrame: { readonly functionName: string };
  readonly children: ReadonlyArray<AllocationNode>;
}

function bytesIn(node: AllocationNode): number {
  return node.children.reduce((sum, child) => sum + bytesIn(child), node.selfSize);
}

function bytesUnder(node: AllocationNode, functionName: string): number {
  if (node.callFrame.functionName === functionName) return bytesIn(node);
  return node.children.reduce((sum, child) => sum + bytesUnder(child, functionName), 0);
}

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function draggingTrackAtAUsersWall() {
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
  const shown = {
    rebuilds: 0,
    shownModel: null as ChunkInstances | null,
    pieceCounts: new Set<number>(),
    refused: false,
  };
  const setGhost = backend.setGhost.bind(backend);
  backend.setGhost = (
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
  ) => {
    if (model && model !== shown.shownModel) {
      shown.rebuilds++;
      shown.pieceCounts.add(model.count);
    }
    shown.shownModel = model;
    if (glyphs?.parts?.includes(GHOST_PART_REFUSED)) shown.refused = true;
    setGhost(model, planSprite, glyphs);
  };
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  expect(
    await editor.importModelFile({ name: WALL, bytes: new TextEncoder().encode(USERS_WALL) }),
  ).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const wall = editor.snapshot().modelImport?.item;
  if (!wall) throw new Error(`${WALL} didn't import`);
  await chosen(editor, wall);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, TRACK_TOOL);
  const drag = (drags: number): void => {
    for (let d = 0; d < drags; d++) {
      aim.x = DRAG_FROM_X;
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      aim.x = d % 2 === 0 ? INTO_THE_WALL_X : SHORT_OF_THE_WALL_X;
      editor.dragMove(0, 0);
      editor.cancelGesture();
    }
  };
  return { editor, shown, drag };
}

it("rebuilds a track drag's preview, drag after drag of different lengths, every other one ending in a piece refused at a user's own wall, without allocating for its pieces' stage amber or its studs' marks once warm, in the median of five sampled windows, with inlining off", async () => {
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  expect(missing).toEqual([]);
  const { editor, shown, drag } = await draggingTrackAtAUsersWall();
  drag(WARM_UP_DRAGS);
  const warmedRebuilds = shown.rebuilds;
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  const windows: AllocationNode[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: ALLOCATION_SAMPLING_BYTES,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    drag(MEASURED_DRAGS);
    const { profile } = await session.post("HeapProfiler.stopSampling");
    windows.push(profile.head);
  }
  session.disconnect();

  expect({
    placements: editor.snapshot().placements,
    rebuiltEveryDrag: shown.rebuilds - warmedRebuilds >= WINDOWS * MEASURED_DRAGS,
    pieceCounts: shown.pieceCounts.size > 1,
    refused: shown.refused,
    sampled: windows.every((head) => bytesIn(head) > 0),
    perPieceMedianBytes: PER_PIECE_FRAMES.map((frame) => [
      frame,
      median(windows.map((head) => bytesUnder(head, frame))),
    ]),
  }).toEqual({
    placements: 1,
    rebuiltEveryDrag: true,
    pieceCounts: true,
    refused: true,
    sampled: true,
    perPieceMedianBytes: PER_PIECE_FRAMES.map((frame) => [frame, 0]),
  });
}, 240_000);
