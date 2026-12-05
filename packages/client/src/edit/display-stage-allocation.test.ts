import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { GroundView, ITableGround } from "../ground/table-ground.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER, TABLE_GROUND } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const SETTLE_FRAMES = 10_000;
const STILL_HOVER_WINDOWS = 5;
const STILL_HOVER_WINDOW_MOVES = 4000;
const STILL_HOVER_WARM_WINDOWS = 1;
const ON_THE_STAGE_X = 400;
const PAST_ITS_EDGE_X = 1400;

class StagelessGround implements ITableGround {
  view(): GroundView {
    return STAGELESS_VIEW;
  }
  subscribe(): () => void {
    return () => {};
  }
  lay(): void {}
  setShowGrid(): void {}
  stage(): null {
    return null;
  }
}

const STAGELESS_VIEW: GroundView = { showGrid: true };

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

async function startEditor(stageless: boolean): Promise<HeldEditor> {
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
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  if (stageless) container.rebind(TABLE_GROUND).toConstantValue(new StagelessGround());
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

async function holdingUsersBrickOverTheirBaseplate(stageless: boolean): Promise<HeldEditor> {
  const held = await startEditor(stageless);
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

function median(bytes: ReadonlyArray<number>): number {
  return bytes.toSorted((a, b) => a - b)[Math.floor(STILL_HOVER_WINDOWS / 2)] ?? 0;
}

async function heldStillAt({ editor, backend, frame }: HeldEditor, x: number) {
  backend.aim(x, 0);
  editor.pointerMove(0, 0);
  for (let frames = 0; unsettled(editor); frames++) {
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
  const windows = allocationWindows(() => editor.pointerMove(0, 0), {
    windowCalls: STILL_HOVER_WINDOW_MOVES,
    warmWindows: STILL_HOVER_WARM_WINDOWS,
    windows: STILL_HOVER_WINDOWS,
  });
  return {
    pastStage: editor.snapshot().hover?.pastStage,
    young: median(windows.map(({ young }) => young)),
    old: median(windows.map(({ old }) => old)),
  };
}

function bytesPerMoveApart(staged: number, stageless: number): number {
  return Math.abs(Math.round((staged - stageless) / STILL_HOVER_WINDOW_MOVES));
}

it("adds no bytes in either generation to pointer moves that leave a held model's hover unchanged by reading the stage, on it or past its edge: a user's own brick held where the stage is, against the same hover with no stage to read", async () => {
  const staged = await holdingUsersBrickOverTheirBaseplate(false);
  const stagedOn = await heldStillAt(staged, ON_THE_STAGE_X);
  const stagedPast = await heldStillAt(staged, PAST_ITS_EDGE_X);
  const stageless = await holdingUsersBrickOverTheirBaseplate(true);
  const stagelessOn = await heldStillAt(stageless, ON_THE_STAGE_X);
  const stagelessPast = await heldStillAt(stageless, PAST_ITS_EDGE_X);

  expect({
    onStage: {
      pastStage: stagedOn.pastStage,
      bytesPerMoveApart: {
        young: bytesPerMoveApart(stagedOn.young, stagelessOn.young),
        old: bytesPerMoveApart(stagedOn.old, stagelessOn.old),
      },
    },
    pastEdge: {
      pastStage: stagedPast.pastStage,
      bytesPerMoveApart: {
        young: bytesPerMoveApart(stagedPast.young, stagelessPast.young),
        old: bytesPerMoveApart(stagedPast.old, stagelessPast.old),
      },
    },
  }).toEqual({
    onStage: { pastStage: false, bytesPerMoveApart: { young: 0, old: 0 } },
    pastEdge: { pastStage: true, bytesPerMoveApart: { young: 0, old: 0 } },
  });
}, 240_000);
