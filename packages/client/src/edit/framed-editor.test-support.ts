import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { expect, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import type { IModelImporter } from "../import/worker-model-importer.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const SETTLE_FRAMES = 10_000;
const IMPORT_TIMEOUT_MS = 60_000;
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
export const SIDE_RAY_ON_NDC_ONE_CANVAS_PX = 64;

export interface FramedEditor {
  readonly editor: IEditor;
  readonly backend: AimedBackend;
  readonly frame: () => Promise<void>;
}

const CENTRE_NDC = new Float64Array(2);

export class CentredBackend extends AimedBackend {
  override rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    super.rayThroughNdc(CENTRE_NDC, out);
  }
}

export const plainImporter = (loader: IPartBundleLoader) => new InThreadModelImporter(loader);
export const connectorImporter = (loader: IPartBundleLoader) =>
  new InThreadModelImporter(loader, servedConnectors(loader));

export async function startFramedEditor<Importer extends IModelImporter>(options: {
  readonly importer: (loader: IPartBundleLoader) => Importer;
  readonly backend?: AimedBackend;
  readonly canvasWidth?: number;
  readonly simWorker?: boolean;
  readonly indexedDb?: boolean;
  readonly missingFrameThrows?: boolean;
}): Promise<FramedEditor & { readonly importer: Importer }> {
  let scheduled: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 1;
  });
  const backend = options.backend ?? new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(options.simWorker ? { startSimWorker: () => new MessageChannel().port1 } : {}),
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  if (options.indexedDb) container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const importer = options.importer(container.get(PART_BUNDLE_LOADER));
  container.rebind(MODEL_IMPORTER).toConstantValue(importer);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: options.canvasWidth ?? 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const frame = async (): Promise<void> => {
    const callback = scheduled;
    if (!callback && options.missingFrameThrows) throw new Error("no frame is scheduled");
    scheduled = null;
    callback?.(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { editor, backend, frame, importer };
}

export function usersFile(name: string, parts: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...parts,
      "",
    ].join("\n"),
  );
}

export async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), {
    timeout: IMPORT_TIMEOUT_MS,
  });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function hoverSettled({ editor, frame }: FramedEditor): Promise<void> {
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

export async function settledAt(started: FramedEditor, x: number, z: number) {
  started.backend.aim(x, z);
  await hoverSettled(started);
  const { hover, snap } = started.editor.snapshot();
  const pose = hover?.placement?.pose;
  return { pose: pose ? [pose.x, pose.z] : null, snap: snap?.state ?? null };
}
