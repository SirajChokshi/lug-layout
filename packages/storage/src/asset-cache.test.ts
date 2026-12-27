import { IDBDatabase, IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BAKE_CACHE_DATABASE_NAME,
  DEFAULT_ASSET_CACHE_BUDGET_BYTES,
  IndexedDbAssetCache,
} from "./asset-cache.ts";
import { storageModule } from "./storage.module.ts";
import type { StorageEstimator } from "./storage-estimate.ts";
import { ASSET_CACHE, ASSET_CACHE_BUDGET, INDEXED_DB, STORAGE_ESTIMATE } from "./tokens.ts";

const ASSET_BYTES = 10;

function session(factory: IDBFactory, budget?: number, storage?: StorageEstimator) {
  const container = new Container();
  container.load(storageModule);
  container.rebind(INDEXED_DB).toConstantValue(factory);
  if (budget !== undefined) container.rebind(ASSET_CACHE_BUDGET).toConstantValue(budget);
  if (storage !== undefined) container.rebind(STORAGE_ESTIMATE).toConstantValue(storage);
  return container.get(ASSET_CACHE);
}

function quotaOf(quota: number): StorageEstimator {
  return { estimate: async () => ({ quota, usage: 0 }) };
}

function asset(fill: number, bytes = ASSET_BYTES): Uint8Array {
  return new Uint8Array(bytes).fill(fill);
}

async function stored(cache: ReturnType<typeof session>, keys: ReadonlyArray<string>) {
  const found = await Promise.all(keys.map((key) => cache.get(key)));
  return keys.filter((_, i) => found[i] !== undefined);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("IndexedDB asset cache", () => {
  it("keeps its own copy of the bytes across sessions", async () => {
    const factory = new IDBFactory();
    const given = asset(7);
    const writing = session(factory).put("standard/3001.0123456789abcdef.glb", given);
    given.fill(0);
    await writing;
    const bytes = await session(factory).get("standard/3001.0123456789abcdef.glb");
    expect(bytes && [...bytes]).toEqual(Array(ASSET_BYTES).fill(7));
    expect(await session(factory).get("standard/3002.0123456789abcdef.glb")).toBeUndefined();
  });

  it("evicts the least recently used assets once the total passes the budget", async () => {
    const cache = session(new IDBFactory(), 3 * ASSET_BYTES);
    await cache.put("a", asset(1));
    await cache.put("b", asset(2));
    await cache.put("c", asset(3));
    await cache.get("a");
    await cache.put("d", asset(4));
    expect(await stored(cache, ["a", "b", "c", "d"])).toEqual(["a", "c", "d"]);
  });

  it("keeps within a tenth of the site's quota when that's less than its budget, and within its budget otherwise", async () => {
    const keys = ["a", "b", "c", "d", "e"];
    const kept = async (storage: StorageEstimator) => {
      const cache = session(new IDBFactory(), 4 * ASSET_BYTES, storage);
      for (const [index, key] of keys.entries()) await cache.put(key, asset(index));
      return stored(cache, keys);
    };
    const unknown: StorageEstimator = {
      estimate: () => Promise.reject(new Error("no estimate")),
    };

    expect({
      smallQuota: await kept(quotaOf(20 * ASSET_BYTES)),
      largeQuota: await kept(quotaOf(1_000_000 * ASSET_BYTES)),
      unknownQuota: await kept(unknown),
    }).toEqual({
      smallQuota: ["d", "e"],
      largeQuota: ["b", "c", "d", "e"],
      unknownQuota: ["b", "c", "d", "e"],
    });
  });

  it("stores assets put at once in two transactions, keeping the newest within the budget", async () => {
    const factory = new IDBFactory();
    const cache = session(factory, 3 * ASSET_BYTES);
    await cache.put("old", asset(0));
    const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
    const keys = ["a", "b", "c", "d", "e"];

    await Promise.all(keys.map((key, index) => cache.put(key, asset(index))));
    const writes = transactions.mock.calls.filter(([, mode]) => mode === "readwrite").length;
    transactions.mockRestore();

    expect(writes).toBeLessThanOrEqual(2);
    expect(await stored(session(factory), ["old", ...keys])).toEqual(["c", "d", "e"]);
  });

  it("stores later assets after a transaction fails", async () => {
    const cache = session(new IDBFactory());
    await cache.put("a", asset(1));
    const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
    transactions.mockImplementationOnce(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });
    await cache.put("b", asset(2));
    transactions.mockRestore();
    await cache.put("c", asset(3));
    expect(await stored(cache, ["a", "b", "c"])).toEqual(["a", "c"]);
  });

  it("empties on clear, and counts what it stores afterwards against the budget from zero", async () => {
    const factory = new IDBFactory();
    const cache = session(factory, 3 * ASSET_BYTES);
    await cache.put("a", asset(1));
    await cache.put("b", asset(2));
    await cache.clear();
    const afterClear = await stored(session(factory, 3 * ASSET_BYTES), ["a", "b"]);
    await cache.put("c", asset(3));
    await cache.put("d", asset(4));
    await cache.put("e", asset(5));
    expect({
      afterClear,
      refilled: await stored(cache, ["c", "d", "e"]),
    }).toEqual({ afterClear: [], refilled: ["c", "d", "e"] });
  });

  it("counts a replaced asset at its new size only", async () => {
    const cache = session(new IDBFactory(), 3 * ASSET_BYTES);
    await cache.put("a", asset(1));
    await cache.put("b", asset(2));
    await cache.put("c", asset(3));
    await cache.put("a", asset(4));
    expect(await stored(cache, ["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("orders eviction by reads an earlier session made", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const factory = new IDBFactory();
    const first = session(factory, 3 * ASSET_BYTES);
    await first.put("a", asset(1));
    await first.put("b", asset(2));
    await first.put("c", asset(3));
    await first.get("a");
    await vi.runOnlyPendingTimersAsync();
    const second = session(factory, 3 * ASSET_BYTES);
    await second.put("d", asset(4));
    expect(await stored(second, ["a", "b", "c", "d"])).toEqual(["a", "c", "d"]);
  });

  it("stops storing model results for the rest of the session after clearing frees space", async () => {
    const factory = new IDBFactory();
    const cache = new IndexedDbAssetCache(
      factory,
      DEFAULT_ASSET_CACHE_BUDGET_BYTES,
      null,
      BAKE_CACHE_DATABASE_NAME,
    );
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    try {
      await cache.put("model-results/2/engine/first", asset(1));
      const first = await cache.get("model-results/2/engine/first");
      expect(first && [...first]).toEqual(Array(ASSET_BYTES).fill(1));
      const prefixed = await cache.getPrefix("model-results/2/engine/");
      expect(prefixed.map((bytes) => [...bytes])).toEqual([Array(ASSET_BYTES).fill(1)]);

      const otherTab = new IndexedDbAssetCache(
        factory,
        DEFAULT_ASSET_CACHE_BUDGET_BYTES,
        null,
        BAKE_CACHE_DATABASE_NAME,
      );
      expect((await otherTab.getPrefix("model-results/")).length).toBe(1);

      const writing = cache.put("model-results/2/engine/second", asset(2));
      await cache.clear();
      await writing;
      await cache.put("model-results/2/engine/third", asset(3));
      await otherTab.put("model-results/2/engine/other-tab", asset(5));
      expect(await cache.getPrefix("model-results/")).toEqual([]);

      const reopened = new IndexedDbAssetCache(
        factory,
        DEFAULT_ASSET_CACHE_BUDGET_BYTES,
        null,
        BAKE_CACHE_DATABASE_NAME,
      );
      await reopened.put("model-results/2/engine/next", asset(4));
      expect(await stored(reopened, ["model-results/2/engine/next"])).toEqual([
        "model-results/2/engine/next",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stores nothing larger than the whole budget and evicts nothing for it", async () => {
    const cache = session(new IDBFactory(), 3 * ASSET_BYTES);
    await cache.put("a", asset(1));
    await cache.put("huge", asset(2, 3 * ASSET_BYTES + 1));
    expect(await stored(cache, ["a", "huge"])).toEqual(["a"]);
  });
});
