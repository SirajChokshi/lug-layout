import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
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
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { studMarks } from "../scene/stud-stream.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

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
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 8;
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
  shadows: false,
};

interface ShownPreview {
  readonly model: ChunkInstances;
  readonly partMarks: Uint8Array;
  readonly studMarks: ReadonlyArray<number>;
}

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

async function draggingTrackAtAUsersWall() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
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
  const previews: ShownPreview[] = [];
  const setGhost = backend.setGhost.bind(backend);
  backend.setGhost = (
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
  ) => {
    if (model && glyphs?.parts && glyphs.studs) {
      previews.push({
        model,
        partMarks: glyphs.parts,
        studMarks: [...glyphs.studs.subarray(0, model.studs.count)],
      });
    }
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
  const dragTo = (x: number): ShownPreview => {
    const before = previews.length;
    aim.x = DRAG_FROM_X;
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    aim.x = x;
    editor.dragMove(0, 0);
    const shown = previews.at(-1);
    editor.cancelGesture();
    if (!shown || previews.length === before)
      throw new Error(`the drag to x ${x} showed no preview`);
    return shown;
  };
  const parts = container.get(PLACEABLE_CATALOG).parts();
  return { editor, parts, dragTo };
}

it("marks every stud of a track drag's preview with its own piece's mark, for a drag ending in a piece refused at a user's own wall and one stopping short of it, into the buffer it reuses, allocating nothing in either generation once warm, in every measured window, with inlining off", async () => {
  const { editor, parts, dragTo } = await draggingTrackAtAUsersWall();
  const intoTheWall = dragTo(INTO_THE_WALL_X);
  const shortOfTheWall = dragTo(SHORT_OF_THE_WALL_X);
  let marks: Uint8Array = new Uint8Array(0);
  const marked = (preview: ShownPreview): ReadonlyArray<number> => {
    marks = studMarks(preview.model, parts, preview.partMarks, marks);
    return [...marks.subarray(0, preview.model.studs.count)];
  };
  const markedIntoTheWall = marked(intoTheWall);
  const markedShortOfTheWall = marked(shortOfTheWall);
  let intoTheWallNext = true;
  const windows = allocationWindows(
    () => {
      const preview = intoTheWallNext ? intoTheWall : shortOfTheWall;
      marks = studMarks(preview.model, parts, preview.partMarks, marks);
      intoTheWallNext = !intoTheWallNext;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({
    placements: editor.snapshot().placements,
    differentRoutes: intoTheWall.model.count !== shortOfTheWall.model.count,
    refusedAtTheWall: intoTheWall.partMarks.includes(GHOST_PART_REFUSED),
    refusedStuds: markedIntoTheWall.includes(GHOST_PART_REFUSED),
    sameAsTheEditorSent: [
      markedIntoTheWall.join() === intoTheWall.studMarks.join(),
      markedShortOfTheWall.join() === shortOfTheWall.studMarks.join(),
    ],
    windows,
  }).toEqual({
    placements: 1,
    differentRoutes: true,
    refusedAtTheWall: true,
    refusedStuds: true,
    sameAsTheEditorSent: [true, true],
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
  });
}, 240_000);
