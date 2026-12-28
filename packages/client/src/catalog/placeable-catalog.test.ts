import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  AssetResponseError,
  AssetStalledError,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartAsset,
} from "@brr/catalog";
import { SCENE_BACKEND, type ISceneBackend } from "@brr/render";
import type { ImportResult, PlacementListener } from "@brr/import";
import type { BundleLod } from "@brr/schema/bundle";
import type { LibraryImport } from "@brr/storage";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { HeadlessBackend } from "../edit/headless-editor.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { importedFile, loadCatalogItem } from "./catalog-item.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const LOD = "standard";
const SETS = ["omr:7936-1", "omr:2150-1"];
const ANY_SILENCE_LIMIT_MS = 1_000;

interface HeldRequest {
  readonly release: () => void;
  readonly fail: (error: Error) => void;
}

class HeldRecordFetcher implements IAssetFetcher {
  private readonly releases = new Map<string, HeldRequest>();
  private holding: ReadonlySet<string> = new Set();
  private requested = 0;
  private answered = 0;
  private progress = Promise.withResolvers<void>();
  readonly served = new Set<string>();

  hold(paths: ReadonlyArray<string>): void {
    this.holding = new Set(paths);
  }

  get held(): ReadonlyArray<string> {
    return [...this.releases.keys()];
  }

  release(path: string): void {
    this.heldRequest(path).release();
  }

  fail(path: string, error: Error): void {
    this.heldRequest(path).fail(error);
  }

  async whenQuiet(): Promise<void> {
    let requestedBefore: number;
    do {
      while (this.outstanding > 0) await this.progress.promise;
      requestedBefore = this.requested;
      await new Promise((next) => setImmediate(next));
    } while (requestedBefore !== this.requested || this.outstanding > 0);
  }

  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await this.serve(path, () => readFile(new URL(path, bundleRoot)));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return this.serve(path, () => readFile(new URL(path, bundleRoot), "utf8"));
  }

  private get outstanding(): number {
    return this.requested - this.answered - this.releases.size;
  }

  private madeProgress(): void {
    this.progress.resolve();
    this.progress = Promise.withResolvers<void>();
  }

  private heldRequest(path: string): HeldRequest {
    const request = this.releases.get(path);
    if (!request) throw new Error(`${path} isn't held`);
    this.releases.delete(path);
    return request;
  }

  private async serve<T>(path: string, read: () => Promise<T>): Promise<T> {
    this.requested++;
    try {
      const contents = await read();
      if (this.holding.has(path)) {
        await new Promise<void>((release, fail) => {
          this.releases.set(path, { release, fail });
          this.madeProgress();
        });
      }
      this.served.add(path);
      return contents;
    } finally {
      this.answered++;
      this.madeProgress();
    }
  }
}

type AfterImport = (result: ImportResult, onPlaced: PlacementListener) => ImportResult;

class NotedImporter extends InThreadModelImporter {
  readonly started: string[] = [];
  running = 0;
  mostRunning = 0;
  afterImport: AfterImport = (result) => result;
  lanes = 1;
  readonly batches: string[] = [];

  importLanes(): number {
    return this.lanes;
  }

  batchImports(models: number): () => void {
    this.batches.push(`start ${models}`);
    return () => this.batches.push(`end ${models}`);
  }

  override async importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced: PlacementListener = () => undefined,
  ): Promise<ImportResult> {
    this.started.push(fileName);
    this.running++;
    this.mostRunning = Math.max(this.mostRunning, this.running);
    const result = await super.importText(fileName, text, lod).finally(() => {
      this.running--;
    });
    return this.afterImport(result, onPlaced);
  }

  async whenIdle(): Promise<void> {
    let before: number;
    do {
      before = this.started.length;
      while (this.running > 0) await new Promise((next) => setImmediate(next));
      await new Promise((next) => setImmediate(next));
    } while (before !== this.started.length || this.running > 0);
  }
}

function brickFile(color: number): LibraryImport {
  return {
    name: `brick-${color}.ldr`,
    sha256: `${color}`.padStart(64, "0"),
    bytes: new TextEncoder().encode(`1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n`),
    number: color,
  };
}

function brickFiles(
  from: number,
  count: number,
): [LibraryImport, LibraryImport, ...LibraryImport[]] {
  const others = Array.from({ length: count - 2 }, (_, index) => brickFile(from + 2 + index));
  return [brickFile(from), brickFile(from + 1), ...others];
}

async function catalogImporting() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  bindTestLayoutLoader(container);
  container.rebind(ASSET_FETCHER).toConstantValue(new HeldRecordFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const loader = container.get(PART_BUNDLE_LOADER);
  const importer = new NotedImporter(loader);
  container.rebind(MODEL_IMPORTER).toConstantValue(importer);
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(await loader.loadIndex(LOD));
  return { catalog, importer };
}

async function catalogOnBackend(backend: ISceneBackend) {
  const fetcher = new HeldRecordFetcher();
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  bindTestLayoutLoader(container);
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader));
  const index = await loader.loadIndex(LOD);
  return { fetcher, index, catalog: container.get(PLACEABLE_CATALOG) };
}

async function catalogOverHeldRecords(ids: ReadonlyArray<string>) {
  const { fetcher, index, catalog } = await catalogOnBackend(new RecordingBackend());
  const records = ids.map((id) => {
    const entry = index.models.find((model) => `${model.origin}:${model.name}` === id);
    if (!entry) throw new Error(`${id} isn't in the bundle`);
    return `${LOD}/${entry.file}`;
  });
  await catalog.start(index);
  return { fetcher, records, catalog };
}

async function paletteWhenReleased(order: ReadonlyArray<number>) {
  const { fetcher, records, catalog } = await catalogOverHeldRecords(SETS);
  fetcher.hold(records);
  const loading = Promise.all(SETS.map((id) => loadCatalogItem(catalog, id)));
  await fetcher.whenQuiet();
  expect(new Set(fetcher.held)).toEqual(new Set(records));
  for (const at of order) fetcher.release(records[at] ?? "");
  const placeables = await loading;
  return {
    parts: catalog.parts().map((part) => part.id),
    partIndex: placeables.map((placeable) => [...placeable.parts.partIndex]),
  };
}

it("merges two models' parts into the palette in the order they were asked for, whatever order their records arrive in", async () => {
  const inOrder = await paletteWhenReleased([0, 1]);
  const reversed = await paletteWhenReleased([1, 0]);

  expect(reversed).toEqual(inOrder);
}, 10_000);

async function paletteAfterTheFirstRecordFails(failure: Error) {
  const ids = ["omr:10185-1", ...SETS];
  const { fetcher, records, catalog } = await catalogOverHeldRecords(ids);
  const [failing = "", ...later] = records;
  fetcher.hold([failing]);
  const first = loadCatalogItem(catalog, ids[0] ?? "");
  first.catch(() => undefined);
  let laterAdopted = false;
  const loading = Promise.all(SETS.map((id) => loadCatalogItem(catalog, id))).then((placeables) => {
    laterAdopted = true;
    return placeables;
  });
  await fetcher.whenQuiet();
  expect(fetcher.held).toEqual([failing]);
  expect(later.filter((record) => !fetcher.served.has(record))).toEqual([]);
  const adoptedWhileHeld = laterAdopted;
  fetcher.fail(failing, failure);
  const placeables = await loading;
  return {
    adoptedWhileHeld,
    firstFailure: await first.then(
      () => null,
      (error: unknown) => error,
    ),
    parts: catalog.parts().map((part) => part.id),
    partIndex: placeables.map((placeable) => [...placeable.parts.partIndex]),
  };
}

it("lets the models asked for after a stalled record adopt once the stall is reported, as after an HTTP error", async () => {
  const stall = new AssetStalledError(
    "https://bucket.test/standard/model.json",
    ANY_SILENCE_LIMIT_MS,
  );
  const stalled = await paletteAfterTheFirstRecordFails(stall);
  const refused = await paletteAfterTheFirstRecordFails(
    new AssetResponseError("https://bucket.test/standard/model.json", 503),
  );

  expect(stalled.adoptedWhileHeld).toBe(false);
  expect(stalled.firstFailure).toBe(stall);
  expect({ ...stalled, firstFailure: null }).toEqual({ ...refused, firstFailure: null });
}, 10_000);

const FLAT_FACE = "4 16 -10 0 -10 -10 0 10 10 0 10 10 0 -10";

function brickWithOwnPart(own: string) {
  return importedFile(`my-brick-with-${own}.mpd`, [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    `1 4 80 0 0 1 0 0 0 1 0 0 0 1 ${own}.dat`,
    `0 FILE ${own}.dat`,
    `0 My ${own}`,
    FLAT_FACE,
  ]);
}

class BackendWithoutSigns extends HeadlessBackend {
  override addParts(parts: ReadonlyArray<PartAsset>): void {
    if (parts.some(({ id }) => id.endsWith("/sign.dat"))) throw new Error("can't draw sign.dat");
    super.addParts(parts);
  }
}

it("refuses a file with a part that can't be drawn the same way on every try, and draws the next file from its own parts", async () => {
  const backend = new BackendWithoutSigns();
  const { catalog, index } = await catalogOnBackend(backend);
  await catalog.start(index);
  const undrawable = brickWithOwnPart("sign");

  await expect(catalog.addImported(undrawable)).rejects.toThrow("can't draw sign.dat");
  await expect(catalog.addImported(undrawable)).rejects.toThrow("can't draw sign.dat");
  const outcome = await catalog.addImported(brickWithOwnPart("post"));
  if (outcome.kind === "checking") await outcome.checked;
  else if (outcome.kind !== "placeable") throw new Error(`the post was ${outcome.kind}`);
  const { partIndex } = (await loadCatalogItem(catalog, outcome.item.id)).parts;

  expect(Array.from(partIndex, (part) => backend.partIds[part])).toEqual([
    "ldraw:3001",
    expect.stringMatching(/^custom:.*\/post\.dat$/u),
  ]);
}, 60_000);

it("imports the models a world waits for ahead of placing them, one at a time and each once, with at most eight not placed yet", async () => {
  const { catalog, importer } = await catalogImporting();
  const files = brickFiles(0, 11);
  const names = files.map(({ name }) => name);

  catalog.prefetchImports(files);
  await importer.whenIdle();
  const startedBeforePlacing = [...importer.started];
  const kinds: string[] = [];
  const startedAfterEach: number[] = [];
  for (const file of files) {
    kinds.push((await catalog.addImported(file)).kind);
    await importer.whenIdle();
    startedAfterEach.push(importer.started.length);
  }

  expect(startedBeforePlacing).toEqual(names.slice(0, 8));
  expect(startedAfterEach).toEqual([9, 10, 11, 11, 11, 11, 11, 11, 11, 11, 11]);
  expect(importer.started).toEqual(names);
  expect(importer.mostRunning).toBe(1);
  expect(kinds).toEqual(files.map(() => "placeable"));
}, 20_000);

it("imports as many waiting models ahead at once as the importer has lanes, and ends the batch with its world", async () => {
  const { catalog, importer } = await catalogImporting();
  importer.lanes = 3;
  const files = brickFiles(0, 11);

  const stop = catalog.prefetchImports(files);
  await importer.whenIdle();
  const startedBeforePlacing = [...importer.started];
  for (const file of files) await catalog.addImported(file);
  stop();

  expect(startedBeforePlacing).toEqual(files.slice(0, 8).map(({ name }) => name));
  expect(importer.mostRunning).toBe(3);
  expect(importer.started).toEqual(files.map(({ name }) => name));
  expect(importer.batches).toEqual(["start 11", "end 11"]);
}, 20_000);

it("places a model imported ahead without its stud cover first when its stud check failed, as a model imported on the spot", async () => {
  const { catalog, importer } = await catalogImporting();
  importer.afterImport = (result, onPlaced) => {
    const { bake, report, studio: _studio, ...shape } = result;
    if (bake === null) throw new Error("the brick didn't bake");
    onPlaced({
      ...shape,
      sections: report.sections,
      fileInstanceCount: report.instanceCount,
      refusedConnectorRecords: report.refusedConnectorRecords,
      bake,
    });
    return { ...result, bake: null };
  };
  const ahead = brickFile(1);

  catalog.prefetchImports([ahead]);
  await importer.whenIdle();
  const kinds = [await catalog.addImported(ahead), await catalog.addImported(brickFile(2))].map(
    ({ kind }) => kind,
  );

  expect(kinds).toEqual(["checking", "checking"]);
}, 20_000);

it("reads each model once when a second list of waiting models arrives while one of them is being placed", async () => {
  const { catalog, importer } = await catalogImporting();
  const files = brickFiles(0, 11);
  const [first, ...others] = files;

  catalog.prefetchImports(files);
  await importer.whenIdle();
  const placing = catalog.addImported(first);
  catalog.prefetchImports(files);
  await placing;
  for (const file of others) await catalog.addImported(file);
  await importer.whenIdle();

  expect(importer.started).toEqual(files.map(({ name }) => name));
}, 20_000);

it("reads each model a loading library waits for once when a kit or another world brings a list of its own meanwhile, and reads that list first", async () => {
  const { catalog, importer } = await catalogImporting();
  const [first, ...library] = brickFiles(0, 12);
  const kit = brickFiles(20, 2);

  catalog.prefetchImports([first, ...library]);
  await importer.whenIdle();
  await catalog.addImported(first);
  catalog.prefetchImports([first])();
  const stopReadingKit = catalog.prefetchImports(kit);
  await importer.whenIdle();
  for (const file of kit) await catalog.addImported(file);
  stopReadingKit();
  for (const file of library) await catalog.addImported(file);
  await importer.whenIdle();

  expect(importer.started.toSorted()).toEqual(
    [first, ...library, ...kit].map(({ name }) => name).toSorted(),
  );
  expect(importer.started.slice(9, 11)).toEqual(kit.map(({ name }) => name));
}, 20_000);

it("stops reading ahead and drops what it read once the world that waited is done, but not what another list still waits for", async () => {
  const { catalog, importer } = await catalogImporting();
  const [left, shared, ...others] = brickFiles(0, 10);

  const stopReadingLeft = catalog.prefetchImports([left, shared, ...others]);
  await importer.whenIdle();
  catalog.prefetchImports([shared]);
  const beforeLeaving = importer.started.length;
  stopReadingLeft();
  await catalog.addImported(left);
  await catalog.addImported(shared);
  await importer.whenIdle();

  expect(beforeLeaving).toBe(8);
  expect(importer.started.slice(beforeLeaving)).toEqual([left.name]);
}, 20_000);

it("reads a model whose reading ahead was cancelled again when its turn comes", async () => {
  const { catalog, importer } = await catalogImporting();
  const [reading, waiting] = brickFiles(0, 2);

  catalog.prefetchImports([reading, waiting]);
  await expect.poll(() => importer.started).toEqual([reading.name]);
  catalog.cancelImports();
  const kinds = [await catalog.addImported(reading), await catalog.addImported(waiting)].map(
    ({ kind }) => kind,
  );

  expect(kinds).toEqual(["placeable", "placeable"]);
}, 20_000);

it("imports a model that failed to import ahead again when its turn comes", async () => {
  const { catalog, importer } = await catalogImporting();
  const [failing, fine] = brickFiles(0, 2);
  importer.afterImport = (result) => {
    if (importer.started.length === 1) throw new Error("the part library didn't answer");
    return result;
  };

  catalog.prefetchImports([failing, fine]);
  await importer.whenIdle();
  const { kind } = await catalog.addImported(failing);

  expect({ kind, started: importer.started }).toEqual({
    kind: "placeable",
    started: [failing.name, fine.name, failing.name],
  });
}, 20_000);

it("doesn't read a model ahead once its turn has passed, though another list was read first and the model was refused", async () => {
  const { catalog, importer } = await catalogImporting();
  const library = brickFiles(0, 10);
  const passed = brickFile(9);
  importer.afterImport = (result) => {
    if (importer.started.at(-1) === passed.name) throw new Error("the file can't be read");
    return result;
  };

  catalog.prefetchImports(library);
  await importer.whenIdle();
  const stopReadingKit = catalog.prefetchImports(brickFiles(20, 9));
  await importer.whenIdle();
  await catalog.addImported(passed).catch(() => null);
  stopReadingKit();
  for (const file of library.slice(0, 8)) await catalog.addImported(file);
  await importer.whenIdle();

  expect(importer.started.filter((name) => name === passed.name)).toHaveLength(1);
}, 20_000);
