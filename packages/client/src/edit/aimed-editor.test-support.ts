import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import type { ConnectionSolver } from "@brr/domain";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { BodyIndex } from "../connect/body-index.ts";
import { NO_ENGINE_MODULES, type EngineModuleSources } from "../engine/engine-modules.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { BODY_INDEX, CONNECTION_SOLVER, EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import type { IEditor } from "./editor.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const RAY_HEIGHT_LDU = 10_000;
const VIEW_HALF_WIDTH_LDU = 4_000;
const VIEW_HALF_HEIGHT_LDU = 3_000;
const NDC_X = 0;
const NDC_Y = 1;
const IMPORT_TIMEOUT_MS = 60_000;
const USERS_LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

export class AimedBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  private readonly ndc = new Float64Array(2);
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
  setHoverBoxes(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setPlanOverlays(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    this.ndc[NDC_X] = ndcX;
    this.ndc[NDC_Y] = ndcY;
    this.rayThroughNdc(this.ndc, out);
  }
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    out[0] = this.aimX + (ndc[NDC_X] ?? 0) * VIEW_HALF_WIDTH_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - (ndc[NDC_Y] ?? 0) * VIEW_HALF_HEIGHT_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  forceTier(): void {}
  setFarModel(): void {}
}

export type AimedEngine = "TypeScript volumes" | "layout module";

async function engineModules(engine: AimedEngine): Promise<EngineModuleSources> {
  if (engine === "TypeScript volumes") return NO_ENGINE_MODULES;
  return { layout: { bytes: await engineModuleBytes("layout") }, compiler: null };
}

export async function startAimedEditor(engine: AimedEngine = "TypeScript volumes"): Promise<{
  editor: IEditor;
  backend: AimedBackend;
  bodies: BodyIndex;
  solver: ConnectionSolver;
}> {
  const backend = new AimedBackend();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await engineModules(engine),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  if (engine === "layout module") {
    await vi.waitFor(() => expect(editor.snapshot().engine.layout.state).not.toBe("loading"), {
      timeout: IMPORT_TIMEOUT_MS,
    });
  }
  return {
    editor,
    backend,
    bodies: container.get(BODY_INDEX),
    solver: container.get(CONNECTION_SOLVER),
  };
}

export async function importUsersBricks(
  editor: IEditor,
  name: string,
  bricks: ReadonlyArray<string>,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    [`0 ${name}, a user's own model`, `0 Name: ${name}`, USERS_LICENSE, ...bricks, ""].join("\n"),
  );
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), {
    timeout: IMPORT_TIMEOUT_MS,
  });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}
