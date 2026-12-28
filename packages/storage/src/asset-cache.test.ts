import { forceCloseDatabase, IDBDatabase, IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetCacheModule } from "./asset-cache.module.ts";
import { storageModule } from "./storage.module.ts";
import type { StorageEstimator } from "./storage-estimate.ts";
import {
  ASSET_CACHE,
  ASSET_CACHE_BUDGET,
  BAKE_CACHE,
  INDEXED_DB,
  STORAGE_ESTIMATE,
} from "./tokens.ts";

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

  it("stores nothing larger than the whole budget and evicts nothing for it", async () => {
    const cache = session(new IDBFactory(), 3 * ASSET_BYTES);
    await cache.put("a", asset(1));
    await cache.put("huge", asset(2, 3 * ASSET_BYTES + 1));
    expect(await stored(cache, ["a", "huge"])).toEqual(["a"]);
  });

  it("reads and stores again after the browser drops the storage link", async () => {
    const factory = new IDBFactory();
    const opened: IDBDatabase[] = [];
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((...asked) => {
      const request = open(...asked);
      request.addEventListener("success", () => opened.push(request.result));
      return request;
    });
    const cache = session(factory);
    await cache.put("a", asset(1));

    for (const link of opened) Reflect.apply(forceCloseDatabase, undefined, [link]);
    const read = await cache.get("a");
    await cache.put("b", asset(2));

    expect(read && [...read]).toEqual(Array(ASSET_BYTES).fill(1));
    expect(await stored(session(factory), ["a", "b"])).toEqual(["a", "b"]);
  });
});

function bakeSession(factory: IDBFactory) {
  const container = new Container();
  container.load(assetCacheModule);
  container.rebind(INDEXED_DB).toConstantValue(factory);
  return container.get(BAKE_CACHE);
}

describe("bake cache", () => {
  it("answers missing bakes without reading the database and reads bakes saved by this or another worker", async () => {
    const factory = new IDBFactory();
    await bakeSession(factory).put("bake/saved", asset(1));
    const first = bakeSession(factory);
    const second = bakeSession(factory);
    expect(await first.get("bake/saved")).toEqual(asset(1));
    expect(await second.get("bake/missing")).toBeUndefined();

    const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
    expect(await first.get("bake/missing")).toBeUndefined();
    expect(transactions).not.toHaveBeenCalled();
    transactions.mockRestore();

    await first.put("bake/first", asset(2));
    expect(await first.get("bake/first")).toEqual(asset(2));
    await vi.waitFor(async () => expect(await second.get("bake/first")).toEqual(asset(2)));

    await first.clear();
    expect(await second.get("bake/saved")).toBeUndefined();
    await second.put("bake/after-clear", asset(3));
    expect(await second.get("bake/after-clear")).toEqual(asset(3));
  });

  it("reads saved bakes again after the browser drops the storage link", async () => {
    const factory = new IDBFactory();
    const opened: IDBDatabase[] = [];
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((...asked) => {
      const request = open(...asked);
      request.addEventListener("success", () => opened.push(request.result));
      return request;
    });
    const cache = bakeSession(factory);
    await cache.put("bake/saved", asset(1));
    expect(await cache.get("bake/saved")).toEqual(asset(1));

    await Promise.all(
      opened.map((link) => {
        const closed = new Promise((resolve) => link.addEventListener("close", resolve));
        Reflect.apply(forceCloseDatabase, undefined, [link]);
        return closed;
      }),
    );

    expect(await cache.get("bake/saved")).toEqual(asset(1));
  });
});
