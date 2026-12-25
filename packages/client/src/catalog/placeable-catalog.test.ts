import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  AssetResponseError,
  AssetStalledError,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
} from "@brr/catalog";
import type { ImportResult, PlacementListener } from "@brr/import";
import { SCENE_BACKEND } from "@brr/render";
import type { BundleLod } from "@brr/schema/bundle";
import type { LibraryImport } from "@brr/storage";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { loadCatalogItem } from "./catalog-item.test-support.ts";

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

  override async importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced: PlacementListener = () => undefined,
  ): Promise<ImportResult> {
    this.started.push(fileName);
    this.running++;
    this.mostRunning = Math.max(this.mostRunning, this.running);
    const result = await super.importText(fileName, text, lod);
    this.running--;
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

async function catalogOverHeldRecords(ids: ReadonlyArray<string>) {
  const fetcher = new HeldRecordFetcher();
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  bindTestLayoutLoader(container);
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const index = await container.get(PART_BUNDLE_LOADER).loadIndex(LOD);
  const records = ids.map((id) => {
    const entry = index.models.find((model) => `${model.origin}:${model.name}` === id);
    if (!entry) throw new Error(`${id} isn't in the bundle`);
    return `${LOD}/${entry.file}`;
  });
  const catalog = container.get(PLACEABLE_CATALOG);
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

it("imports the models a world waits for ahead of placing them, one at a time and each once, with at most eight not placed yet", async () => {
  const { catalog, importer } = await catalogImporting();
  const files = Array.from({ length: 11 }, (_, color) => brickFile(color));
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

it("drops the models it imported ahead for one world when another world waits for others", async () => {
  const { catalog, importer } = await catalogImporting();
  const files = Array.from({ length: 16 }, (_, color) => brickFile(color));

  catalog.prefetchImports(files.slice(0, 8));
  await importer.whenIdle();
  catalog.prefetchImports(files.slice(7));
  await importer.whenIdle();

  expect(importer.started).toEqual(files.slice(0, 15).map(({ name }) => name));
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
