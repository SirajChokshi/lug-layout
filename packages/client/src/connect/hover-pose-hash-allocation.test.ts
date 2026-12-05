import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { STUD_LDU } from "@brr/math";
import {
  RAY_NDC_X,
  RAY_NDC_Y,
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { CursorPick } from "../edit/cursor-pick.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { Editor } from "../edit/editor.ts";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { PlacementSearch } from "./placement-search.ts";
import { UNKNOWN } from "./pose-memo.ts";

const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const CRANE_YARD = "my-wagon-in-a-crane-yard.ldr";
const CRANE_YARD_FILE = new URL(`../../../import/test-data/${CRANE_YARD}`, import.meta.url);
const BASEPLATE_LDU = 640;
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const HOVER_CELLS_ACROSS = 3;
const HOVER_CELLS_DEEP = 2;
const WARM_UP_CALLS = 200_000;
const WINDOW_CALLS = 100_000;
const WINDOWS = 5;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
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

class AimedBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      look: NO_LOOK,
      shadows: false,
    };
  }
  setPalette(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setNoteShapes(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    out[0] = this.aimX + ndcX * NDC_SPAN_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(ndc[RAY_NDC_X] ?? 0, ndc[RAY_NDC_Y] ?? 0, out);
  }
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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

async function startEditor() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new AimedBackend();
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

function bytesPerCall(call: () => void): number {
  return Math.round(youngAllocatedBy(call).bytes / WINDOW_CALLS);
}

function warmedThenMeasured(hover: (calls: number) => void, collect: () => void) {
  hover(WARM_UP_CALLS);
  collect();
  const lastWarmUp = bytesPerCall(() => hover(WINDOW_CALLS));
  const measured: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    collect();
    measured.push(bytesPerCall(() => hover(WINDOW_CALLS)));
  }
  return { lastWarmUpBytesPerCall: lastWarmUp, measuredBytesPerCall: measured };
}

const ALLOCATES_NOTHING = {
  lastWarmUpBytesPerCall: 0,
  measuredBytesPerCall: Array.from({ length: WINDOWS }, () => 0),
};

it("proposes a held user's track model's joins to a placed copy, hover cell after hover cell around the join, without allocating once warm, with inlining off", async () => {
  const collect = collectOrThrow();
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const solver = search["solver"];
  const proposals = search["proposals"];
  let proposed = 0;
  for (const pick of picks) {
    solver.proposeMates(model, pick, proposals);
    proposed += proposals.count;
  }
  const hover = (calls: number): void => {
    for (let call = 0; call < calls; call++) {
      solver.proposeMates(model, pickAt(picks, call), proposals);
    }
  };

  expect({
    placements,
    proposedJoins: proposed > 0,
    ...warmedThenMeasured(hover, collect),
  }).toEqual({ placements: 1, proposedJoins: true, ...ALLOCATES_NOTHING });
}, 240_000);

it("counts the placement search's reach disc from its pose memo, hover cell after hover cell around a held user's track model's join to a placed copy, without allocating once warm, with inlining off", async () => {
  const collect = collectOrThrow();
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const memo = search["memo"];
  const hover = (calls: number): void => {
    for (let call = 0; call < calls; call++) {
      const pick = pickAt(picks, call);
      search["countLevel"](model, pick, pick.rot, pick.yPlates);
    }
  };
  hover(picks.length);
  const everyCellCounted = picks.every(
    (pick) => memo.dense[memo.slot(pick.x, pick.z, pick.yPlates, pick.rot)] !== UNKNOWN,
  );

  expect({
    placements,
    everyCellCounted,
    ...warmedThenMeasured(hover, collect),
  }).toEqual({ placements: 1, everyCellCounted: true, ...ALLOCATES_NOTHING });
}, 240_000);
