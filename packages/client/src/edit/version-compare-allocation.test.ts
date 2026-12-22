import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { GroupTable } from "@brr/domain";
import { DEFAULT_WORLD_DOCUMENT } from "@brr/schema/world";
import { Container } from "inversify";
import { Session } from "node:inspector/promises";
import * as v8 from "node:v8";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { NO_PLANS } from "../plan/plan-document.ts";
import { loadCatalogItem } from "../catalog/catalog-item.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NO_LOOK,
} from "./headless-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";
import type { StoredContents } from "./world-session.ts";

v8.setFlagsFromString("--no-turbo-inlining");

const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
const TRACK_ITEM_ID = trackToolId("ldraw:74746");
const LOCOMOTIVE = "omr:10133-1";
const ROW_HALF_LDU = 1_600;
const ROW_SPACING_LDU = 400;
const ROWS = 6;
const DRAG_STEPS = 16;
const TRAIN_XS = [-1_000, 0, 1_000];
const TRAIN_ROWS = 2;
const WARM_EDITS = 300;
const MEASURED_EDITS = 100;
const ALLOCATION_SAMPLING_BYTES = 256;
const BYTES_PER_EDIT = 4_000;
const TIMEOUT_MS = 300_000;

const EMPTY_VERSION: StoredContents = {
  shards: [],
  consists: [],
  models: [],
  sheets: [],
  notes: [],
  document: DEFAULT_WORLD_DOCUMENT,
  plans: NO_PLANS,
  groups: GroupTable.empty,
};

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

function strokeRow(editor: Editor, backend: HeadlessBackend, z: number): void {
  editor.chooseItem(TRACK_ITEM_ID);
  backend.aim(-ROW_HALF_LDU, z);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  for (let step = 1; step <= DRAG_STEPS; step++) {
    backend.aim(-ROW_HALF_LDU + (2 * ROW_HALF_LDU * step) / DRAG_STEPS, z);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

it(
  "an edit made while comparing a layout of laid track and trains refreshes the comparison without allocating per track piece, per train or per change",
  async () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const backend = new HeadlessBackend();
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
    container.rebind(SCENE_BACKEND).toConstantValue(backend);
    container
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
    const editor = container.get(EDITOR);
    if (!(editor instanceof Editor)) throw new Error("the editor is not an Editor");
    await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
    for (let row = 0; row < ROWS; row++) strokeRow(editor, backend, row * ROW_SPACING_LDU);
    await loadCatalogItem(container.get(PLACEABLE_CATALOG), LOCOMOTIVE);
    await chosen(editor, LOCOMOTIVE);
    for (let row = 0; row < TRAIN_ROWS; row++) {
      for (const x of TRAIN_XS) {
        backend.aim(x, row * ROW_SPACING_LDU);
        editor.pointerMove(0, 0);
        editor.click(0, 0, 0);
      }
    }
    await chosen(editor, null);
    expect(editor.snapshot().trains.length).toBeGreaterThanOrEqual(TRAIN_ROWS * TRAIN_XS.length);

    await editor.compareWith({ version: 1, name: "Empty", stored: EMPTY_VERSION });
    const refresh = (): void => {
      (editor as unknown as { showGuides(): void }).showGuides();
    };
    refresh();
    const compared = editor.snapshot().comparison;
    expect(compared?.added ?? 0).toBeGreaterThan(ROWS * TRAIN_XS.length);

    let undone = false;
    const edit = (): void => {
      if (undone) editor.redo(0);
      else editor.undo(0);
      undone = !undone;
      refresh();
    };
    for (let k = 0; k < WARM_EDITS; k++) edit();

    const session = new Session();
    session.connect();
    await session.post("HeapProfiler.enable");
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: ALLOCATION_SAMPLING_BYTES,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let k = 0; k < MEASURED_EDITS; k++) edit();
    const { profile } = await session.post("HeapProfiler.stopSampling");
    session.disconnect();

    expect(bytesIn(profile.head)).toBeGreaterThan(0);
    expect(bytesUnder(profile.head, "refreshVersionMarks") / MEASURED_EDITS).toBeLessThan(
      BYTES_PER_EDIT,
    );
  },
  TIMEOUT_MS,
);
