import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  AssetResponseError,
  AssetStalledError,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
} from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { PLACEABLE_CATALOG } from "../tokens.ts";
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
