import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const ALLOCATION_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const CRANE_YARD = "my-wagon-in-a-crane-yard.ldr";
const CRANE_YARD_FILE = new URL(`../../../import/test-data/${CRANE_YARD}`, import.meta.url);
const TRACK_TOOL = trackToolId("ldraw:74746");
const EAST_HEADING = 0;
const WEST_HEADING = 8;
const STUD_LDU = 20;
const RUN_STUDS = 48;
const DRAG_STEP_LDU = 40;
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const MOVES_PER_SWEEP = 25;
const WARM_SWEEPS = 20;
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

function refuseWithoutAllocationFlags(): void {
  const missing = ALLOCATION_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!globalThis.gc || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${ALLOCATION_FLAGS.join(" ")}; missing ${missing.join(" ") || "gc"}`,
    );
  }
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
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { editor, backend };
}

async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

function openEnd(editor: IEditor, heading: number): { readonly x: number; readonly z: number } {
  const end = editor.dump().trackEnds.find((open) => open.heading === heading);
  if (!end) throw new Error(`no open end faces heading ${heading}`);
  return { x: end.xLdu, z: end.zLdu };
}

function drawTrack(editor: IEditor, backend: AimedBackend, fromX: number, z: number, toX: number) {
  editor.chooseItem(TRACK_TOOL);
  backend.aim(fromX, z);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let x = fromX + DRAG_STEP_LDU; x <= toX; x += DRAG_STEP_LDU) {
    backend.aim(x, z);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

async function holdingThePastedYardBesideARun() {
  const { editor, backend } = await startEditor();
  const yard = await imported(editor, CRANE_YARD, await readFile(CRANE_YARD_FILE));
  await chosen(editor, yard);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const placed = editor.dump().placements;
  const yardAt = { x: placed.x[0] ?? 0, z: placed.z[0] ?? 0 };
  const yardEast = openEnd(editor, EAST_HEADING);
  const yardWest = openEnd(editor, WEST_HEADING);
  drawTrack(editor, backend, yardEast.x, yardEast.z, yardEast.x + RUN_STUDS * STUD_LDU);
  const runEnd = openEnd(editor, EAST_HEADING);
  editor.chooseItem(null);
  backend.aim(yardAt.x, yardAt.z);
  editor.click(0, 0, 0);
  expect(editor.snapshot().selection?.primary?.item).toBe(yard);
  editor.copySelection();
  const beside = {
    x: runEnd.x + (yardAt.x - yardWest.x) + 2 * STUD_LDU,
    z: runEnd.z + (yardAt.z - yardWest.z) + STUD_LDU,
  };
  editor.pasteClipboard();
  const sweep = (): void => {
    for (let move = 0; move < MOVES_PER_SWEEP; move++) {
      backend.aim(beside.x + (move % 5) * STUD_LDU, beside.z + ((move % 3) - 1) * STUD_LDU);
      editor.pointerMove(0, 0);
    }
  };
  const joinsAddedByAPlacedPaste = (): number => {
    const laid = editor.snapshot().track?.joins ?? 0;
    const models = editor.dump().placements.x.length;
    backend.aim(beside.x, beside.z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const joined = editor.snapshot().track?.joins ?? 0;
    if (editor.dump().placements.x.length > models) editor.undo(0);
    editor.pasteClipboard();
    return joined - laid;
  };
  return { editor, sweep, joinsAddedByAPlacedPaste };
}

function collectionsBuiltPerMove(sweep: () => void): { sets: number; maps: number } {
  const global = globalThis as unknown as Record<"Set" | "Map", new (...args: never[]) => unknown>;
  const OriginalSet = global.Set as unknown as new (...args: unknown[]) => object;
  const OriginalMap = global.Map as unknown as new (...args: unknown[]) => object;
  let sets = 0;
  let maps = 0;
  global.Set = class extends OriginalSet {
    constructor(...args: unknown[]) {
      super(...args);
      sets++;
    }
  } as unknown as new (...args: never[]) => unknown;
  global.Map = class extends OriginalMap {
    constructor(...args: unknown[]) {
      super(...args);
      maps++;
    }
  } as unknown as new (...args: never[]) => unknown;
  try {
    sweep();
  } finally {
    global.Set = OriginalSet as unknown as new (...args: never[]) => unknown;
    global.Map = OriginalMap as unknown as new (...args: never[]) => unknown;
  }
  return { sets: sets / MOVES_PER_SWEEP, maps: maps / MOVES_PER_SWEEP };
}

function builtPerMoveOnceWarm(sweep: () => void): { sets: number; maps: number } {
  for (let warm = 0; warm < WARM_SWEEPS; warm++) sweep();
  return collectionsBuiltPerMove(sweep);
}

it("moves a held paste of a user's crane yard beside a laid run it joins without building a set or map per move, in assist and then precise, and in precise on an editor that never assisted", async () => {
  refuseWithoutAllocationFlags();
  const assistFirst = await holdingThePastedYardBesideARun();
  const preciseFirst = await holdingThePastedYardBesideARun();
  preciseFirst.editor.setPlacementMode("precise");
  const preciseBeforeAnyAssist = builtPerMoveOnceWarm(preciseFirst.sweep);
  assistFirst.editor.setPlacementMode("assist");
  const pasteJoinsTheRun = assistFirst.joinsAddedByAPlacedPaste() > 0;
  const assist = builtPerMoveOnceWarm(assistFirst.sweep);
  assistFirst.editor.setPlacementMode("precise");
  const preciseAfterAssist = builtPerMoveOnceWarm(assistFirst.sweep);

  expect({ pasteJoinsTheRun, assist, preciseAfterAssist, preciseBeforeAnyAssist }).toEqual({
    pasteJoinsTheRun: true,
    assist: { sets: 0, maps: 0 },
    preciseAfterAssist: { sets: 0, maps: 0 },
    preciseBeforeAnyAssist: { sets: 0, maps: 0 },
  });
}, 240_000);
