import {
  ASSET_FETCHER,
  BUNDLE_MANIFEST_FILE,
  CATALOG_API_BASE_URL,
  DEFAULT_BUNDLE_MANIFEST_FILE,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
} from "@brr/catalog";
import { BundleIndex, OMR_SETS_FORMAT, Palette, type OmrSetsFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { importRef, pieceOfRef, PIECE_REF_PREFIX } from "@brr/schema/world";
import { renderThumbnail, THUMBNAIL_PX } from "@brr/catalog/thumbnail";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import type { EditorSnapshot, IEditor } from "../edit/editor.ts";
import {
  TRACK_BLUEPRINT_GROUP,
  TRACK_BLUEPRINT_PREFIX,
  TRACK_PIECE_GROUP,
  TRACK_PIECE_PREFIX,
  trackToolId,
} from "../edit/track-edit-session.ts";
import { heldItem } from "../edit/held-item.ts";
import type { MeshCounts } from "../edit/mesh-progress.ts";
import { loadCatalogItem } from "./catalog-item.test-support.ts";
import type { CatalogRow } from "./catalog-results.ts";
import { catalogItemOf } from "./catalog-listing.ts";
import { YOUR_MODELS } from "./library-shelves.ts";
import type { SetAssemblyView } from "./set-assemblies.ts";
import type { CatalogItemView } from "./placeable-catalog.ts";
import type { OmrModelView, OmrSetView } from "./omr-set-index.ts";
import {
  COMMAND_CATALOG_SEARCH,
  COMMAND_LIBRARY_PART_SEARCH,
  COMMAND_OMR_SET_SEARCH,
  COMMAND_PALETTE_SEARCH,
  CONNECTOR_TABLES,
  EDITOR,
  HOTBAR,
  LAYER_SERVICE,
  LIBRARY_FILTER_STORE,
  LIBRARY_PART_INDEX_SOURCE,
  LIBRARY_PART_PLACER,
  MODEL_IMPORTER,
  OMR_SET_PLACER,
  ASSEMBLY_PLACER,
  PALETTE_DRAG,
  PALETTE_MEMORY,
  PALETTE_MEMORY_STORE,
  PALETTE_PREFETCH,
  PALETTE_SEARCH,
  PALETTE_THUMBNAILS,
  PLACEABLE_CATALOG,
  THUMBNAIL_RENDERER,
} from "../tokens.ts";
import { CATALOG_SEARCH_DEBOUNCE_MS } from "./catalog-search.ts";
import { LibraryFilters, type ILibraryFilterStore } from "./library-filters.ts";
import type { PaletteTab } from "./palette-index.ts";
import { PaletteCatalog, type PaletteCatalogSnapshot } from "./palette-catalog.ts";
import { EMPTY_PALETTE_MEMORY } from "./palette-memory.ts";
import type { IPaletteSearch, PaletteSearchSnapshot, PaletteSection } from "./palette-search.ts";
import type { ItemThumbnail } from "./thumbnail-scene.ts";
import type { IThumbnailRenderer } from "./worker-thumbnails.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { IModelImporter } from "../import/worker-model-importer.ts";
import type { ICommandPaletteSearch } from "../commands/command-palette-search.ts";
import type {
  BlueBrickLayout,
  LayoutFileInput,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
  ImportResult,
  LayoutPart,
  ModelPiece,
  RollingDiagnosticsRows,
  StudioSource,
} from "@brr/import";
import type { AssembledFileText, ChosenFileText, BundleLod } from "@brr/schema/bundle";
import {
  declareOutsideParts,
  InThreadModelImporter,
  pinnedMirror,
} from "../import/in-thread-importer.test-support.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";

const TRACK_ITEM_ID = trackToolId("ldraw:74746");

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
const PARTS_INDEX_WAIT = { timeout: 30_000 };
const PART_LOAD_WAIT = { timeout: 30_000 };
const STRAIGHT_9V = "74746";
const BASEPLATE_32 = "3811";
const GREEN_BASEPLATE = "ldraw:3811@2";
const CROSSROADS = "ldraw:44343p03@72";
const SET = "omr:7936-1";
const UNSEATED_SET_NAME = "10016-1";
const UNPLACEABLE_SET = `omr:${UNSEATED_SET_NAME}`;
const WHITE = 15;
const MADE_IN_WHITE = [
  "ldraw:4186",
  "ldraw:3811",
  "ldraw:3857",
  "ldraw:3867",
  "ldraw:4187",
  "ldraw:3865",
];
const NOT_MADE_IN_WHITE = ["ldraw:3334", "ldraw:3497"];
const RED = 4;
const BRICK_2_X_4 = "3001";
const WORKER_UNREACHABLE = "the import worker is unreachable";
const PUBLISHED_KEY = "0123456789abcdef";
const PUBLISHED_MANIFEST = `manifest.${PUBLISHED_KEY}.json`;
const CATALOG_WORKER = "https://catalog.test";
const PALETTE_FILE = new URL("../../../../tools/asset-pipeline/palette.json", import.meta.url);
const PINNED_OMR = new URL("../../../../.cache/omr/", import.meta.url);
const MY_WAGONS_FILE = "my-container-and-tank-wagons.ldr";
const MY_WAGONS_ROOF = "ldraw:3048a";
const MY_WAGONS = new URL(`../../../import/test-data/${MY_WAGONS_FILE}`, import.meta.url);

async function myWagons(): Promise<Uint8Array> {
  declareOutsideParts(MY_WAGONS_FILE, [MY_WAGONS_ROOF]);
  return readFile(MY_WAGONS);
}

class BundleDirectoryFetcher implements IAssetFetcher {
  readonly paths: string[] = [];

  async bytes(path: string): Promise<ArrayBuffer> {
    this.paths.push(path);
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    this.paths.push(path);
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class OmrIndexFetcher extends BundleDirectoryFetcher {
  constructor(
    private readonly indexPath: string,
    private readonly index: OmrSetsFile,
  ) {
    super();
  }

  override async text(path: string): Promise<string> {
    return path === this.indexPath ? JSON.stringify(this.index) : super.text(path);
  }
}

class RefusingFetcher extends BundleDirectoryFetcher {
  constructor(private readonly refused: (path: string) => boolean) {
    super();
  }

  override async bytes(path: string): Promise<ArrayBuffer> {
    if (this.refused(path)) throw new TypeError(`Failed to fetch ${path}`);
    return super.bytes(path);
  }

  override async text(path: string): Promise<string> {
    if (this.refused(path)) throw new TypeError(`Failed to fetch ${path}`);
    return super.text(path);
  }
}

function isMeshPack(path: string): boolean {
  return path.includes("/mesh-pack-");
}

function isPartMesh(part: string): (path: string) => boolean {
  return (path) => path.startsWith(`standard/${part}.`) && path.endsWith(".glb");
}

const isSetPartMesh = isPartMesh("53401");

class UnseatedSetFetcher extends BundleDirectoryFetcher {
  constructor(private readonly setName: string) {
    super();
  }

  override async text(path: string): Promise<string> {
    const text = await super.text(path);
    if (!path.endsWith("manifest.json")) return text;
    const manifest = JSON.parse(text) as { models?: Array<{ name: string; lattice: unknown }> };
    for (const model of manifest.models ?? []) {
      if (model.name === this.setName) model.lattice = null;
    }
    return JSON.stringify(manifest);
  }
}

class PublishedBundleFetcher extends BundleDirectoryFetcher {
  override async text(path: string): Promise<string> {
    return super.text(path.replace(PUBLISHED_MANIFEST, DEFAULT_BUNDLE_MANIFEST_FILE));
  }
}

class PublishedBeforeTrackBrushes extends BundleDirectoryFetcher {
  override async text(path: string): Promise<string> {
    const text = await super.text(path);
    if (!path.endsWith(`/${DEFAULT_BUNDLE_MANIFEST_FILE}`)) return text;
    const manifest: Record<string, unknown> = JSON.parse(text);
    return JSON.stringify(
      Object.fromEntries(Object.entries(manifest).filter(([key]) => key !== "trackBrushes")),
    );
  }
}

class HeadlessBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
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
  placeFitGhost(): void {}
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
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(_ndcX: number, _ndcY: number, out: Float64Array): void {
    out[0] = this.aimX;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(0, 0, out);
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

class RecordingThumbnailRenderer implements IThumbnailRenderer {
  readonly drawn: Array<{
    readonly thumbnail: ItemThumbnail;
    readonly detailedMeshes: MeshCounts;
  }> = [];

  constructor(private readonly editor: IEditor) {}

  async renderThumbnail(thumbnail: ItemThumbnail): Promise<string> {
    this.drawn.push({
      thumbnail,
      detailedMeshes: this.editor.snapshot().meshes.detailedPartMeshes,
    });
    return `thumbnail-${this.drawn.length}`;
  }
}

const PNG_SIGNATURE_BYTES = 8;
const PNG_CHUNK_OVERHEAD_BYTES = 12;
const RGBA = 4;

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const [toLeft, toUp, toUpLeft] = [left, up, upLeft].map((value) => Math.abs(estimate - value));
  if ((toLeft ?? 0) <= (toUp ?? 0) && (toLeft ?? 0) <= (toUpLeft ?? 0)) return left;
  return (toUp ?? 0) <= (toUpLeft ?? 0) ? up : upLeft;
}

function decodedPng(png: Buffer): Uint8Array {
  const idat: Buffer[] = [];
  for (let at = PNG_SIGNATURE_BYTES; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      idat.push(png.subarray(at + 8, at + 8 + length));
    at += length + PNG_CHUNK_OVERHEAD_BYTES;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = THUMBNAIL_PX * RGBA;
  const out = new Uint8Array(stride * THUMBNAIL_PX);
  for (let y = 0; y < THUMBNAIL_PX; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i++) {
      const left = i >= RGBA ? (out[y * stride + i - RGBA] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + i] ?? 0) : 0;
      const upLeft = y > 0 && i >= RGBA ? (out[(y - 1) * stride + i - RGBA] ?? 0) : 0;
      const predictor = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, upLeft)][filter];
      out[y * stride + i] = ((raw[y * (stride + 1) + 1 + i] ?? 0) + (predictor ?? 0)) % 256;
    }
  }
  return out;
}

function differingPixels(a: Uint8Array, b: Uint8Array): number {
  let differing = 0;
  for (let p = 0; p < a.length; p += RGBA) {
    if (a.subarray(p, p + RGBA).some((value, k) => value !== b[p + k])) differing++;
  }
  return differing;
}

function meshesIn(meshes: MeshCounts | undefined): boolean {
  return meshes !== undefined && meshes.wanted > 0 && meshes.loaded === meshes.wanted;
}

async function startEditor(configure: (container: Container) => void = () => {}) {
  const fetcher = new BundleDirectoryFetcher();
  const backend = new HeadlessBackend();
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  configure(container);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const manifest = await container.get(PART_BUNDLE_LOADER).loadManifest("standard");
  return { container, editor, backend, fetcher, manifest };
}

function hitKeys(snapshot: PaletteSearchSnapshot): ReadonlyArray<string> {
  return snapshot.hits.map((hit) => hit.entry.key);
}

function sectionOf(search: IPaletteSearch, category: PaletteSection["category"]): PaletteSection {
  const found = search.snapshot().sections.find((section) => section.category === category);
  if (!found) throw new Error(`the palette shows no ${category} section`);
  return found;
}

function rowKeys(rows: PaletteSection["rows"]): ReadonlyArray<string> {
  return rows.map((row) => row.entry.key);
}

function capabilities({ draggable, toggleable, listedUnder }: CatalogItemView) {
  return { draggable, toggleable, listedUnder };
}

function foundItems(search: ICommandPaletteSearch, query: string): ReadonlyArray<string> {
  return search
    .snapshot()
    .find(query, () => true)
    .flatMap((result) => (result.kind === "item" ? [result.item.id] : []));
}

function themeOf(row: CatalogRow): ReadonlyArray<string> | undefined {
  switch (row.kind) {
    case "item":
      return row.row.entry.items[0]?.theme;
    case "unplaceable":
      return row.model.item.theme;
    case "set":
      return row.set.theme;
    case "part":
    case "assembly":
      return undefined;
    default: {
      const unhandled: never = row;
      throw new Error(`unhandled row ${String(unhandled)}`);
    }
  }
}

function foundParts(search: ICommandPaletteSearch, query: string): ReadonlyArray<string> {
  return search
    .snapshot()
    .find(query, () => true)
    .flatMap((result) => (result.kind === "part" ? [result.hit.part.id] : []));
}

function idleOnCue(): { readonly waiting: () => number; readonly give: () => void } {
  const waiting: Array<() => void> = [];
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => waiting.push(callback));
  return {
    waiting: () => waiting.length,
    give: () => {
      for (const callback of waiting.splice(0)) callback();
    },
  };
}

function titleOf(row: CatalogRow | undefined): string {
  switch (row?.kind) {
    case "part":
      return row.hit.part.title;
    case "item":
      return row.row.entry.title;
    case "set":
      return row.set.name;
    case "assembly":
      return row.assembly.title;
    default:
      return "";
  }
}

function libraryIds(search: IPaletteSearch): ReadonlyArray<string> {
  return search.snapshot().library?.hits.map((hit) => hit.part.id) ?? [];
}

class UnreachableWorkerImporter implements IModelImporter {
  cancelImports(): void {}

  async warmCompiler(): Promise<void> {}

  async prefetchRecords(): Promise<void> {}

  readonly files: Array<{ readonly name: string; readonly text: string }> = [];

  async importText(name: string, text: string): Promise<ImportResult> {
    this.files.push({ name, text });
    throw new Error(WORKER_UNREACHABLE);
  }

  async importStudio(name: string): Promise<ImportResult> {
    this.files.push({ name, text: "" });
    throw new Error(WORKER_UNREACHABLE);
  }

  async importPiece(name: string, bytes: Uint8Array): Promise<ImportResult> {
    this.files.push({ name, text: new TextDecoder().decode(bytes) });
    throw new Error(WORKER_UNREACHABLE);
  }

  async studioSource(): Promise<StudioSource> {
    throw new Error(WORKER_UNREACHABLE);
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    throw new Error(WORKER_UNREACHABLE);
  }

  async assemblePartFiles(): Promise<ReadonlyArray<AssembledFileText>> {
    throw new Error(WORKER_UNREACHABLE);
  }

  async layoutParts(): Promise<ReadonlyArray<LayoutPart>> {
    throw new Error(WORKER_UNREACHABLE);
  }

  async layoutFrames(): Promise<never> {
    throw new Error(WORKER_UNREACHABLE);
  }

  writeLayout(): Promise<string> {
    return Promise.reject(new Error("this test writes no LDraw files"));
  }

  async blueBrickLayout(): Promise<BlueBrickLayout> {
    throw new Error(WORKER_UNREACHABLE);
  }

  async blueBrickParts(): Promise<BlueBrickPartPlacements> {
    throw new Error(WORKER_UNREACHABLE);
  }
}

class CountingImporter implements IModelImporter {
  cancelImports(): void {}

  async warmCompiler(): Promise<void> {}

  async prefetchRecords(): Promise<void> {}

  readonly files: Array<{ readonly name: string; readonly text: string }> = [];

  constructor(private readonly importer: IModelImporter) {}

  importText(
    name: string,
    text: string,
    ...rest: [
      lod?: BundleLod,
      onPlaced?: Parameters<IModelImporter["importText"]>[3],
      onProgress?: Parameters<IModelImporter["importText"]>[4],
      onBundleParts?: Parameters<IModelImporter["importText"]>[5],
      sourceSha256?: string,
    ]
  ): Promise<ImportResult> {
    this.files.push({ name, text });
    return this.importer.importText(name, text, ...rest);
  }

  importStudio(name: string, bytes: Uint8Array): Promise<ImportResult> {
    return this.importer.importStudio(name, bytes);
  }

  importPiece(name: string, bytes: Uint8Array, piece: ModelPiece): Promise<ImportResult> {
    this.files.push({ name, text: new TextDecoder().decode(bytes) });
    return this.importer.importPiece(name, bytes, piece);
  }

  studioSource(name: string, bytes: Uint8Array): Promise<StudioSource> {
    return this.importer.studioSource(name, bytes);
  }

  rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return this.importer.rollingDiagnostics([]);
  }

  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>> {
    return this.importer.assemblePartFiles(files);
  }

  layoutParts(
    name: string,
    text: string,
    sourceSha256?: string,
  ): Promise<ReadonlyArray<LayoutPart>> {
    return this.importer.layoutParts(name, text, sourceSha256);
  }

  layoutFrames(pieces: Parameters<IModelImporter["layoutFrames"]>[0]) {
    return this.importer.layoutFrames(pieces);
  }

  writeLayout(layout: LayoutFileInput): Promise<string> {
    return this.importer.writeLayout(layout);
  }

  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout> {
    return this.importer.blueBrickLayout(bytes);
  }

  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements> {
    return this.importer.blueBrickParts(bytes, targets);
  }
}

class InMemoryFilterStore implements ILibraryFilterStore {
  private saved = LibraryFilters.DEFAULT;

  load(): LibraryFilters {
    return this.saved;
  }

  save(filters: LibraryFilters): void {
    this.saved = filters;
  }
}

async function searchRestoredOn(tab: PaletteTab): Promise<IPaletteSearch> {
  const store = new InMemoryFilterStore();
  store.save(LibraryFilters.DEFAULT.withTab(tab));
  const { container } = await startEditor((loading) =>
    loading.rebind(LIBRARY_FILTER_STORE).toConstantValue(store),
  );
  return container.get(PALETTE_SEARCH);
}

function workerAnswering(ids: ReadonlyArray<string>): Array<string | null> {
  const asked: Array<string | null> = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    if (url.origin !== CATALOG_WORKER || url.pathname !== `/v1/bundles/${PUBLISHED_KEY}/search`) {
      throw new Error(`unexpected request ${input}`);
    }
    const query = url.searchParams.get("q");
    asked.push(query);
    const results = ids.map((id) => ({
      id,
      label: id,
      section: id === CROSSROADS ? "road" : "baseplates",
      kind: id === CROSSROADS ? "road-plate" : "baseplate",
      file: null,
    }));
    return new Response(JSON.stringify({ manifest: PUBLISHED_KEY, query, results }));
  });
  return asked;
}

function withCatalogWorker(loading: Container): void {
  loading.rebind(ASSET_FETCHER).toConstantValue(new PublishedBundleFetcher());
  loading.rebind(BUNDLE_MANIFEST_FILE).toConstantValue(PUBLISHED_MANIFEST);
  loading.bind(CATALOG_API_BASE_URL).toConstantValue(CATALOG_WORKER);
}

function shownItems(search: IPaletteSearch): ReadonlyArray<string> {
  return search.snapshot().hits.flatMap((hit) => hit.items.map((item) => item.id));
}

function untilNotified(
  source: { subscribe(listener: () => void): () => void },
  holds: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (holds()) {
      resolve();
      return;
    }
    const stop = source.subscribe(() => {
      if (!holds()) return;
      stop();
      resolve();
    });
  });
}

function placedItems(editor: IEditor): ReadonlyArray<string> {
  const { refs, placements } = editor.dump();
  return placements.refId.map((refId) => refs[refId] ?? `unknown ref ${refId}`);
}

class EditorSnapshots implements Pick<IEditor, "snapshot" | "subscribe"> {
  private readonly listeners = new Set<() => void>();

  constructor(private shown: EditorSnapshot) {}

  snapshot(): EditorSnapshot {
    return this.shown;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  show(next: EditorSnapshot): void {
    this.shown = next;
    for (const listener of this.listeners) listener();
  }
}

interface OneCatalogInputChanged {
  readonly input: keyof EditorSnapshot;
  readonly change: (snapshot: EditorSnapshot) => EditorSnapshot;
  readonly shown: (catalog: PaletteCatalogSnapshot) => unknown;
  readonly before: unknown;
  readonly after: unknown;
}

const ONE_CATALOG_INPUT_CHANGED: ReadonlyArray<OneCatalogInputChanged> = [
  {
    input: "trackBrushes",
    change: (snapshot) => ({
      ...snapshot,
      trackBrushes: snapshot.trackBrushes.filter(({ name }) => name !== "RC / Powered Up"),
    }),
    shown: (catalog) => catalog.trackBrushes.map(({ name, color }) => [name, color?.code ?? null]),
    before: [
      ["9V", 72],
      ["9V", 8],
      ["RC / Powered Up", 72],
      ["12V", 7],
      ["4.5V", 7],
      ["Fx Bricks", 72],
    ],
    after: [
      ["9V", 72],
      ["9V", 8],
      ["12V", 7],
      ["4.5V", 7],
      ["Fx Bricks", 72],
    ],
  },
  {
    input: "thirdPartyCatalog",
    change: (snapshot) => ({ ...snapshot, thirdPartyCatalog: [] }),
    shown: (catalog) => catalog.thirdParty.entries("track").map(({ key }) => key),
    before: [
      `${TRACK_PIECE_PREFIX}fxbricks:FxTrackR56`,
      `${TRACK_PIECE_PREFIX}fxbricks:FxTrackR72`,
    ],
    after: [],
  },
  {
    input: "allowThirdParty",
    change: (snapshot) => ({ ...snapshot, allowThirdParty: true }),
    shown: (catalog) => catalog.allowThirdParty,
    before: false,
    after: true,
  },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("palette search over the editor's catalog", () => {
  it("narrows browsing and results to the chosen category while the tabs keep counting every category", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);

    const browsing = search.snapshot();
    expect(browsing.hits).toEqual([]);
    expect(browsing.sections.map((section) => section.category)).toEqual([
      "track",
      "baseplates",
      "road",
      "sets",
    ]);

    search.setTab("road");
    search.setQuery("baseplate");
    const road = search.snapshot();
    expect(road.sections.map((section) => section.category)).toEqual(["road"]);
    expect(road.hits.length).toBeGreaterThan(0);
    expect(road.hits.every((hit) => hit.entry.category === "road")).toBe(true);
    expect(road.counts.get("baseplates")).toBeGreaterThan(0);

    search.setQuery("  ");
    expect(search.snapshot().hits).toEqual([]);
  }, 120_000);

  it("lists the other tabs' matches under the open tab's when the open tab has few matches, and keeps a tab with many matches to its own", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const elsewhereTabs = () => search.snapshot().elsewhereRows.map((group) => group.tab);
    const roadElsewhere = () =>
      search
        .snapshot()
        .elsewhereRows.find((group) => group.tab === "road")
        ?.rows.map((row) => (row.kind === "item" ? row.row.entry.category : row.kind)) ?? [];

    search.setTab("sets");
    search.setQuery("road");
    await vi.waitFor(() => expect(search.snapshot().omrSets?.status).not.toBe("loading"), {
      timeout: 30_000,
    });
    const onSets = {
      road: roadElsewhere(),
      roadCount: search.snapshot().counts.get("road") ?? 0,
    };

    search.setTab("road");
    search.setQuery("road");
    const onRoad = { many: (search.snapshot().counts.get("road") ?? 0) > 5, tabs: elsewhereTabs() };

    search.setTab("all");
    const onAll = elsewhereTabs();

    expect(onSets.road.length).toBe(onSets.roadCount);
    expect(onSets.road.length).toBeGreaterThan(0);
    expect(new Set(onSets.road)).toEqual(new Set(["road"]));
    expect(onRoad).toEqual({ many: true, tabs: [] });
    expect(onAll).toEqual([]);
  }, 120_000);

  it("lists no other tab's matches on the Parts tab while its library search is loading, while the settled Sets tab still lists the Road tab's plates", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const elsewhereTabs = () => search.snapshot().elsewhereRows.map((group) => group.tab);

    search.setTab("parts");
    search.setQuery("road");
    const whileLoading = { library: search.snapshot().library?.status, tabs: elsewhereTabs() };
    await vi.waitFor(() => expect(search.snapshot().library?.status).toBe("ready"), {
      timeout: 30_000,
    });

    search.setTab("sets");
    await vi.waitFor(() => expect(search.snapshot().omrSets?.status).not.toBe("loading"), {
      timeout: 30_000,
    });
    const settledSets = elsewhereTabs();

    expect(whileLoading).toEqual({ library: "loading", tabs: [] });
    expect(settledSets).toContain("road");
  }, 120_000);

  it("lists the default system's pieces and blueprints at once, then only the picked system's pieces and blueprints, while a search, in the library or the find palette, finds every system's pieces, each tagged with its system, and picking one holds it without changing the picked system", async () => {
    const { container, editor } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    search.setTab("track");
    const unpicked = sectionOf(search, "track");
    editor.chooseTrackBrush("rebrickable-theme:66");
    const plastic = sectionOf(search, "track");
    editor.chooseTrackBrush("rebrickable-theme:235");
    const fourAndAHalfVolt = sectionOf(search, "track");
    search.setQuery("powered up");
    const byBrushName = search.snapshot().hits.map((hit) => [hit.entry.key, hit.trackBrush]);
    const foundByBrushName = foundItems(container.get(COMMAND_PALETTE_SEARCH), "powered up");
    search.setQuery("curved");
    const curves = search.snapshot().hits.map((hit) => [hit.entry.key, hit.trackBrush]);
    editor.chooseItem(`${TRACK_PIECE_PREFIX}ldraw:74747`);
    const held = editor.snapshot().track?.held?.item;
    search.setQuery("");
    const afterPick = sectionOf(search, "track");

    expect(unpicked.track?.chosen?.brush).toBe("rebrickable-theme:236");
    expect(rowKeys(unpicked.rows)).toContain(`${TRACK_PIECE_PREFIX}ldraw:74746`);
    expect(rowKeys(plastic.rows)).toEqual([
      `${TRACK_PIECE_PREFIX}ldraw:53401`,
      `${TRACK_PIECE_PREFIX}ldraw:53400`,
      `${TRACK_BLUEPRINT_PREFIX}oval:ldraw:53401`,
    ]);
    expect({
      rows: rowKeys(fourAndAHalfVolt.rows),
      chosen: fourAndAHalfVolt.track?.chosen?.name,
    }).toEqual({
      rows: [
        `${TRACK_PIECE_PREFIX}ldraw:3228bc01`,
        `${TRACK_PIECE_PREFIX}ldraw:3229bc01`,
        `${TRACK_BLUEPRINT_PREFIX}oval:ldraw:3228bc01`,
      ],
      chosen: "4.5V",
    });
    expect(byBrushName).toEqual(
      expect.arrayContaining([
        [`${TRACK_PIECE_PREFIX}ldraw:53401`, "RC / Powered Up"],
        [`${TRACK_PIECE_PREFIX}ldraw:53400`, "RC / Powered Up"],
      ]),
    );
    expect(byBrushName.every(([, brush]) => brush === "RC / Powered Up")).toBe(true);
    expect(foundByBrushName).toEqual(
      expect.arrayContaining([
        `${TRACK_PIECE_PREFIX}ldraw:53401`,
        `${TRACK_PIECE_PREFIX}ldraw:53400`,
      ]),
    );
    expect(curves).toEqual(
      expect.arrayContaining([
        [`${TRACK_PIECE_PREFIX}ldraw:74747`, "9V"],
        [`${TRACK_PIECE_PREFIX}ldraw:53400`, "RC / Powered Up"],
      ]),
    );
    expect(held).toBe("ldraw:74747");
    expect({ chosen: afterPick.track?.chosen?.name, rows: rowKeys(afterPick.rows) }).toEqual({
      chosen: "4.5V",
      rows: [
        `${TRACK_PIECE_PREFIX}ldraw:3228bc01`,
        `${TRACK_PIECE_PREFIX}ldraw:3229bc01`,
        `${TRACK_BLUEPRINT_PREFIX}oval:ldraw:3228bc01`,
      ],
    });
  }, 120_000);

  it("on a bundle published before track brushes, the Track tab asks for no system first and lists every system's track pieces", async () => {
    const { container } = await startEditor((loading) => {
      loading.rebind(ASSET_FETCHER).toConstantValue(new PublishedBeforeTrackBrushes());
    });
    const search = container.get(PALETTE_SEARCH);
    search.setTab("track");
    const { track, rows } = sectionOf(search, "track");

    expect(track).toBe(null);
    expect(rowKeys(rows)).toEqual(
      expect.arrayContaining(
        ["74746", "74747", "75541-f1", "75542-f1", "53401", "53400", "32087"].map(
          (part) => `${TRACK_PIECE_PREFIX}ldraw:${part}`,
        ),
      ),
    );
  }, 120_000);

  it("counts the third-party pieces a search matches while the world leaves third-party track off, and lists them, tagged with their vendor's system, once it's on", async () => {
    const { container, editor } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("R56");
    const off = { hits: hitKeys(search.snapshot()), hidden: search.snapshot().hiddenThirdParty };
    editor.setAllowThirdParty(true);
    const on = search.snapshot();

    expect(off).toEqual({ hits: [], hidden: { count: 1, vendors: ["Fx Bricks"] } });
    expect(on.hiddenThirdParty).toBe(null);
    expect(on.hits.map((hit) => [hit.entry.key, hit.trackBrush])).toEqual([
      [`${TRACK_PIECE_PREFIX}fxbricks:FxTrackR56`, "Fx Bricks"],
    ]);
  }, 120_000);

  it("keeps one search and colour as the tab changes, and brings the tab, search and colour back after a restart", async () => {
    const store = new InMemoryFilterStore();
    const withStore = (loading: Container): void => {
      loading.rebind(LIBRARY_FILTER_STORE).toConstantValue(store);
    };
    const { container } = await startEditor(withStore);
    const search = container.get(PALETTE_SEARCH);

    search.setTab("track");
    search.setQuery(BASEPLATE_32);
    search.chooseColor(WHITE);
    search.setTab("baseplates");
    const baseplates = search.snapshot();

    expect({ query: baseplates.query, color: baseplates.color }).toEqual({
      query: BASEPLATE_32,
      color: WHITE,
    });
    expect(baseplates.hits.map((hit) => [hit.entry.key, hit.chosen?.id])).toEqual([
      ["ldraw:3811", "ldraw:3811@15"],
    ]);

    const restarted = (await startEditor(withStore)).container.get(PALETTE_SEARCH).snapshot();
    expect({
      tab: restarted.tab,
      query: restarted.query,
      color: restarted.color,
      hits: hitKeys(restarted),
    }).toEqual({
      tab: "baseplates",
      query: BASEPLATE_32,
      color: WHITE,
      hits: ["ldraw:3811"],
    });
  }, 120_000);

  it("asks the catalog Worker only for the words a part must have, and keeps none of its hits that a minus rules out, in the library and the find palette", async () => {
    const asked = workerAnswering([GREEN_BASEPLATE, CROSSROADS]);
    const { container } = await startEditor(withCatalogWorker);
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const findWorker = container.get(COMMAND_CATALOG_SEARCH);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const query = `${BASEPLATE_32} -green`;

    library.setQuery(query);
    find.search(query);
    await vi.advanceTimersByTimeAsync(CATALOG_SEARCH_DEBOUNCE_MS);
    await untilNotified(library, () => library.snapshot().status !== "searching");
    await untilNotified(find, () => findWorker.view().status !== "searching");

    expect([library.snapshot().status, findWorker.view().status]).toEqual(["ready", "ready"]);
    expect(asked).toEqual([BASEPLATE_32, BASEPLATE_32]);
    expect(shownItems(library)).toContain(CROSSROADS);
    expect(shownItems(library)).toContain("ldraw:3811@15");
    expect(shownItems(library)).not.toContain(GREEN_BASEPLATE);
    expect(foundItems(find, query)).toContain(CROSSROADS);
    expect(foundItems(find, query)).not.toContain(GREEN_BASEPLATE);
  }, 120_000);

  it("lists a set that can't be placed where a query or a favourite matches it on All, Sets and Favourites, never among the hits, and not on another tab or without a query", async () => {
    const { container } = await startEditor((loading) => {
      loading.rebind(ASSET_FETCHER).toConstantValue(new UnseatedSetFetcher(UNSEATED_SET_NAME));
    });
    const search = container.get(PALETTE_SEARCH);
    const unplaceable = (): ReadonlyArray<string> =>
      search.snapshot().unplaceable.map(({ item }) => item.id);

    const browsing = unplaceable();
    search.setQuery("tanker");
    const all = unplaceable();
    const hits = hitKeys(search.snapshot());
    search.setTab("sets");
    const sets = unplaceable();
    search.setTab("road");
    const road = unplaceable();
    search.setTab("all");
    search.setQuery("#10016");
    const byNumber = unplaceable();
    search.setQuery("");
    search.setTab("favorites");
    const notFavourite = unplaceable();
    container.get(PALETTE_MEMORY).toggleFavorite(UNPLACEABLE_SET);
    const favourite = unplaceable();

    expect(hits).not.toContain(UNPLACEABLE_SET);
    expect({ browsing, all, sets, road, byNumber, notFavourite, favourite }).toEqual({
      browsing: [],
      all: [UNPLACEABLE_SET],
      sets: [UNPLACEABLE_SET],
      road: [],
      byNumber: [UNPLACEABLE_SET],
      notFavourite: [],
      favourite: [UNPLACEABLE_SET],
    });
  }, 120_000);

  it("shelves a user's own train first under Your models, then the sets by Rebrickable theme and by their own track and rolling stock, for browsing", async () => {
    const { container, editor } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const search = container.get(PALETTE_SEARCH);
    expect(
      await editor.importModelFile({
        name: "my-container-and-tank-wagons.ldr",
        bytes: await myWagons(),
      }),
    ).toBe(true);
    const wagons = editor.snapshot().modelImport?.item;
    search.setTab("sets");

    expect(
      sectionOf(search, "sets").shelves.map((shelf) => [
        shelf.label,
        [
          ...shelf.rows.flatMap((row) => row.items.map((item) => item.id)),
          ...shelf.unplaceable.map((model) => `${model.item.id} (not placeable)`),
        ],
      ]),
    ).toEqual([
      ["Your models", [wagons]],
      ["Modular Buildings", ["omr:10264-1", "omr:10185-1", "omr:10190-1", "omr:10218-1"]],
      ["Stations", ["omr:7936-1", "omr:2150-1", "omr:4554-1", "omr:10128-1"]],
      [
        "Trains",
        [
          "omr:4555-1",
          "omr:10133-1",
          "omr:10014-1",
          "omr:10020-1",
          "omr:10022-1_Dining-Car",
          "omr:10025-1_Baggage-Car",
          "omr:10205-1",
          "omr:10013-1",
          "omr:10016-1",
          "omr:10017-1",
        ],
      ],
    ]);
  }, 120_000);

  it("finds the Draw track entry in Find by the part number of a piece it lays, and not by an unrelated part, while the library finds the piece itself", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);

    search.setQuery(STRAIGHT_9V);
    expect(foundItems(find, STRAIGHT_9V)).toContain(TRACK_ITEM_ID);
    expect(hitKeys(search.snapshot())).toContain(`${TRACK_PIECE_PREFIX}ldraw:${STRAIGHT_9V}`);
    expect(hitKeys(search.snapshot())).not.toContain(TRACK_ITEM_ID);
    expect(foundItems(find, BASEPLATE_32)).not.toContain(TRACK_ITEM_ID);
  }, 120_000);
});

describe("palette catalog", () => {
  it.each(ONE_CATALOG_INPUT_CHANGED)(
    "re-indexes on an editor update that changes only its $input, rather than skipping it as an update that leaves its inputs alone",
    async ({ change, shown, before, after }) => {
      const { editor } = await startEditor();
      const snapshots = new EditorSnapshots(editor.snapshot());
      const catalog = new PaletteCatalog(snapshots);
      const indexed = shown(catalog.snapshot());
      let updates = 0;
      catalog.subscribe(() => {
        updates += 1;
      });
      snapshots.show(change(snapshots.snapshot()));

      expect({ indexed, updates, reindexed: shown(catalog.snapshot()) }).toEqual({
        indexed: before,
        updates: 1,
        reindexed: after,
      });
    },
    120_000,
  );
});

describe("find palette", () => {
  it("ranks parts on the palette's own index and opens on the recents the palette memory keeps", async () => {
    const { container } = await startEditor();
    container.rebind(PALETTE_MEMORY_STORE).toConstantValue({
      load: () => ({ ...EMPTY_PALETTE_MEMORY, recents: [CROSSROADS, GREEN_BASEPLATE] }),
      save: () => {},
    });
    const search = container.get(COMMAND_PALETTE_SEARCH);

    expect(foundItems(search, "")).toEqual([CROSSROADS, GREEN_BASEPLATE]);
    expect(foundItems(search, STRAIGHT_9V)).toContain(TRACK_ITEM_ID);
    container.get(PALETTE_MEMORY).forgetRecents();
    expect(foundItems(search, "")).toEqual([]);
  }, 120_000);

  it("upgrades palette memory from before named track systems once track is offered, dropping track entries whose item no longer exists and keeping the rest", async () => {
    const { container } = await startEditor();
    const saved: unknown[] = [];
    container.rebind(PALETTE_MEMORY_STORE).toConstantValue({
      load: () => ({
        version: 1,
        favorites: ["track:lego-9v", GREEN_BASEPLATE, TRACK_ITEM_ID],
        recents: [
          `${TRACK_BLUEPRINT_PREFIX}oval:lego-9v`,
          CROSSROADS,
          `${TRACK_PIECE_PREFIX}ldraw:74746`,
        ],
      }),
      save: (memory: unknown) => saved.push(memory),
    });

    const upgraded = {
      version: 2,
      favorites: [GREEN_BASEPLATE, TRACK_ITEM_ID],
      recents: [CROSSROADS, `${TRACK_PIECE_PREFIX}ldraw:74746`],
    };
    expect(container.get(PALETTE_MEMORY).snapshot()).toEqual(upgraded);
    expect(saved).toEqual([upgraded]);
  }, 120_000);

  it("keeps a favourite toggled before track is offered when it upgrades palette memory from before named track systems, and saves the old version until the upgrade", async () => {
    const saved: unknown[] = [];
    let beforeTrack: { readonly trackTools: number; readonly saved: unknown[] } | null = null;
    const { container } = await startEditor((loading) => {
      loading.rebind(PALETTE_MEMORY_STORE).toConstantValue({
        load: () => ({ version: 1, favorites: ["track:lego-9v"], recents: [] }),
        save: (memory: unknown) => saved.push(memory),
      });
      loading.get(PALETTE_MEMORY).toggleFavorite(GREEN_BASEPLATE);
      beforeTrack = {
        trackTools: loading.get(EDITOR).snapshot().trackTools.length,
        saved: [...saved],
      };
    });

    const upgraded = { version: 2, favorites: [GREEN_BASEPLATE], recents: [] };
    expect({
      beforeTrack,
      memory: container.get(PALETTE_MEMORY).snapshot(),
      lastSaved: saved.at(-1),
    }).toEqual({
      beforeTrack: {
        trackTools: 0,
        saved: [{ version: 1, favorites: ["track:lego-9v", GREEN_BASEPLATE], recents: [] }],
      },
      memory: upgraded,
      lastSaved: upgraded,
    });
  }, 120_000);

  it("asks the catalog Worker for its own query beside the library's, and lists the Worker's hits after its own matches once they arrive", async () => {
    const asked = workerAnswering([GREEN_BASEPLATE]);
    const { container } = await startEditor(withCatalogWorker);
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const findWorker = container.get(COMMAND_CATALOG_SEARCH);
    expect(await container.get(LIBRARY_PART_INDEX_SOURCE).index()).not.toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    library.setQuery(BASEPLATE_32);
    find.search("crossroads");
    const local = foundItems(find, "crossroads");
    await vi.advanceTimersByTimeAsync(CATALOG_SEARCH_DEBOUNCE_MS);
    await untilNotified(library, () => library.snapshot().status !== "searching");
    await untilNotified(find, () => findWorker.view().status !== "searching");

    expect([library.snapshot().status, findWorker.view().status]).toEqual(["ready", "ready"]);
    expect(asked).toEqual([BASEPLATE_32, "crossroads"]);
    expect(local).toContain(CROSSROADS);
    expect(local).not.toContain(GREEN_BASEPLATE);
    expect(foundItems(find, "crossroads")).toEqual([...local, GREEN_BASEPLATE]);
  }, 120_000);
});

describe("palette colour and favourites", () => {
  it("folds baseplates not made in the chosen colour away, keeps showing every colour where it isn't offered, and lets search fall back to another colour", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);

    search.chooseColor(WHITE);
    const baseplates = sectionOf(search, "baseplates");
    expect(baseplates.colors.current).toBe(WHITE);
    expect(rowKeys(baseplates.rows)).toEqual(MADE_IN_WHITE);
    expect(baseplates.rows.find((row) => row.entry.key === "ldraw:3811")?.chosen?.id).toBe(
      "ldraw:3811@15",
    );
    expect(rowKeys(baseplates.unmade)).toEqual(NOT_MADE_IN_WHITE);
    expect(baseplates.unmade.map((row) => row.chosen)).toEqual([undefined, undefined]);
    expect(baseplates.unmade.every((row) => row.preview !== undefined)).toBe(true);
    expect(sectionOf(search, "road").colors.current).toBeNull();
    expect(sectionOf(search, "road").unmade).toEqual([]);

    search.setQuery(BASEPLATE_32);
    expect(search.snapshot().hits[0]?.chosen?.id).toBe("ldraw:3811@15");
    search.setQuery("3334");
    const [notInWhite] = search.snapshot().hits;
    expect(notInWhite?.entry.key).toBe("ldraw:3334");
    expect(notInWhite?.chosen).toBeDefined();
    expect(notInWhite?.chosen?.color?.code).not.toBe(WHITE);

    search.chooseColor(null);
    expect(search.snapshot().color).toBeNull();
    expect(sectionOf(search, "baseplates").unmade).toEqual([]);
  }, 120_000);

  it("lists only favourite entries under the favourites tab, with or without a query, and counts them", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const memory = container.get(PALETTE_MEMORY);
    memory.toggleFavorite("ldraw:3811");

    search.setTab("favorites");
    expect(hitKeys(search.snapshot())).toEqual(["ldraw:3811"]);
    memory.toggleFavorite(SET);
    expect(hitKeys(search.snapshot()).toSorted()).toEqual(["ldraw:3811", SET].toSorted());
    expect(search.snapshot().counts.get("favorites")).toBe(2);
    expect(search.snapshot().sections).toEqual([]);
    search.setQuery(BASEPLATE_32);
    expect(hitKeys(search.snapshot())).toEqual(["ldraw:3811"]);
    expect(search.snapshot().counts.get("favorites")).toBe(1);
  }, 120_000);
});

describe("palette prefetch", () => {
  it("fetches a set's record when the pointer rests on it or it takes focus, and not when the pointer passes over it", async () => {
    const { container, fetcher, manifest } = await startEditor();
    const prefetch = container.get(PALETTE_PREFETCH);
    const record = (name: string): string =>
      `standard/${manifest.models.find((model) => model.name === name)?.file}`;
    const [passed, rested, focused] = ["7936-1", "2150-1", "4554-1"].map(record);
    expect(fetcher.paths).not.toContain(passed);
    expect(fetcher.paths).not.toContain(rested);
    expect(fetcher.paths).not.toContain(focused);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    prefetch.pointerEnter("omr:7936-1");
    prefetch.pointerLeave();
    prefetch.pointerEnter("omr:2150-1");
    await vi.waitFor(() => expect(fetcher.paths).toContain(rested));
    prefetch.focus("omr:4554-1");
    await vi.waitFor(() => expect(fetcher.paths).toContain(focused));
    expect(fetcher.paths).not.toContain(passed);
  }, 120_000);

  it("reads a set's connectors while it holds focus, so picking it places it without waiting", async () => {
    const { container, editor } = await startEditor();
    const tables = container.get(CONNECTOR_TABLES);

    container.get(PALETTE_PREFETCH).focus(SET);
    const set = await loadCatalogItem(container.get(PLACEABLE_CATALOG), SET);
    await vi.waitFor(() => expect(tables.loaded(set)).not.toBeNull(), { timeout: 60_000 });
    editor.chooseItem(SET);

    expect(heldItem(editor.snapshot())).toEqual({ item: SET, tables: "ready", queued: null });
  }, 120_000);

  it("asks for the bundle's two connector packs as the editor starts, so picking a set fetches no other connector file", async () => {
    const connectorFile = /\/(?:connectivity|connectors?)-[^/]+\.json$/u;
    const { editor, fetcher, manifest } = await startEditor();
    const { connectorPacks } = manifest;
    const packs = [connectorPacks?.connectivity.file, connectorPacks?.connectors.file].map(
      (file) => `standard/${file}`,
    );

    await vi.waitFor(() => expect(fetcher.paths).toEqual(expect.arrayContaining(packs)), {
      timeout: 60_000,
    });
    await chosen(editor, SET);

    expect({
      connectorFiles: fetcher.paths.filter((path) => connectorFile.test(path)).toSorted(),
      held: heldItem(editor.snapshot()),
    }).toEqual({
      connectorFiles: packs.toSorted(),
      held: { item: SET, tables: "ready", queued: null },
    });
  }, 120_000);
});

async function drawnThumbnail(item: string): Promise<RecordingThumbnailRenderer> {
  const { container, editor } = await startEditor();
  const renderer = new RecordingThumbnailRenderer(editor);
  container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
  const thumbnails = container.get(PALETTE_THUMBNAILS);
  thumbnails.request(item);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.get(item)).toBe("thumbnail-1"), {
    timeout: 60_000,
  });
  return renderer;
}

async function thumbnailNotDrawn(item: string, refused: (path: string) => boolean) {
  const unhandled: string[] = [];
  const noteUnhandled = (reason: unknown): void => {
    unhandled.push(String(reason));
  };
  process.on("unhandledRejection", noteUnhandled);
  try {
    const { container, editor } = await startEditor((bound) => {
      bound.rebind(ASSET_FETCHER).toConstantValue(new RefusingFetcher(refused));
    });
    const renderer = new RecordingThumbnailRenderer(editor);
    container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
    const thumbnails = container.get(PALETTE_THUMBNAILS);
    thumbnails.request(item);
    await vi.waitFor(() => expect(thumbnails.snapshot().failed.has(item)).toBe(true), {
      timeout: 30_000,
    });
    await new Promise((settle) => setTimeout(settle, 0));
    return {
      drawings: renderer.drawn.length,
      failed: [...thumbnails.snapshot().failed],
      unhandled,
    };
  } finally {
    process.off("unhandledRejection", noteUnhandled);
  }
}

describe("palette thumbnails", () => {
  it("draws the thumbnail of a user's own model in the colours its file defines and in a direct colour, a translucent one included", async () => {
    const { container, editor } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const renderer = new RecordingThumbnailRenderer(editor);
    container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
    const bytes = new TextEncoder().encode(
      [
        "0 My coloured wall",
        "0 Name: my-coloured-wall.ldr",
        "0 !COLOUR My_Pale_Green CODE 21 VALUE #C8E6A0 EDGE #333333",
        "0 !COLOUR My_Tint CODE 501 VALUE #22AA22 EDGE #000000 ALPHA 128",
        "1 21 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 0x2FF8000 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 501 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "",
      ].join("\n"),
    );
    expect(await editor.importModelFile({ name: "my-coloured-wall.ldr", bytes })).toBe(true);
    const item = importRef(createHash("sha256").update(bytes).digest("hex"));
    const thumbnails = container.get(PALETTE_THUMBNAILS);
    thumbnails.request(item);
    await vi.waitFor(
      () => {
        const { urls, failed } = thumbnails.snapshot();
        expect(urls.has(item) || failed.has(item)).toBe(true);
      },
      { timeout: 60_000 },
    );
    const drawn = renderer.drawn.at(-1)?.thumbnail;
    const colorOf = (code: number) => drawn?.colors.find((color) => color.code === code);
    const pixels = drawn ? renderThumbnail(drawn.scene, drawn.colors) : null;

    expect({
      failed: [...thumbnails.snapshot().failed],
      colors: new Set(
        Array.from(drawn?.scene.color ?? [], (code) => {
          const color = colorOf(code);
          return color === undefined ? `unknown ${code}` : `${color.rgb} ${color.alpha}`;
        }),
      ),
      painted: pixels?.some((value, k) => k % RGBA === RGBA - 1 && value > 0) ?? false,
    }).toEqual({
      failed: [],
      colors: new Set(["#c8e6a0 255", "#ff8000 255", "#22aa22 128"]),
      painted: true,
    });
  }, 120_000);

  it("draws a set from the set's own model once its detailed meshes are in, pixel for pixel as the thumbnail the bundle ships for it", async () => {
    const renderer = await drawnThumbnail(SET);
    const manifest = decodedOrThrow(
      decode(
        BundleIndex,
        JSON.parse(await readFile(new URL("standard/manifest.json", bundleRoot), "utf8")),
      ),
      "manifest",
    );
    const file = manifest.thumbnails?.find((thumbnail) => thumbnail.item === SET)?.file ?? "";
    const bundled = decodedPng(await readFile(new URL(`standard/${file}`, bundleRoot)));
    const [drawn] = renderer.drawn;
    const pixels = drawn ? renderThumbnail(drawn.thumbnail.scene, drawn.thumbnail.colors) : null;
    expect({
      drawings: renderer.drawn.length,
      meshesIn: meshesIn(drawn?.detailedMeshes),
      differingPixels: pixels ? differingPixels(pixels, bundled) : null,
    }).toEqual({ drawings: 1, meshesIn: true, differingPixels: 0 });
  }, 120_000);

  it("marks a set as not drawn when its model record can't be fetched, instead of leaving its swatch blank for the session", async () => {
    const drawn = await thumbnailNotDrawn(SET, (path) => path.startsWith("standard/model-7936-1."));
    expect(drawn).toEqual({ drawings: 0, failed: [SET], unhandled: [] });
  }, 120_000);

  it("marks a set as not drawn when one of its part meshes can't be fetched, with no rejection left unhandled", async () => {
    const drawn = await thumbnailNotDrawn(SET, (path) => isMeshPack(path) || isSetPartMesh(path));
    expect(drawn).toEqual({ drawings: 0, failed: [SET], unhandled: [] });
  }, 120_000);

  it("fetches a part mesh that couldn't be fetched again on the set's one retry, draws the set once it's served, and no longer lists the set or the part as not drawn, leaving another item's failed mesh unfetched and listed until that item's own retry", async () => {
    let refusing = true;
    const fetches = { set: 0, baseplate: 0 };
    const isBaseplateMesh = isPartMesh(BASEPLATE_32);
    const { container, editor } = await startEditor((bound) => {
      bound.rebind(ASSET_FETCHER).toConstantValue(
        new RefusingFetcher((path) => {
          if (isMeshPack(path)) return true;
          if (isSetPartMesh(path)) fetches.set++;
          else if (isBaseplateMesh(path)) fetches.baseplate++;
          else return false;
          return refusing;
        }),
      );
    });
    const renderer = new RecordingThumbnailRenderer(editor);
    container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
    const thumbnails = container.get(PALETTE_THUMBNAILS);
    const previews = () => {
      const { urls, failed } = thumbnails.snapshot();
      const { undrawnParts, detailedPartMeshes } = editor.snapshot().meshes;
      return {
        fetches: { ...fetches },
        drawn: Object.fromEntries(urls),
        failed: [...failed].toSorted(),
        undrawnParts: undrawnParts.map(({ part, reason }) => `${part} ${reason}`).toSorted(),
        failedMeshes: detailedPartMeshes.failed,
      };
    };
    thumbnails.request(SET);
    thumbnails.request(GREEN_BASEPLATE);
    await vi.waitFor(() => expect(thumbnails.snapshot().failed.size).toBe(2), {
      timeout: 30_000,
    });
    expect(previews()).toEqual({
      fetches: { set: 1, baseplate: 1 },
      drawn: {},
      failed: [GREEN_BASEPLATE, SET].toSorted(),
      undrawnParts: [`ldraw:${BASEPLATE_32} failed`, "ldraw:53401 failed"],
      failedMeshes: 2,
    });
    refusing = false;
    thumbnails.request(SET);
    await vi.waitFor(
      () =>
        expect(previews()).toEqual({
          fetches: { set: 2, baseplate: 1 },
          drawn: { [SET]: "thumbnail-1" },
          failed: [GREEN_BASEPLATE],
          undrawnParts: [`ldraw:${BASEPLATE_32} failed`],
          failedMeshes: 1,
        }),
      { timeout: 30_000 },
    );
  }, 120_000);

  it("marks a track tool's preview not drawn when a part mesh of one of its pieces can't be fetched, and fetches that mesh again on its one retry, drawing it once it's served", async () => {
    let refusing = true;
    let fetches = 0;
    const { container, editor } = await startEditor((bound) => {
      bound.rebind(ASSET_FETCHER).toConstantValue(
        new RefusingFetcher((path) => {
          if (isMeshPack(path)) return true;
          if (!isSetPartMesh(path)) return false;
          fetches++;
          return refusing;
        }),
      );
    });
    const renderer = new RecordingThumbnailRenderer(editor);
    container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      setTimeout(() => frame(performance.now()), 0),
    );
    const tool = trackToolId("ldraw:53401");
    const thumbnails = container.get(PALETTE_THUMBNAILS);
    const preview = () => {
      const { urls, failed } = thumbnails.snapshot();
      return { fetches, drawn: urls.has(tool), failed: failed.has(tool) };
    };
    const settled = () => {
      const { drawn, failed } = preview();
      return drawn || failed;
    };
    thumbnails.request(tool);
    await vi.waitFor(() => expect(settled()).toBe(true), { timeout: 30_000 });
    const whileRefused = preview();
    refusing = false;
    thumbnails.request(tool);
    await vi.waitFor(() => expect(preview().drawn).toBe(true), { timeout: 30_000 });
    expect({ whileRefused, onceServed: preview() }).toEqual({
      whileRefused: { fetches: 1, drawn: false, failed: true },
      onceServed: { fetches: 2, drawn: true, failed: false },
    });
  }, 120_000);

  it("draws every track piece the library lists, the Fx Bricks curves included once third-party track is on, from its own part in the colour it's laid in", async () => {
    const { container, editor } = await startEditor();
    const renderer = new RecordingThumbnailRenderer(editor);
    container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      setTimeout(() => frame(performance.now()), 0),
    );
    editor.setAllowThirdParty(true);
    const manifest = decodedOrThrow(
      decode(
        BundleIndex,
        JSON.parse(await readFile(new URL("standard/manifest.json", bundleRoot), "utf8")),
      ),
      "manifest",
    );
    const laidColor = new Map(
      manifest.catalogParts.map((part) => [part.id, part.displayColor?.ldraw]),
    );
    const pieces = editor
      .snapshot()
      .catalog.filter((item) => item.id.startsWith(TRACK_PIECE_PREFIX))
      .map((item) => item.id);
    const thumbnails = container.get(PALETTE_THUMBNAILS);
    for (const piece of pieces) thumbnails.request(piece);
    await vi.waitFor(() => expect(thumbnails.snapshot().urls.size).toBe(pieces.length), {
      timeout: 60_000,
    });
    const parts = container.get(PLACEABLE_CATALOG).parts();
    const drawn = pieces.map((piece) => {
      const url = thumbnails.snapshot().urls.get(piece) ?? "";
      const { scene, colors } = renderer.drawn[Number(url.replace("thumbnail-", "")) - 1]
        ?.thumbnail ?? { scene: null, colors: [] };
      const meshAt = scene?.mesh[0];
      const pixels = scene ? renderThumbnail(scene, colors) : new Uint8Array(0);
      const part = parts.find(({ mesh }) => meshAt !== undefined && mesh === scene?.meshes[meshAt]);
      return {
        piece,
        part: part?.id,
        color: scene?.color[0],
        painted: pixels.some((value, k) => k % RGBA === RGBA - 1 && value > 0),
      };
    });

    expect(pieces).toEqual(
      expect.arrayContaining(
        ["74746", "74747", "75541-f1", "75542-f1", "53401", "53400", "32087"]
          .map((part) => `${TRACK_PIECE_PREFIX}ldraw:${part}`)
          .concat(`${TRACK_PIECE_PREFIX}fxbricks:FxTrackR56`),
      ),
    );
    expect(drawn).toEqual(
      pieces.map((piece) => {
        const own = manifest.trackCatalog.pieces.find(
          ({ id }) => `${TRACK_PIECE_PREFIX}${id}` === piece,
        );
        return {
          piece,
          part: own?.part,
          color: laidColor.get(own?.part ?? ""),
          painted: true,
        };
      }),
    );
  }, 120_000);

  it("draws a part in a colour no catalog item offers from that one part, in that colour, once its detailed meshes are in", async () => {
    const renderer = await drawnThumbnail(`ldraw:${STRAIGHT_9V}@${WHITE}`);
    const [drawn] = renderer.drawn;
    expect({
      drawings: renderer.drawn.length,
      meshesIn: meshesIn(drawn?.detailedMeshes),
      partColour: drawn?.thumbnail.scene.color[0],
    }).toEqual({ drawings: 1, meshesIn: true, partColour: WHITE });
  }, 120_000);

  it("draws every track tool and blueprint the library lists from its own brush's parts, in the colour that tool lays them in, so 9V · Dark Grey's are Dark Grey and 12V's oval has its curves", async () => {
    const { container, editor } = await startEditor();
    const renderer = new RecordingThumbnailRenderer(editor);
    container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      setTimeout(() => frame(performance.now()), 0),
    );
    const manifest = decodedOrThrow(
      decode(
        BundleIndex,
        JSON.parse(await readFile(new URL("standard/manifest.json", bundleRoot), "utf8")),
      ),
      "manifest",
    );
    const displayColor = new Map(
      manifest.catalogParts.map((part) => [part.id, part.displayColor?.ldraw]),
    );
    const brushSystems = (system: string): ReadonlyArray<string> =>
      manifest.trackBrushes?.find((brush) => brush.systems.some((entry) => entry === system))
        ?.systems ?? [system];
    const brushParts = (system: string): ReadonlySet<string> =>
      new Set(
        manifest.trackCatalog.pieces
          .filter((piece) => brushSystems(system).includes(piece.system))
          .map((piece) => piece.part),
      );
    const items = editor
      .snapshot()
      .catalog.filter((item) => item.kind === "track" && item.group !== TRACK_PIECE_GROUP)
      .map((item) => item.id);
    const thumbnails = container.get(PALETTE_THUMBNAILS);
    for (const item of items) thumbnails.request(item);
    await vi.waitFor(() => expect(thumbnails.snapshot().urls.size).toBe(items.length), {
      timeout: 60_000,
    });
    const parts = container.get(PLACEABLE_CATALOG).parts();
    const drawn = items.map((item) => {
      const url = thumbnails.snapshot().urls.get(item) ?? "";
      const thumbnail = renderer.drawn[Number(url.replace("thumbnail-", "")) - 1]?.thumbnail;
      const instances = Array.from({ length: thumbnail?.scene.count ?? 0 }, (_, i) => ({
        part: parts.find(
          ({ mesh }) => mesh === thumbnail?.scene.meshes[thumbnail.scene.mesh[i] ?? 0],
        )?.id,
        color: thumbnail?.scene.color[i],
      })).flatMap(({ part, color }) => (part === undefined ? [] : [{ part, color }]));
      const pixels = thumbnail ? renderThumbnail(thumbnail.scene, thumbnail.colors) : null;
      return {
        item,
        parts: new Set(instances.map(({ part }) => part)),
        colors: new Set(instances.map(({ color }) => color)),
        painted: pixels?.some((value, k) => k % RGBA === RGBA - 1 && value > 0) ?? false,
      };
    });

    expect(items).toEqual(
      expect.arrayContaining([
        TRACK_ITEM_ID,
        trackToolId("ldraw:74746@8"),
        trackToolId("ldraw:53401"),
        `${TRACK_BLUEPRINT_PREFIX}oval:ldraw:74746`,
        `${TRACK_BLUEPRINT_PREFIX}passing-siding:ldraw:74746@8`,
      ]),
    );
    expect(drawn).toEqual(
      drawn.map(({ item, parts: drawnParts }) => {
        const tool = item.replace(TRACK_BLUEPRINT_PREFIX, "").replace(/^[^:]+:/u, "");
        const [system = "", variant] = tool.split("@");
        const own = [...drawnParts].filter((part) => brushParts(system).has(part));
        return {
          item,
          parts: new Set(own),
          colors: new Set(
            own.map((part) => (variant === undefined ? displayColor.get(part) : Number(variant))),
          ),
          painted: true,
        };
      }),
    );
    expect(drawn.every(({ parts: drawnParts }) => drawnParts.size >= 2)).toBe(true);
  }, 120_000);
});

describe("palette item capabilities", () => {
  it("marks parts draggable and not toggleable, and each track tool and the pieces and blueprints listed under them toggleable and not draggable, the 32087 crossing, a system with no tool of its own, listed under its brush's 9V tool, and the 4.5V straight listed under its brush's 4.5V tool", async () => {
    const { editor } = await startEditor();
    const { catalog } = editor.snapshot();
    const item = (id: string): CatalogItemView => {
      const found = catalog.find((candidate) => candidate.id === id);
      if (!found) throw new Error(`the catalog has no ${id}`);
      return found;
    };
    const part = { draggable: true, toggleable: false, listedUnder: null };
    const tools = catalog.filter(
      (candidate) =>
        candidate.kind === "track" &&
        candidate.group !== TRACK_PIECE_GROUP &&
        candidate.group !== TRACK_BLUEPRINT_GROUP,
    );
    const toolIds = new Set(tools.map((tool) => tool.id));

    expect(capabilities(item(GREEN_BASEPLATE))).toEqual(part);
    expect(capabilities(item(SET))).toEqual(part);
    expect(tools.map(capabilities)).toEqual(
      tools.map(() => ({ draggable: false, toggleable: true, listedUnder: null })),
    );
    expect(toolIds.has(TRACK_ITEM_ID)).toBe(true);
    const pieces = catalog.filter((candidate) => candidate.id.startsWith(TRACK_PIECE_PREFIX));
    const blueprints = catalog.filter((candidate) =>
      candidate.id.startsWith(TRACK_BLUEPRINT_PREFIX),
    );
    expect(capabilities(item(`${TRACK_PIECE_PREFIX}ldraw:32087`))).toEqual({
      draggable: false,
      toggleable: true,
      listedUnder: TRACK_ITEM_ID,
    });
    expect(capabilities(item(`${TRACK_PIECE_PREFIX}ldraw:3228bc01`))).toEqual({
      draggable: false,
      toggleable: true,
      listedUnder: trackToolId("ldraw:3228bc01"),
    });
    expect(pieces.filter((candidate) => candidate.listedUnder === null)).toEqual([]);
    const listed = [...pieces.filter((candidate) => candidate.listedUnder !== null), ...blueprints];
    expect(pieces.length).toBeGreaterThan(0);
    expect(blueprints.length).toBeGreaterThan(0);
    expect(
      listed.map((candidate) => {
        const { listedUnder, ...rest } = capabilities(candidate);
        return { ...rest, underATool: listedUnder !== null && toolIds.has(listedUnder) };
      }),
    ).toEqual(listed.map(() => ({ draggable: false, toggleable: true, underATool: true })));
    expect(catalog.filter((candidate) => candidate.listedUnder !== null)).toEqual(listed);
  }, 120_000);
});

describe("palette item labels", () => {
  it("gives each item the short label the recent strip shows", async () => {
    const { editor } = await startEditor();
    const { catalog } = editor.snapshot();
    const shortLabel = (id: string): string | undefined =>
      catalog.find((item) => item.id === id)?.shortLabel;

    expect(shortLabel(GREEN_BASEPLATE)).toBe("3811 32×32");
    expect(shortLabel(SET)).toBe("7936-1 Level Crossing");
    expect(shortLabel(TRACK_ITEM_ID)).toBe("9V · Dark Bluish Grey track");
    expect(shortLabel(trackToolId("ldraw:53401"))).toBe("RC / Powered Up track");
    expect(shortLabel(`${TRACK_PIECE_PREFIX}ldraw:74746`)).toBe("Train Track 9V Straight");
    const pieces = catalog.filter((item) => item.id.startsWith(TRACK_PIECE_PREFIX));
    expect(new Set(pieces.map((item) => item.shortLabel)).size).toBe(pieces.length);
  }, 120_000);

  it("names a set's car models by set number, set name and car, never by their file names", async () => {
    const { editor } = await startEditor();
    const label = (id: string): string | undefined =>
      editor.snapshot().catalog.find((item) => item.id === id)?.label;

    expect(label("omr:10022-1_Dining-Car")).toBe(
      "10022-1 Santa Fe Cars - Set II (Dining, Observation, or Sleeping Car), Dining Car (2002)",
    );
    expect(label("omr:10025-1_Baggage-Car")).toBe(
      "10025-1 Santa Fe Cars - Set I (Mail or Baggage Car), Baggage Car (2002)",
    );
    expect(label("omr:10020-1")).toBe("10020-1 Santa Fe Super Chief (2002)");
  }, 120_000);
});

describe("palette drag", () => {
  it("places the dragged item where it is dropped, even before it has loaded, gives back the item picked before, and ignores a drop with no drag", async () => {
    const { container, editor, backend } = await startEditor();
    const drag = container.get(PALETTE_DRAG);
    await chosen(editor, CROSSROADS);

    backend.aim(0, 0);
    drag.start(GREEN_BASEPLATE);
    const pending = editor.snapshot().pendingItem;
    drag.drop(0, 0, 0);
    drag.end();
    const beforeLoad = placedItems(editor);
    await expectWhenNotified(editor, () => expect(editor.snapshot().activeItem).toBe(CROSSROADS));
    expect({ pending, beforeLoad, placed: placedItems(editor) }).toEqual({
      pending: GREEN_BASEPLATE,
      beforeLoad: [],
      placed: [GREEN_BASEPLATE],
    });

    backend.aim(2560, 2560);
    drag.drop(0, 0, 0);
    expect(placedItems(editor)).toEqual([GREEN_BASEPLATE]);
  }, 120_000);

  it("gives back the track tool picked before a palette drop unless the track tool was put down while the dropped item loaded, and still gives back a model picked before", async () => {
    const dropAcross = async (before: string, putDown: boolean) => {
      const { container, editor, backend } = await startEditor();
      const drag = container.get(PALETTE_DRAG);
      await chosen(editor, before);
      backend.aim(0, 0);
      drag.start(GREEN_BASEPLATE);
      const pending = editor.snapshot().pendingItem;
      drag.drop(0, 0, 0);
      drag.end();
      if (putDown) editor.putDownTrack();
      await vi.waitFor(() => expect(placedItems(editor)).toEqual([GREEN_BASEPLATE]));
      await expectWhenNotified(editor, () =>
        expect(editor.snapshot().activeItem).not.toBe(GREEN_BASEPLATE),
      );
      return { pending, mode: editor.snapshot().mode };
    };

    const kept = await dropAcross(TRACK_ITEM_ID, false);
    const putDown = await dropAcross(TRACK_ITEM_ID, true);
    const modelKept = await dropAcross(CROSSROADS, true);
    expect({ kept, putDown, modelKept }).toEqual({
      kept: { pending: GREEN_BASEPLATE, mode: "track" },
      putDown: { pending: GREEN_BASEPLATE, mode: "select" },
      modelKept: { pending: GREEN_BASEPLATE, mode: "place" },
    });
  }, 120_000);

  it("places a library part dragged out by its row where it is dropped, though it is dropped before the part has loaded, and gives back the item picked before; a drag that ends off the layout places nothing", async () => {
    const { container, editor, backend } = await startEditor((loading) =>
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER))),
    );
    const search = container.get(PALETTE_SEARCH);
    const placer = container.get(LIBRARY_PART_PLACER);
    const drag = container.get(PALETTE_DRAG);
    await chosen(editor, CROSSROADS);
    search.setQuery("brick 2 x 4");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    const [hit] = search.snapshot().library?.hits ?? [];
    const red = hit?.colors.find((color) => color.code === RED);
    const other = hit?.colors.find((color) => color.code !== RED);
    if (!hit || !red || !other) throw new Error("the library offers no 2 x 4 brick in two colours");

    backend.aim(0, 0);
    drag.startPick(() => placer.place(hit.part, red));
    drag.drop(0, 0, 0);
    drag.end();
    const beforeLoad = placedItems(editor);
    await vi.waitFor(() => expect(placedItems(editor)).toHaveLength(1), PART_LOAD_WAIT);
    await vi.waitFor(() => expect(editor.snapshot().activeItem).toBe(CROSSROADS), PART_LOAD_WAIT);

    drag.startPick(() => placer.place(hit.part, other));
    drag.end();
    await vi.waitFor(() => expect(placer.view().pending).toBeNull(), PART_LOAD_WAIT);
    const offLayout = { held: editor.snapshot().activeItem, placed: placedItems(editor) };

    expect(await placer.place(hit.part, red)).toMatch(/^import:/);
    expect({ beforeLoad, offLayout }).toEqual({
      beforeLoad: [],
      offLayout: { held: CROSSROADS, placed: [editor.snapshot().activeItem] },
    });
  }, 120_000);
});

describe("hotbar", () => {
  it("gives a part a slot only once it is placed, keeps it through a deselect, and picks it again by slot", async () => {
    const { container, editor, backend } = await startEditor();
    const hotbar = container.get(HOTBAR);
    const drag = container.get(PALETTE_DRAG);
    const slots = (): ReadonlyArray<string> => hotbar.snapshot().slots.map((slot) => slot.item);
    const drop = async (item: string, x: number): Promise<void> => {
      await chosen(editor, item);
      backend.aim(x, 0);
      drag.start(item);
      drag.drop(0, 0, 0);
      drag.end();
      await vi.waitFor(() => expect(slots()).toContain(item), { timeout: 30_000 });
    };

    editor.chooseItem(GREEN_BASEPLATE);
    editor.chooseItem(SET);
    editor.chooseItem(TRACK_ITEM_ID);
    editor.chooseItem(null);
    expect(slots()).toEqual([]);

    await drop(GREEN_BASEPLATE, 0);
    await drop(SET, 1280);
    await drop(CROSSROADS, 2560);
    editor.chooseItem(null);
    editor.chooseItem(GREEN_BASEPLATE);
    expect(slots()).toEqual([GREEN_BASEPLATE, SET, CROSSROADS]);

    hotbar.pick(1);
    expect(editor.snapshot().activeItem).toBe(SET);
    hotbar.pick(5);
    expect(editor.snapshot().activeItem).toBe(SET);
    expect(slots()).toEqual([GREEN_BASEPLATE, SET, CROSSROADS]);
  }, 120_000);
});

describe("parts library", () => {
  it("falls back to the pinned library's single parts on the All tab, ranked by their own titles, without the parts the palette already offers", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);

    search.setQuery("brick 2 x 4");
    expect(search.snapshot().library?.status).toBe("loading");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    expect(search.snapshot().library?.status).toBe("ready");
    const [first] = search.snapshot().library?.hits ?? [];
    expect(first?.part).toMatchObject({ id: BRICK_2_X_4, title: "Brick 2 x 4", category: "Brick" });
    expect(first?.colors.map((color) => color.code)).toContain(RED);

    search.setQuery("baseplate 32 x 32");
    expect(libraryIds(search).length).toBeGreaterThan(0);
    expect(libraryIds(search)).not.toContain(BASEPLATE_32);

    search.setTab("road");
    expect(search.snapshot().library).toBeNull();
  }, 120_000);

  it("shows each typed letter once, with the parts, the sets and the counts all for the same text", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("tr");
    await untilNotified(
      search,
      () =>
        search.snapshot().library?.status === "ready" &&
        search.snapshot().omrSets?.status === "ready",
    );
    const shown: Array<ReadonlyArray<string | undefined>> = [];
    const stop = search.subscribe(() => {
      const { query, library, omrSets } = search.snapshot();
      shown.push([query, library?.query, omrSets?.query]);
    });
    for (const typed of ["tra", "trai", "train"]) search.setQuery(typed);
    stop();

    expect(shown).toEqual(["tra", "trai", "train"].map((typed) => [typed, typed, typed]));
  }, 120_000);

  it("lists the palette's items, the library's parts and the sets in one list ranked by how exactly they match, so a word puts the parts and sets it names above the baseplates it only nearly names, and All counts the list", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const searched = async (query: string) => {
      search.setQuery(query);
      await untilNotified(
        search,
        () =>
          search.snapshot().library?.status !== "loading" &&
          search.snapshot().omrSets?.status !== "loading",
      );
      expect(search.snapshot().library?.status).toBe("ready");
      expect(search.snapshot().omrSets?.status).toBe("ready");
      const { ranked, counts, library, omrSets, hits, unplaceable } = search.snapshot();
      const placeable = ranked.filter(
        (row) => row.kind !== "unplaceable" && (row.kind !== "set" || row.set.models.length > 0),
      );
      return {
        first: ranked[0],
        firstNearMiss: placeable.findIndex((row) => row.quality === "fuzzy"),
        lastExact: placeable.findLastIndex((row) => row.quality === "exact"),
        countsTheList:
          counts.get("all") ===
          hits.length +
            unplaceable.length +
            (library?.total ?? 0) +
            (omrSets?.total ?? 0) +
            ranked.filter((row) => row.kind === "assembly").length,
      };
    };
    const results = [];
    for (const query of ["tree", "trees", "minifig", "signal", "crossing"]) {
      const { first, firstNearMiss, lastExact, countsTheList } = await searched(query);
      results.push({
        query,
        placeableFirst:
          first?.kind === "part" || first?.kind === "item" || first?.kind === "assembly",
        namesIt: titleOf(first)
          .toLowerCase()
          .split(/[^a-z0-9]+/u)
          .some((word) => word.replace(/s$/u, "") === query.replace(/s$/u, "")),
        nearMissesLast: firstNearMiss < 0 || firstNearMiss > lastExact,
        countsTheList,
      });
    }

    expect(results).toEqual(
      ["tree", "trees", "minifig", "signal", "crossing"].map((query) => ({
        query,
        placeableFirst: true,
        namesIt: true,
        nearMissesLast: true,
        countsTheList: true,
      })),
    );
  }, 120_000);

  it("browses the sets of a theme and a part of it on the Sets tab without a query, the palette's and the downloadable ones together, leaves out and counts the sets with no model when asked, and keeps the theme to the Sets tab", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const nineVolt = ["Train", "9V"];
    const listed = async (modelledOnly: boolean) => {
      search.setSetFilter({ modelledOnly, theme: nineVolt });
      await untilNotified(search, () => search.snapshot().omrSets?.status !== "loading");
      expect(search.snapshot().omrSets?.status).toBe("ready");
      const { ranked, browsingSets, omrSets } = search.snapshot();
      return {
        browsingSets,
        palette: ranked.some((row) => row.kind === "item"),
        downloadable: ranked.some((row) => row.kind === "set" && row.set.models.length > 0),
        withoutModel: ranked.filter((row) => row.kind === "set" && row.set.models.length === 0)
          .length,
        hidden: omrSets?.withoutModel ?? 0,
        allNineVolt: ranked.every((row) => nineVolt.every((name, d) => themeOf(row)?.[d] === name)),
      };
    };

    search.setTab("sets");
    const everySet = await listed(false);
    const modelledOnly = await listed(true);
    search.setTab("all");
    search.setQuery("train");
    await untilNotified(search, () => search.snapshot().omrSets?.status !== "loading");
    expect(search.snapshot().omrSets?.status).toBe("ready");
    const otherThemesOnAll = search
      .snapshot()
      .ranked.some((row) => row.kind === "set" && row.set.theme[1] !== "9V");

    expect({ everySet, modelledOnly, otherThemesOnAll }).toEqual({
      everySet: {
        browsingSets: true,
        palette: true,
        downloadable: true,
        withoutModel: everySet.withoutModel,
        hidden: 0,
        allNineVolt: true,
      },
      modelledOnly: {
        browsingSets: true,
        palette: true,
        downloadable: true,
        withoutModel: 0,
        hidden: everySet.withoutModel,
        allNineVolt: true,
      },
      otherThemesOnAll: true,
    });
    expect(everySet.withoutModel).toBeGreaterThan(0);
  }, 120_000);

  it("opens the index of the tab a restart brings back, so the Sets tab offers its themes and the Parts tab its shelves without switching tabs", async () => {
    const sets = await searchRestoredOn("sets");
    await untilNotified(sets, () => {
      const view = sets.snapshot().omrSets;
      return (
        (view?.themes.length ?? 0) > 0 || view?.status === "unavailable" || view?.status === "off"
      );
    });
    expect(sets.snapshot().omrSets?.themes.length).toBeGreaterThan(0);
    const parts = await searchRestoredOn("parts");
    await untilNotified(parts, () => {
      const view = parts.snapshot().library;
      return (
        (view?.shelves.length ?? 0) > 0 || view?.status === "unavailable" || view?.status === "off"
      );
    });
    expect(parts.snapshot().library?.shelves.length).toBeGreaterThan(0);
  }, 120_000);

  it("browses the parts library on its own tab by Rebrickable part category, counts its parts there, and lists only parts when searching on it", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);

    search.setTab("parts");
    await untilNotified(search, () => {
      const view = search.snapshot().library;
      return (
        (view?.shelves.length ?? 0) > 0 || view?.status === "unavailable" || view?.status === "off"
      );
    });
    expect(search.snapshot().library?.shelves.length).toBeGreaterThan(0);
    const browsed = search.snapshot();
    const shelves = browsed.library?.shelves ?? [];
    const names = shelves.map((shelf) => shelf.group ?? "");
    const treeShelf = shelves.find((shelf) => shelf.parts.some((part) => part.id === "3470"));
    search.setQuery("brick 2 x 4");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    expect(search.snapshot().library?.status).toBe("ready");
    const searched = search.snapshot();

    expect({
      inNameOrder: names.every(
        (name, i) => i === 0 || (names[i - 1] ?? "").localeCompare(name, "en") <= 0,
      ),
      treeShelf: treeShelf?.group,
      mostUsedFirst: treeShelf?.parts.every(
        (part, i, parts) => i === 0 || (parts[i - 1]?.uses ?? 0) >= part.uses,
      ),
      browsedCount: browsed.counts.get("parts") === browsed.library?.parts,
      paletteRows: searched.hits.length,
      firstPart: searched.library?.hits[0]?.part.id,
      searchedCount: searched.counts.get("parts") === searched.library?.total,
    }).toEqual({
      inNameOrder: true,
      treeShelf: "Plants & Trees",
      mostUsedFirst: true,
      browsedCount: true,
      paletteRows: 0,
      firstPart: BRICK_2_X_4,
      searchedCount: true,
    });
  }, 120_000);

  it("builds the parts index while the editor is idle once its catalog is listed, so the first search in the library and in Find lists parts at once, a misspelt one included", async () => {
    const { container } = await startEditor();
    const idle = idleOnCue();
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const index = container.get(LIBRARY_PART_INDEX_SOURCE);
    while (index.built() === null) {
      await vi.waitUntil(() => idle.waiting() > 0 || index.built() !== null, PARTS_INDEX_WAIT);
      idle.give();
    }

    library.setQuery("windsceren");
    expect(libraryIds(library)).not.toEqual([]);

    library.setQuery("3470");
    find.search("3470");

    expect(libraryIds(library)).toContain("3470");
    expect(foundParts(find, "3470")).toContain("3470");
  }, 120_000);

  it("gives a search that needs the parts index while it is still being built at idle the index without waiting for more idle time", async () => {
    const { container } = await startEditor();
    const idle = idleOnCue();
    const library = container.get(PALETTE_SEARCH);
    const index = container.get(LIBRARY_PART_INDEX_SOURCE);
    expect(idle.waiting()).toBe(1);
    idle.give();
    await vi.waitUntil(() => idle.waiting() > 0, PARTS_INDEX_WAIT);
    expect(index.built()).toBeNull();

    library.setQuery("3470");
    await index.index();

    expect(libraryIds(library)).toContain("3470");
  }, 120_000);

  it("imports a part while the pointer rests on it, so picking it holds that import without importing it again", async () => {
    let importer: CountingImporter | null = null;
    const { container, editor } = await startEditor((loading) => {
      importer = new CountingImporter(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
      loading.rebind(MODEL_IMPORTER).toConstantValue(importer);
    });
    const counted = importer as CountingImporter | null;
    if (!counted) throw new Error("the importer was not bound");
    const search = container.get(PALETTE_SEARCH);
    const placer = container.get(LIBRARY_PART_PLACER);
    search.setQuery("brick 2 x 4");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    expect(search.snapshot().library?.status).toBe("ready");
    const [hit] = search.snapshot().library?.hits ?? [];
    const red = hit?.colors.find((color) => color.code === RED);
    if (!hit || !red) throw new Error("the library offers no red 2 x 4 brick");

    placer.prepare(hit.part, red);
    await vi.waitFor(() => expect(counted.files).toHaveLength(1));

    expect(await placer.place(hit.part, red)).toMatch(/^import:/);
    expect({
      imported: counted.files,
      held: editor.snapshot().activeItem?.startsWith("import:"),
    }).toEqual({
      imported: [
        { name: "3001 Brick 2 x 4 in Red.ldr", text: "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n" },
      ],
      held: true,
    });
  }, 120_000);

  it("holds a picked part as that part in that colour: named by part and colour, never among the sets, and in one hotbar slot however often it is placed", async () => {
    const { container, editor, backend } = await startEditor((loading) =>
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER))),
    );
    const search = container.get(PALETTE_SEARCH);
    const placer = container.get(LIBRARY_PART_PLACER);
    const hotbar = container.get(HOTBAR);
    const drag = container.get(PALETTE_DRAG);
    const drop = async (item: string, x: number): Promise<void> => {
      await chosen(editor, item);
      backend.aim(x, 0);
      drag.start(item);
      drag.drop(0, 0, 0);
      drag.end();
      await vi.waitFor(() =>
        expect(hotbar.snapshot().slots.some((slot) => slot.pick === item)).toBe(true),
      );
    };
    search.setQuery("brick 2 x 4");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    expect(search.snapshot().library?.status).toBe("ready");
    const [hit] = search.snapshot().library?.hits ?? [];
    const red = hit?.colors.find((color) => color.code === RED);
    if (!hit || !red) throw new Error("the library offers no red 2 x 4 brick");

    expect(await placer.place(hit.part, red)).toMatch(/^import:/);
    const held = editor.snapshot().activeItem;
    if (held === null) throw new Error("the library pick holds nothing");
    await drop(held, 0);
    await drop(GREEN_BASEPLATE, 1280);
    expect(await placer.place(hit.part, red)).toBe(held);
    await drop(held, 2560);
    const searched = shownItems(search);
    search.setQuery("");
    search.setTab("sets");
    const sets = sectionOf(search, "sets").rows.flatMap((row) => row.items.map((item) => item.id));

    expect({
      again: editor.snapshot().activeItem,
      label: editor.snapshot().catalog.find((item) => item.id === held)?.label,
      listed: [...searched, ...sets].includes(held ?? ""),
      slots: hotbar.snapshot().slots.map(({ item, pick }) => [item, pick]),
    }).toEqual({
      again: held,
      label: "3001 Brick 2 × 4, Red",
      listed: false,
      slots: [
        [`ldraw:${BRICK_2_X_4}@${RED}`, held],
        [GREEN_BASEPLATE, GREEN_BASEPLATE],
      ],
    });
  }, 120_000);

  it("hands the editor's import a one-part LDraw file of the picked part in the picked colour, and keeps the failure on that part", async () => {
    const importer = new UnreachableWorkerImporter();
    const { container } = await startEditor((loading) =>
      loading.rebind(MODEL_IMPORTER).toConstantValue(importer),
    );
    const search = container.get(PALETTE_SEARCH);
    const placer = container.get(LIBRARY_PART_PLACER);
    search.setQuery("brick 2 x 4");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    expect(search.snapshot().library?.status).toBe("ready");
    const [hit] = search.snapshot().library?.hits ?? [];
    const red = hit?.colors.find((color) => color.code === RED);
    if (!hit || !red) throw new Error("the library offers no red 2 x 4 brick");

    expect(await placer.place(hit.part, red)).toBeNull();

    expect(importer.files).toEqual([
      { name: "3001 Brick 2 x 4 in Red.ldr", text: "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n" },
    ]);
    expect(placer.view()).toEqual({
      pending: null,
      refused: {
        part: BRICK_2_X_4,
        color: RED,
        reason: `Couldn't import 3001 Brick 2 x 4 in Red.ldr: ${WORKER_UNREACHABLE}.`,
        transient: false,
      },
    });
  }, 120_000);

  it("says a picked part couldn't load, as a failure that passes, when the part library doesn't answer for it", async () => {
    const { container } = await startEditor((loading) =>
      loading.rebind(MODEL_IMPORTER).toConstantValue(
        new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER), undefined, async (url) => {
          if (url.endsWith("/3001.dat")) throw new TypeError("Failed to fetch");
          return pinnedMirror(url);
        }),
      ),
    );
    const search = container.get(PALETTE_SEARCH);
    const placer = container.get(LIBRARY_PART_PLACER);
    search.setQuery("brick 2 x 4");
    await untilNotified(search, () => search.snapshot().library?.status !== "loading");
    expect(search.snapshot().library?.status).toBe("ready");
    const [hit] = search.snapshot().library?.hits ?? [];
    const red = hit?.colors.find((color) => color.code === RED);
    if (!hit || !red) throw new Error("the library offers no red 2 x 4 brick");

    expect(await placer.place(hit.part, red)).toBeNull();
    expect(placer.view().refused).toEqual({
      part: BRICK_2_X_4,
      color: RED,
      reason: "the part library didn't answer for 3001.dat. Try again",
      transient: true,
    });
  }, 120_000);
});

async function pinnedSetFile(
  set: string,
): Promise<{ readonly source: string; readonly bytes: Buffer<ArrayBuffer> }> {
  const palette = decodedOrThrow(
    decode(Palette, JSON.parse(await readFile(PALETTE_FILE, "utf8"))),
    "palette",
  );
  const model = palette.models.find((entry) => `omr:${entry.name}` === set);
  if (!model) throw new Error(`the palette pins no ${set}`);
  return { source: model.source, bytes: await readFile(new URL(model.file, PINNED_OMR)) };
}

describe("assemblies from a set", () => {
  it("finds a set's minifigs by the titles its own file gives them, holds one as a piece of the set's pinned file listed as that assembly, with the set's file listed as the set and nothing under Your models, and holds a second without downloading the set's file again", async () => {
    const { container, editor } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("2150 minifig");
    const found = search
      .snapshot()
      .ranked.flatMap((row): ReadonlyArray<SetAssemblyView> =>
        row.kind === "assembly" ? [row.assembly] : [],
      );
    const [first, second] = found;
    if (first === undefined || second === undefined) {
      throw new Error("fewer than two assemblies of 2150-1 matched");
    }
    const setFile = await pinnedSetFile(first.set);
    const minifigsInFile = [
      ...setFile.bytes.toString("utf8").matchAll(/^0 FILE (.*minifig.*)\.ldr\s*$/gimu),
    ]
      .map(([, name]) => name)
      .toSorted();
    let downloads = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url !== setFile.source) return new Response(null, { status: 404 });
      downloads += 1;
      return new Response(setFile.bytes);
    });
    const placer = container.get(ASSEMBLY_PLACER);

    const placed = await placer.place(first);
    const view = editor.snapshot().catalog.find((item) => catalogItemOf(item) === first.item);
    const held = heldItem(editor.snapshot())?.item === view?.id;
    const placedSecond = await placer.place(second);

    expect({
      titles: found.map((assembly) => assembly.title).toSorted(),
      sets: [...new Set(found.map((assembly) => assembly.setLabel))],
      placed,
      held,
      piece: view?.id.startsWith(PIECE_REF_PREFIX),
      shelf: view?.shelf,
      label: view?.label,
      yours: editor.snapshot().catalog.filter((item) => item.shelf?.id === YOUR_MODELS.id).length,
      wholeFileListedAs: editor
        .snapshot()
        .catalog.filter((item) => item.listing?.kind === "copy")
        .map(catalogItemOf),
      placedSecond,
      downloads,
    }).toEqual({
      titles: minifigsInFile,
      sets: ["2150-1 Train Station (1996)"],
      placed: view?.id,
      held: true,
      piece: true,
      shelf: null,
      label: `${first.title}, from 2150-1 Train Station (1996)`,
      yours: 0,
      wholeFileListedAs: [first.set],
      placedSecond: expect.stringContaining(PIECE_REF_PREFIX),
      downloads: 1,
    });
  }, 120_000);

  it("says a set's assembly couldn't load, as a failure that passes, when its file breaks off mid-download, frees the list, and picks it once the file arrives whole", async () => {
    const { container } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("2150 minifig 2");
    const [minifig] = search
      .snapshot()
      .ranked.flatMap((row): ReadonlyArray<SetAssemblyView> =>
        row.kind === "assembly" ? [row.assembly] : [],
      );
    if (minifig === undefined) throw new Error("no assembly of 2150-1 matched");
    const setFile = await pinnedSetFile(minifig.set);
    let arrivesWhole = false;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url !== setFile.source) return new Response(null, { status: 404 });
      if (arrivesWhole) return new Response(setFile.bytes);
      return new Response(
        new ReadableStream({
          start: (controller) => controller.error(new Error("connection reset")),
        }),
      );
    });
    const placer = container.get(ASSEMBLY_PLACER);

    const brokenOff = await placer.place(minifig);
    const refused = placer.view();
    arrivesWhole = true;
    const placed = await placer.place(minifig);

    expect({ brokenOff, refused, placed, after: placer.view() }).toEqual({
      brokenOff: null,
      refused: {
        pending: null,
        refused: {
          item: minifig.item,
          reason: "its LDraw file couldn't be downloaded: connection reset",
          transient: true,
        },
      },
      placed: expect.stringContaining(PIECE_REF_PREFIX),
      after: { pending: null, refused: null },
    });
  }, 120_000);

  it("lists the named sub-models of a user's own .mpd as assemblies from that file, and holds one as a piece of it seated by its own connectors", async () => {
    const { container, editor } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const bytes = new TextEncoder().encode(
      [
        "0 FILE my-depot.mpd",
        "0 My depot",
        "0 Name: my-depot.mpd",
        "0 Author: lug-layout test",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-cart.ldr",
        "1 16 0 0 80 1 0 0 0 1 0 0 0 1 my-wall.ldr",
        "0 NOFILE",
        "0 FILE my-cart.ldr",
        "0 My cart",
        "0 Name: my-cart.ldr",
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "0 NOFILE",
        "0 FILE my-wall.ldr",
        "0 My wall",
        "0 Name: my-wall.ldr",
        "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "0 NOFILE",
        "",
      ].join("\n"),
    );
    expect(await editor.importModelFile({ name: "my-depot.mpd", bytes })).toBe(true);
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("my depot");
    const found = search
      .snapshot()
      .ranked.flatMap((row): ReadonlyArray<SetAssemblyView> =>
        row.kind === "assembly" ? [row.assembly] : [],
      );
    const cart = found.find((assembly) => assembly.title === "my-cart");
    if (cart === undefined) throw new Error("the depot's cart isn't offered as an assembly");

    const placed = await container.get(ASSEMBLY_PLACER).place(cart);
    const view = editor.snapshot().catalog.find((item) => catalogItemOf(item) === cart.item);

    expect({
      titles: found.map((assembly) => `${assembly.title} ${assembly.parts}`).toSorted(),
      placed,
      held: heldItem(editor.snapshot())?.item === view?.id,
      piece: view?.id.startsWith(PIECE_REF_PREFIX),
      ownSeat: view === undefined ? null : pieceOfRef(view.id)?.seat,
      label: view?.label,
      parts: view?.parts,
    }).toEqual({
      titles: ["my-cart 2", "my-wall 2"],
      placed: view?.id,
      held: true,
      piece: true,
      ownSeat: "own",
      label: `my-cart, from ${cart.setLabel}`,
      parts: 2,
    });
  }, 120_000);
});

const FINISHED = { timeout: 30_000 };

function foundKeys(search: ICommandPaletteSearch, query: string): ReadonlyArray<string> {
  return search
    .snapshot()
    .find(query, () => true)
    .map((result) => {
      switch (result.kind) {
        case "item":
          return `item:${result.item.id}`;
        case "part":
          return `part:${result.hit.part.id}`;
        case "set":
          return `set:${result.set.number}`;
        case "assembly":
          return `assembly:${result.assembly.title}`;
        case "placed":
          return `placed:${result.label}`;
        case "group":
          return `group:${result.name}, ${result.pieces} pieces`;
        case "command":
          return `command:${result.spec.id}`;
        default: {
          const unhandled: never = result;
          throw new Error(`unhandled palette result ${String(unhandled)}`);
        }
      }
    });
}

describe("one search for the library and Find", () => {
  it("lists a set first by its number or name, in the library and in Find, above parts whose keywords mention it, and a set with no model too when its number is typed", async () => {
    const { container } = await startEditor();
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const firsts = async (query: string) => {
      library.setQuery(query);
      find.search(query);
      await vi.waitFor(() => {
        expect(library.snapshot().library?.status).toBe("ready");
        expect(library.snapshot().omrSets?.status).toBe("ready");
        expect(foundKeys(find, query)).toContainEqual(expect.stringMatching(/^(?:set|assembly):/u));
      }, FINISHED);
      return { library: library.snapshot().ranked[0]?.key, find: foundKeys(find, query)[0] };
    };

    expect({
      number: await firsts("10194"),
      name: await firsts("emerald night"),
      noModel: await firsts("10219"),
      assembly: (await firsts("station platform")).find,
    }).toEqual({
      number: { library: "set:10194-1", find: "set:10194-1" },
      name: { library: "set:10194-1", find: "set:10194-1" },
      noModel: { library: "set:10219-1", find: "set:10219-1" },
      assembly: "assembly:2150 - station with platform",
    });
  }, 120_000);

  it("corrects a misspelt search, and lists what comes closest when no row has every word, the same in the library and in Find, where a command's name is searched as typed", async () => {
    const { container } = await startEditor();
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const searched = async (query: string) => {
      library.setQuery(query);
      find.search(query);
      await vi.waitFor(() => {
        expect(library.snapshot().library?.status).toBe("ready");
        expect(library.snapshot().omrSets?.status).toBe("ready");
        expect(foundKeys(find, query)).not.toEqual([]);
      }, FINISHED);
      const { ranked, closest, counts } = library.snapshot();
      const found = find.snapshot().find(query, () => true);
      return {
        library: { matching: ranked[0]?.key, closest: closest[0]?.key, count: counts.get("all") },
        find: { first: foundKeys(find, query)[0], closest: found[0]?.closest === true },
      };
    };

    const misspelt = await searched("emerlad nigth");
    const spelt = await searched("emerald night");
    const tooMuch = await searched("emerald night steam engine by lego");
    await searched("redo");

    expect(foundKeys(find, "redo")).toEqual(["command:redo"]);
    expect(spelt.library.matching).toBe("set:10194-1");
    expect(misspelt.library.matching).toBe("set:10194-1");
    expect(misspelt.find).toEqual({ first: "set:10194-1", closest: false });
    expect(tooMuch).toEqual({
      library: { matching: undefined, closest: "set:10194-1", count: 0 },
      find: { first: "set:10194-1", closest: true },
    });
  }, 120_000);

  it("corrects a misspelt part in Find from the parts list alone when the set list can't be read, asking for the set list no more than once a search", async () => {
    let asked = 0;
    const { container } = await startEditor((bound) => {
      bound.rebind(ASSET_FETCHER).toConstantValue(
        new RefusingFetcher((path) => {
          if (!path.includes("/omr-sets.")) return false;
          asked++;
          return true;
        }),
      );
    });
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const sets = container.get(COMMAND_OMR_SET_SEARCH);
    let published = 0;
    sets.subscribe(() => published++);
    find.search("windsceren");
    await vi.waitFor(() => {
      expect(foundParts(find, "windsceren")).not.toEqual([]);
      expect(sets.view().status).toBe("unavailable");
    }, FINISHED);
    const settled = { asked, published };
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setTimeout(resolve, 5));

    expect({ asked, published }).toEqual(settled);
    expect(asked).toBeLessThanOrEqual(2);
  }, 120_000);

  it("offers the colours of the closest matches when nothing matches in full, and names the one chosen", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    search.setTab("parts");
    search.setQuery("lattice fence by lego");
    await vi.waitFor(() => expect(search.snapshot().closest.length).toBeGreaterThan(0), FINISHED);

    const { ranked, colors } = search.snapshot();
    search.chooseColor(RED);

    expect(ranked).toEqual([]);
    expect(colors.current).toBeNull();
    expect(colors.choices.map(({ color }) => color.code)).toContain(RED);
    expect(search.snapshot().colors.current).toBe(RED);
  }, 120_000);

  it("lists on a tab only the closest matches that tab holds, of the chosen theme on Sets, and none on Favourites", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("emerald night brick");
    await vi.waitFor(() => {
      expect(search.snapshot().library?.status).toBe("ready");
      expect(search.snapshot().omrSets?.status).toBe("ready");
    }, FINISHED);
    const closestOn = (tab: PaletteTab) => {
      search.setTab(tab);
      return new Set(search.snapshot().closest.map((row) => row.kind));
    };

    expect({
      all: closestOn("all").has("set"),
      sets: [...closestOn("sets")],
      parts: closestOn("parts").has("set"),
      favorites: closestOn("favorites").size,
    }).toEqual({ all: true, sets: ["set"], parts: false, favorites: 0 });

    search.setTab("sets");
    search.setQuery("chief knight");
    search.setSetFilter({ modelledOnly: false, theme: ["Castle"] });
    const { ranked, closest } = search.snapshot();
    expect(ranked).toEqual([]);
    expect([...new Set(closest.map((row) => themeOf(row)?.[0]))]).toEqual(["Castle"]);
  }, 120_000);

  it("loads the parts and the sets as Find opens, before anything is typed, and never lists a set with no model first for a word that isn't its number", async () => {
    const { container } = await startEditor();
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const sets = container.get(COMMAND_OMR_SET_SEARCH);
    find.open();
    await vi.waitFor(() => {
      expect(sets.view().sets).toBeGreaterThan(0);
      expect(container.get(COMMAND_LIBRARY_PART_SEARCH).view().parts).toBeGreaterThan(0);
    }, FINISHED);

    find.search("creator");
    await vi.waitFor(() => expect(sets.view().status).toBe("ready"), FINISHED);
    expect(foundKeys(find, "creator")[0]).toMatch(/^part:/u);
  }, 120_000);

  it("lists each track piece once, as track, by its own number, its BrickLink number or the word points", async () => {
    const { container } = await startEditor();
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const listed = async (query: string) => {
      library.setQuery(query);
      find.search(query);
      await vi.waitFor(() => expect(library.snapshot().library?.status).toBe("ready"), FINISHED);
      return {
        library: library.snapshot().ranked.map((row) => row.key),
        find: foundKeys(find, query),
      };
    };
    const straight = `item:${TRACK_PIECE_PREFIX}ldraw:74746`;
    const switches = ["75541-f1", "75542-f1"].map(
      (part) => `item:${TRACK_PIECE_PREFIX}ldraw:${part}`,
    );
    const byNumber = await listed("74746");
    const byBrickLink = await listed("2865c01");
    const thrown = await listed("9v switch right branching");
    const points = await listed("points");

    expect({
      byNumber: [byNumber.library[0], byNumber.find[0]],
      byBrickLink,
      thrown,
      points: [points.library.slice(0, 2), points.find.slice(0, 2)],
    }).toEqual({
      byNumber: [straight, straight],
      byBrickLink: { library: [straight], find: [straight] },
      thrown: { library: [switches[0]], find: [switches[0]] },
      points: [switches, switches],
    });
    expect([...byNumber.library, ...byNumber.find]).not.toContain("part:74746");
  }, 120_000);

  it("finds a baseplate the palette offers by a keyword only the parts library holds, once, as the palette's own row", async () => {
    const { container } = await startEditor();
    const library = container.get(PALETTE_SEARCH);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const query = "zebra crossing";
    library.setQuery(query);
    find.search(query);
    await vi.waitFor(() => expect(library.snapshot().library?.status).toBe("ready"), FINISHED);
    const listed = {
      library: library.snapshot().ranked.map((row) => row.key),
      find: foundKeys(find, query),
    };

    expect([listed.library[0], listed.find[0]]).toEqual([
      "item:ldraw:71772p01",
      "item:ldraw:71772p01@72",
    ]);
    expect([...listed.library, ...listed.find]).not.toContain("part:71772p01");
  }, 120_000);

  it("finds a user's own placed model by the name given to that copy", async () => {
    const { container, editor, backend } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const bytes = await readFile(
      new URL("../../../import/test-data/my-goods-shed.ldr", import.meta.url),
    );
    expect(await editor.importModelFile({ name: "my-goods-shed.ldr", bytes })).toBe(true);
    const model = editor.snapshot().modelImport?.item ?? "";
    await chosen(editor, model);
    const drag = container.get(PALETTE_DRAG);
    backend.aim(0, 0);
    drag.start(model);
    drag.drop(0, 0, 0);
    drag.end();
    await vi.waitFor(() => expect(placedItems(editor)).toEqual([model]));
    editor.chooseItem(null);
    const [copy] = editor.placedCopies(new Set([model]));
    if (copy === undefined) throw new Error("the model wasn't placed");
    editor.selectPlacements([copy.key]);
    editor.labelSelection({ name: "Harbour freight" }, 0);

    expect(foundKeys(container.get(COMMAND_PALETTE_SEARCH), "harbour")).toEqual([
      expect.stringMatching(
        /^placed:Harbour freight \(56 studs left and 4 studs back from the layout's starting point\)$/u,
      ),
    ]);
  }, 120_000);

  it("finds a group of a user's own model and a baseplate by the name given to the group, selects all of it, and lists it under no earlier name, nor once it is ungrouped or on a hidden layer", async () => {
    const { container, editor, backend } = await startEditor((loading) => {
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const bytes = await readFile(
      new URL("../../../import/test-data/my-goods-shed.ldr", import.meta.url),
    );
    expect(await editor.importModelFile({ name: "my-goods-shed.ldr", bytes })).toBe(true);
    const model = editor.snapshot().modelImport?.item ?? "";
    const drag = container.get(PALETTE_DRAG);
    const drop = async (item: string, x: number): Promise<void> => {
      await chosen(editor, item);
      backend.aim(x, 0);
      drag.start(item);
      drag.drop(0, 0, 0);
      drag.end();
      await vi.waitFor(() => expect(placedItems(editor)).toContain(item));
    };
    await drop(model, 0);
    await drop(GREEN_BASEPLATE, 2560);
    editor.chooseItem(null);
    const find = container.get(COMMAND_PALETTE_SEARCH);
    const layers = container.get(LAYER_SERVICE);
    const groups = (query: string): ReadonlyArray<string> =>
      foundKeys(find, query).filter((key) => key.startsWith("group:"));
    const yard = "group:Anna's yard, 2 pieces";

    editor.selectAll();
    editor.groupSelection(0);
    const asMade = groups("group");
    editor.labelSelection({ name: "Anna's yard" }, 0);
    const named = groups("anna");
    editor.labelSelection({ name: "Station module" }, 0);
    const renamed = { old: groups("yard"), now: groups("station mod") };
    editor.undo(0);
    const renameUndone = { old: groups("yard"), now: groups("station mod") };
    editor.selectAll();
    editor.ungroupSelection(0);
    const ungrouped = groups("yard");
    editor.undo(0);
    const regrouped = groups("yard");
    editor.selectPlacements([]);
    const row = find
      .snapshot()
      .find("yard", () => true)
      .find((result) => result.kind === "group");
    if (row?.kind !== "group") throw new Error("the group isn't listed");
    editor.selectPlacements([row.key]);
    const chosenGroup = {
      groups: editor.snapshot().selection?.groups,
      members: editor.snapshot().selection?.members.length,
    };
    layers.setVisible(layers.activeLayer(), false);
    const hidden = groups("yard");
    layers.setVisible(layers.activeLayer(), true);
    editor.selectAll();
    editor.deleteSelection(0);
    const deleted = groups("yard");
    editor.undo(0);

    expect({
      asMade,
      named,
      renamed,
      renameUndone,
      ungrouped,
      regrouped,
      chosenGroup,
      hidden,
      deleted,
      restored: groups("yard"),
    }).toEqual({
      asMade: [],
      named: [yard],
      renamed: { old: [], now: ["group:Station module, 2 pieces"] },
      renameUndone: { old: [yard], now: [] },
      ungrouped: [],
      regrouped: [yard],
      chosenGroup: { groups: ["Anna's yard"], members: 2 },
      hidden: [],
      deleted: [],
      restored: [yard],
    });
  }, 120_000);
});

describe("on-demand sets", () => {
  it("lists the shipped index's sets under More sets on the All and Sets tabs and no other", async () => {
    const { container } = await startEditor();
    const search = container.get(PALETTE_SEARCH);
    const index = await container.get(PART_BUNDLE_LOADER).loadOmrSets("standard");
    const modelled = index?.sets.number[index.models.set[0] ?? -1];
    if (modelled === undefined) throw new Error("the shipped bundle lists no set with a model");

    search.setQuery(modelled);
    await untilNotified(search, () => search.snapshot().omrSets?.status !== "loading");
    expect(search.snapshot().omrSets?.status).toBe("ready");
    expect(search.snapshot().omrSets?.hits[0]?.number).toBe(modelled);
    search.setTab("sets");
    expect(search.snapshot().omrSets?.hits[0]?.number).toBe(modelled);
    search.setTab("road");
    expect(search.snapshot().omrSets).toBeNull();
  }, 120_000);

  it("hands the editor's import a picked set's file only when its bytes are the ones its SHA-256 pins", async () => {
    const importer = new UnreachableWorkerImporter();
    const { container } = await startEditor((loading) =>
      loading.rebind(MODEL_IMPORTER).toConstantValue(importer),
    );
    const placer = container.get(OMR_SET_PLACER);
    const palette = decodedOrThrow(
      decode(Palette, JSON.parse(await readFile(PALETTE_FILE, "utf8"))),
      "palette",
    );
    const pinned = palette.models.find((model) => model.origin === "omr");
    if (!pinned) throw new Error("the palette pins no OMR model");
    const bytes = await readFile(new URL(pinned.file, PINNED_OMR));
    const model: OmrModelView = {
      item: importRef(pinned.sha256),
      file: pinned.file,
      variant: null,
      sha256: pinned.sha256,
      bytes: bytes.length,
      url: `https://mirror.test/${pinned.file}`,
    };
    const set: OmrSetView = {
      number: pinned.name,
      name: pinned.set?.name ?? "",
      year: pinned.set?.year ?? 0,
      theme: pinned.set?.theme ?? [],
      parts: 0,
      models: [model],
    };
    let served = Buffer.concat([bytes, Buffer.from("0 a line the pinned file doesn't have\n")]);
    vi.stubGlobal("fetch", async (url: string) =>
      url === model.url ? new Response(served) : new Response(null, { status: 404 }),
    );

    expect(await placer.place(set, model)).toBeNull();
    expect(importer.files).toEqual([]);
    expect(placer.view().refused).toEqual({
      file: pinned.file,
      reason: `the downloaded ${pinned.file} isn't the file its SHA-256 pins`,
      transient: false,
    });

    served = bytes;
    expect(await placer.place(set, model)).toBeNull();
    expect(importer.files).toEqual([
      { name: `${set.number} ${set.name}.mpd`, text: bytes.toString("utf8") },
    ]);
    expect(placer.view().refused?.reason).toBe(
      `Couldn't import ${set.number} ${set.name}.mpd: ${WORKER_UNREACHABLE}.`,
    );
  }, 120_000);

  it("names an imported file after the set whose model the index pins at its bytes, lists it once in the palette, and stops offering it under More sets", async () => {
    const bytes = await myWagons();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const manifest = decodedOrThrow(
      decode(
        BundleIndex,
        JSON.parse(await readFile(new URL("standard/manifest.json", bundleRoot), "utf8")),
      ),
      "manifest",
    );
    if (manifest.omrSets === undefined) throw new Error("the shipped bundle has no OMR set index");
    const index: OmrSetsFile = {
      format: OMR_SETS_FORMAT,
      source: { kind: "github-mirror", repo: "owner/mirror", commit: "c", root: "models" },
      baseUrl: "https://mirror.test/models/",
      sources: {},
      themes: [["Train"]],
      sets: { number: ["9999-1"], name: ["Wagon Pair"], year: [2026], theme: [0], parts: [1] },
      models: {
        file: ["9999-1.mpd"],
        variant: [""],
        sha256: [sha256],
        bytes: [bytes.length],
        set: [0],
        shape: [null],
      },
      palette: {
        file: [],
        variant: [],
        set: [],
        sha256: [],
        shape: [],
        name: [],
        year: [],
        theme: [],
      },
    };
    const { container, editor } = await startEditor((loading) => {
      loading
        .rebind(ASSET_FETCHER)
        .toConstantValue(new OmrIndexFetcher(`standard/${manifest.omrSets?.file}`, index));
      loading
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loading.get(PART_BUNDLE_LOADER)));
    });
    const search = container.get(PALETTE_SEARCH);
    search.setQuery("9999-1");
    await untilNotified(search, () => search.snapshot().omrSets?.status !== "loading");
    expect(search.snapshot().omrSets?.status).toBe("ready");
    expect(search.snapshot().omrSets?.hits.map((set) => set.number)).toEqual(["9999-1"]);

    expect(await editor.importModelFile({ name: "my-container-and-tank-wagons.ldr", bytes })).toBe(
      true,
    );

    const item = editor.snapshot().catalog.find((entry) => entry.id === importRef(sha256));
    expect(item?.label).toBe("9999-1 Wagon Pair (2026)");
    expect(search.snapshot().omrSets?.hits).toEqual([]);
    expect(shownItems(search)).toEqual([importRef(sha256)]);
  }, 120_000);
});

const HOVER_SWEEP_STEPS = 240;
const HOVER_STEP_LDU = { x: 7, z: 3 };
const WARM_UP_HOVER_MOVES = 30_000;
const MEASURED_HOVER_MOVES = 20_000;
const ALLOCATION_SAMPLING_BYTES = 1_024;
const MOST_LIBRARY_BYTES_PER_HOVER_MOVE = 32;

interface AllocationNode {
  readonly selfSize: number;
  readonly children: ReadonlyArray<AllocationNode>;
}

function bytesIn(node: AllocationNode): number {
  return node.children.reduce((sum, child) => sum + bytesIn(child), node.selfSize);
}

function hoverAcrossTheGround(editor: IEditor, backend: HeadlessBackend, moves: number): void {
  for (let move = 0; move < moves; move++) {
    const along = move % (2 * HOVER_SWEEP_STEPS);
    const step =
      (along < HOVER_SWEEP_STEPS ? along : 2 * HOVER_SWEEP_STEPS - along) - HOVER_SWEEP_STEPS / 2;
    backend.aim(step * HOVER_STEP_LDU.x, step * HOVER_STEP_LDU.z);
    editor.pointerMove(0, 0);
  }
}

async function bytesPerHoverMove(editor: IEditor, backend: HeadlessBackend): Promise<number> {
  hoverAcrossTheGround(editor, backend, WARM_UP_HOVER_MOVES);
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: ALLOCATION_SAMPLING_BYTES,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  hoverAcrossTheGround(editor, backend, MEASURED_HOVER_MOVES);
  const { profile } = await session.post("HeapProfiler.stopSampling");
  session.disconnect();
  return bytesIn(profile.head) / MEASURED_HOVER_MOVES;
}

describe("hovering with the library open", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("moves the pointer across the ground allocating no more with the library open than without it, sampled by V8's heap profiler", async () => {
    const { container, editor, backend } = await startEditor();
    const hoveredCells = new Set<string>();
    const unsubscribe = editor.subscribe(() => {
      const hover = editor.snapshot().hover;
      if (hover) hoveredCells.add(`${hover.x},${hover.z}`);
    });
    hoverAcrossTheGround(editor, backend, HOVER_SWEEP_STEPS);
    unsubscribe();

    const closed = await bytesPerHoverMove(editor, backend);
    container.get(PALETTE_SEARCH);
    const open = await bytesPerHoverMove(editor, backend);

    expect(hoveredCells.size).toBeGreaterThan(HOVER_SWEEP_STEPS / 4);
    expect(open - closed).toBeLessThan(MOST_LIBRARY_BYTES_PER_HOVER_MOVE);
  });
});
