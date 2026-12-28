import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import type {
  BlueBrickLayout,
  LayoutFileInput,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
  BundlePartsListener,
  ImportProgressListener,
  ImportResult,
  LayoutPart,
  PlacementListener,
  RollingDiagnosticsRows,
  StudioSource,
  PartReach,
} from "@brr/import";
import { SCENE_BACKEND } from "@brr/render";
import type { AssembledFileText, BundleLod, ChosenFileText } from "@brr/schema/bundle";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterAll, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import type { IModelImporter } from "../import/worker-model-importer.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const CANVAS_WIDTH_PX = 64;
const CANVAS_HEIGHT_PX = 480;
const OPEN_TABLE_X = 2_560;
const SETTLE_FRAMES = 10_000;
const WARM_UP_WINDOWS = 15;
const WINDOW_MOVES = 4000;
const WINDOWS = 5;
const SUITCASE_FILE = "my-suitcase.ldr";
const SUITCASE_LINE = "1 15 0 0 0 1 0 0 0 1 0 0 0 1 4449.dat\n";
const COPY_PREFIX = "my-suitcase at ";
const ZERO_WINDOWS = Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 }));

type CopyImport = "builds" | "refused" | "neverFinishes";

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class RestCopyImporter implements IModelImporter {
  cancelImports(): void {}

  copyImports = 0;

  constructor(
    private readonly inner: IModelImporter,
    private readonly copy: CopyImport,
  ) {}

  warmCompiler(reach: PartReach): Promise<void> {
    return this.inner.warmCompiler(reach);
  }

  async prefetchRecords(): Promise<void> {}

  importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
    sourceSha256?: string,
  ): Promise<ImportResult> {
    if (!fileName.startsWith(COPY_PREFIX))
      return this.inner.importText(
        fileName,
        text,
        lod,
        onPlaced,
        onProgress,
        onBundleParts,
        sourceSha256,
      );
    this.copyImports++;
    switch (this.copy) {
      case "builds":
        return this.inner.importText(
          fileName,
          text,
          lod,
          onPlaced,
          onProgress,
          onBundleParts,
          sourceSha256,
        );
      case "refused":
        return Promise.reject(new Error(`${fileName}: this test refuses the rest copy`));
      case "neverFinishes":
        return new Promise<ImportResult>(() => undefined);
      default: {
        const unhandled: never = this.copy;
        throw new Error(`unhandled copy import ${String(unhandled)}`);
      }
    }
  }

  importPiece(fileName: string): Promise<ImportResult> {
    return Promise.reject(new Error(`${fileName}: this test takes no piece out`));
  }

  importStudio(
    fileName: string,
    bytes: Uint8Array,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    return this.inner.importStudio(fileName, bytes, lod, onPlaced);
  }

  studioSource(fileName: string, bytes: Uint8Array, lod?: BundleLod): Promise<StudioSource> {
    return this.inner.studioSource(fileName, bytes, lod);
  }

  rollingDiagnostics(
    partIds: ReadonlyArray<string>,
    lod?: BundleLod,
  ): Promise<RollingDiagnosticsRows> {
    return this.inner.rollingDiagnostics(partIds, lod);
  }

  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>> {
    return this.inner.assemblePartFiles(files);
  }

  layoutParts(
    fileName: string,
    text: string,
    sourceSha256?: string,
  ): Promise<ReadonlyArray<LayoutPart>> {
    return this.inner.layoutParts(fileName, text, sourceSha256);
  }

  layoutFrames(...args: Parameters<IModelImporter["layoutFrames"]>) {
    return this.inner.layoutFrames(...args);
  }

  writeLayout(layout: LayoutFileInput): Promise<string> {
    return this.inner.writeLayout(layout);
  }

  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout> {
    return this.inner.blueBrickLayout(bytes);
  }

  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements> {
    return this.inner.blueBrickParts(bytes, targets);
  }
}

afterAll(() => {
  vi.unstubAllGlobals();
});

async function startEditor(copy: CopyImport) {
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
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  const importer = new RestCopyImporter(
    new InThreadModelImporter(loader, servedConnectors(loader)),
    copy,
  );
  container.rebind(MODEL_IMPORTER).toConstantValue(importer);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: CANVAS_WIDTH_PX,
    clientHeight: CANVAS_HEIGHT_PX,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const frame = async (): Promise<void> => {
    const callback = scheduled;
    scheduled = null;
    callback?.(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { editor, backend, frame, importer };
}

async function importedSuitcase(editor: IEditor): Promise<string> {
  const bytes = new TextEncoder().encode(SUITCASE_LINE);
  expect(await editor.importModelFile({ name: SUITCASE_FILE, bytes })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${SUITCASE_FILE} didn't import`);
  return item;
}

async function settled(editor: IEditor, frame: () => Promise<void>): Promise<void> {
  editor.pointerMove(0, 0);
  for (let frames = 0; ; frames++) {
    const placement = editor.snapshot().hover?.placement;
    if (placement?.settled !== false && placement?.turnSettled !== false) return;
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
}

async function heldStillOverTheOpenTable(copy: CopyImport) {
  const { editor, backend, frame, importer } = await startEditor(copy);
  const suitcase = await importedSuitcase(editor);
  await chosen(editor, suitcase);
  backend.aim(OPEN_TABLE_X, 0);
  editor.pointerMove(0, 0);
  await vi.waitFor(() => expect(importer.copyImports).toBe(1), { timeout: 60_000 });
  await vi.waitFor(
    () => {
      if (copy === "builds" && editor.snapshot().activeItem === suitcase) {
        throw new Error("the built rest copy isn't held yet");
      }
    },
    { timeout: 60_000 },
  );
  await settled(editor, frame);
  await frame();
  editor.pointerMove(0, 0);
  const windows = allocationWindows(() => editor.pointerMove(0, 0), {
    windowCalls: WINDOW_MOVES,
    warmWindows: WARM_UP_WINDOWS,
    windows: WINDOWS,
  });
  const held = editor.snapshot().activeItem;
  return {
    heldTheOriginal: held === suitcase,
    heldACopy: held !== null && held !== suitcase,
    copyImports: importer.copyImports,
    windows,
  };
}

it("holds a user's own suitcase still over the open table by its built rest copy without allocating in either generation or collecting on pointer moves, even when V8 inlines nothing", async () => {
  expect(await heldStillOverTheOpenTable("builds")).toEqual({
    heldTheOriginal: false,
    heldACopy: true,
    copyImports: 1,
    windows: ZERO_WINDOWS,
  });
}, 240_000);

it("holds a user's own suitcase still over the open table while its rest copy is still compiling without asking for the copy again or allocating on pointer moves, even when V8 inlines nothing", async () => {
  expect(await heldStillOverTheOpenTable("neverFinishes")).toEqual({
    heldTheOriginal: true,
    heldACopy: false,
    copyImports: 1,
    windows: ZERO_WINDOWS,
  });
}, 240_000);

it("holds a user's own suitcase still over the open table after its rest copy is refused without asking for the copy again or allocating on pointer moves, even when V8 inlines nothing", async () => {
  expect(await heldStillOverTheOpenTable("refused")).toEqual({
    heldTheOriginal: true,
    heldACopy: false,
    copyImports: 1,
    windows: ZERO_WINDOWS,
  });
}, 240_000);
