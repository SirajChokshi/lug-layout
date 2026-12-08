import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { AimedBackend, NO_LOOK } from "../edit/aimed-backend.test-support.ts";
import { CursorPick } from "../edit/cursor-pick.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { Editor } from "../edit/editor.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { PlacementSearch } from "./placement-search.ts";
import { UNKNOWN } from "./pose-memo.ts";
import { layoutEngine } from "../engine/layout-engine.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const CRANE_YARD = "my-wagon-in-a-crane-yard.ldr";
const CRANE_YARD_FILE = new URL(`../../../import/test-data/${CRANE_YARD}`, import.meta.url);
const BASEPLATE_LDU = 640;
const HOVER_CELLS_ACROSS = 3;
const HOVER_CELLS_DEEP = 2;
const WARM_UP_WINDOWS = 2;
const WINDOW_CALLS = 100_000;
const WINDOWS = 6;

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
      engine: await layoutEngine(),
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

async function imported(editor: Editor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function holdingTheYardAroundItsJoin() {
  const { editor, backend } = await startEditor();
  const yard = await imported(editor, CRANE_YARD, await readFile(CRANE_YARD_FILE));
  await chosen(editor, yard);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, yard);
  const picks: CursorPick[] = [];
  for (let across = -HOVER_CELLS_ACROSS; across <= HOVER_CELLS_ACROSS; across++) {
    for (let deep = -HOVER_CELLS_DEEP; deep <= HOVER_CELLS_DEEP; deep++) {
      backend.aim(BASEPLATE_LDU + across * STUD_LDU, deep * STUD_LDU);
      editor.pointerMove(0, 0);
      const pick = new CursorPick();
      pick.copy(editor["pick"]);
      picks.push(pick);
    }
  }
  const search = editor["search"];
  if (!(search instanceof PlacementSearch)) {
    throw new Error("the placement search is another class");
  }
  const held = editor["active"];
  if (!held) throw new Error(`${CRANE_YARD} isn't held`);
  return {
    placements: editor.snapshot().placements,
    search,
    model: editor["connectedOf"](held).model,
    picks,
  };
}

function pickAt(picks: ReadonlyArray<CursorPick>, call: number): CursorPick {
  const pick = picks[call % picks.length];
  if (!pick) throw new Error("no hover pick");
  return pick;
}

function generations({ young, old }: HeapAllocation) {
  return { young, old };
}

function warmedThenMeasured(hover: () => void) {
  const windows = allocationWindows(hover, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_UP_WINDOWS,
    windows: WINDOWS,
  });
  return { bytesPerWindow: windows.map(generations) };
}

const ALLOCATES_NOTHING = {
  bytesPerWindow: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0 })),
};

it("proposes a held user's track model's joins to a placed copy, hover cell after hover cell around the join, without allocating in either generation once warm, with inlining off", async () => {
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const solver = search["solver"];
  const proposals = search["proposals"];
  let proposed = 0;
  for (const pick of picks) {
    solver.proposeMates(model, pick, proposals);
    proposed += proposals.count;
  }
  let call = 0;
  const hover = (): void => {
    solver.proposeMates(model, pickAt(picks, call), proposals);
    call++;
  };

  expect({
    placements,
    proposedJoins: proposed > 0,
    ...warmedThenMeasured(hover),
  }).toEqual({ placements: 1, proposedJoins: true, ...ALLOCATES_NOTHING });
}, 240_000);

it("counts the placement search's reach disc from its pose memo, hover cell after hover cell around a held user's track model's join to a placed copy, without allocating in either generation once warm, with inlining off", async () => {
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const memo = search["memo"];
  let call = 0;
  const hover = (): void => {
    const pick = pickAt(picks, call);
    search["countLevel"](model, pick, pick.rot, pick.yPlates);
    call++;
  };
  for (let cell = 0; cell < picks.length; cell++) hover();
  const everyCellCounted = picks.every(
    (pick) => memo.dense[memo.slot(pick.x, pick.z, pick.yPlates, pick.rot)] !== UNKNOWN,
  );

  expect({
    placements,
    everyCellCounted,
    ...warmedThenMeasured(hover),
  }).toEqual({ placements: 1, everyCellCounted: true, ...ALLOCATES_NOTHING });
}, 240_000);
