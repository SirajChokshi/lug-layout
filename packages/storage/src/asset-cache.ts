import { inject, injectable } from "inversify";
import { openDatabase, requestResult, transactionDone, type StoreSpec } from "./indexed-db.ts";
import type { StorageEstimator } from "./storage-estimate.ts";
import {
  ASSET_CACHE_BUDGET,
  ASSET_CACHE_DATABASE,
  INDEXED_DB,
  STORAGE_ESTIMATE,
} from "./tokens.ts";

export const ASSET_CACHE_DATABASE_NAME = "brr-assets";
export const BAKE_CACHE_DATABASE_NAME = "brr-bakes";
export const DEFAULT_ASSET_CACHE_BUDGET_BYTES = 256 * 1024 * 1024;
const QUOTA_SHARE = 0.1;
const TOUCH_FLUSH_MS = 2000;
const BYTES_STORE = "bytes";
const ENTRY_STORE = "entries";
const LEDGER_STORE = "ledger";
const LEDGER_KEY = "ledger";
const USED_AT = "usedAt";
const STORES: ReadonlyArray<StoreSpec> = [
  { name: BYTES_STORE },
  { name: ENTRY_STORE, keyPath: "key", indexes: [USED_AT] },
  { name: LEDGER_STORE },
];

export interface IAssetCache {
  get(key: string): Promise<Uint8Array<ArrayBuffer> | undefined>;
  put(key: string, bytes: Uint8Array): Promise<void>;
  clear(): Promise<void>;
}

interface AssetEntry {
  readonly key: string;
  readonly bytes: number;
  readonly usedAt: number;
}

interface StoringBatch {
  readonly assets: Map<string, ArrayBuffer>;
  readonly stored: Promise<void>;
}

interface Ledger {
  readonly total: number;
  readonly clock: number;
}

function fieldsOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function assetEntry(value: unknown): AssetEntry | null {
  const fields = fieldsOf(value);
  const key = fields?.["key"];
  const bytes = fields?.["bytes"];
  const usedAt = fields?.["usedAt"];
  return typeof key === "string" && typeof bytes === "number" && typeof usedAt === "number"
    ? { key, bytes, usedAt }
    : null;
}

function ledgerOf(value: unknown): Ledger {
  const fields = fieldsOf(value);
  const total = fields?.["total"];
  const clock = fields?.["clock"];
  return {
    total: typeof total === "number" ? total : 0,
    clock: typeof clock === "number" ? clock : 0,
  };
}

function evictOldest(
  bytes: IDBObjectStore,
  entries: IDBObjectStore,
  total: number,
  budget: number,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let remaining = total;
    const request = entries.index(USED_AT).openCursor();
    request.addEventListener("success", () => {
      const cursor = request.result;
      if (cursor === null) {
        resolve(0);
        return;
      }
      if (remaining <= budget) {
        resolve(remaining);
        return;
      }
      bytes.delete(cursor.primaryKey);
      cursor.delete();
      remaining -= assetEntry(cursor.value)?.bytes ?? 0;
      cursor.continue();
    });
    request.addEventListener("error", () => reject(request.error));
  });
}

@injectable()
export class IndexedDbAssetCache implements IAssetCache {
  private connection: Promise<IDBDatabase | null> | undefined;
  private quotaBudget: Promise<number> | undefined;
  private readonly touched = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private waiting: StoringBatch | null = null;
  private storing: Promise<void> = Promise.resolve();

  constructor(
    @inject(INDEXED_DB) private readonly factory: IDBFactory,
    @inject(ASSET_CACHE_BUDGET) private readonly budget: number,
    @inject(STORAGE_ESTIMATE) private readonly storage: StorageEstimator | null,
    @inject(ASSET_CACHE_DATABASE) private readonly databaseName: string,
  ) {}

  async get(key: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const db = await this.database();
    if (db === null) return undefined;
    const value = await this.read(db, key).catch(() => undefined);
    if (!(value instanceof ArrayBuffer)) return undefined;
    this.touch(key);
    return new Uint8Array(value);
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const stored = bytes.slice().buffer;
    const budget = await this.cacheBudget();
    if (stored.byteLength > budget) return;
    const db = await this.database();
    if (db === null) return;
    const batch = (this.waiting ??= this.nextBatch(db, budget));
    batch.assets.delete(key);
    batch.assets.set(key, stored);
    await batch.stored;
  }

  private nextBatch(db: IDBDatabase, budget: number): StoringBatch {
    const assets = new Map<string, ArrayBuffer>();
    const stored = this.storing.then(() => {
      this.waiting = null;
      return this.store(db, assets, budget).catch(() => undefined);
    });
    this.storing = stored;
    return { assets, stored };
  }

  private cacheBudget(): Promise<number> {
    this.quotaBudget ??= this.budgetWithinQuota();
    return this.quotaBudget;
  }

  private async budgetWithinQuota(): Promise<number> {
    const quota = await this.storage?.estimate().then(
      (estimate) => estimate.quota,
      () => undefined,
    );
    return quota === undefined
      ? this.budget
      : Math.min(this.budget, Math.floor(quota * QUOTA_SHARE));
  }

  async clear(): Promise<void> {
    const db = await this.database();
    if (db === null) return;
    this.touched.clear();
    const transaction = db.transaction([BYTES_STORE, ENTRY_STORE, LEDGER_STORE], "readwrite");
    transaction.objectStore(BYTES_STORE).clear();
    transaction.objectStore(ENTRY_STORE).clear();
    transaction.objectStore(LEDGER_STORE).delete(LEDGER_KEY);
    await transactionDone(transaction);
  }

  private async read(db: IDBDatabase, key: string): Promise<unknown> {
    return requestResult(db.transaction(BYTES_STORE).objectStore(BYTES_STORE).get(key));
  }

  private async store(
    db: IDBDatabase,
    assets: ReadonlyMap<string, ArrayBuffer>,
    budget: number,
  ): Promise<void> {
    const transaction = db.transaction([BYTES_STORE, ENTRY_STORE, LEDGER_STORE], "readwrite");
    await Promise.all([this.write(transaction, assets, budget), transactionDone(transaction)]);
  }

  private database(): Promise<IDBDatabase | null> {
    this.connection ??= this.connect().catch(() => null);
    return this.connection;
  }

  private async connect(): Promise<IDBDatabase> {
    const db = await openDatabase(this.factory, this.databaseName, STORES);
    db.addEventListener("versionchange", () => {
      db.close();
      this.connection = Promise.resolve(null);
    });
    db.addEventListener("close", () => {
      this.connection = undefined;
    });
    return db;
  }

  private async write(
    transaction: IDBTransaction,
    assets: ReadonlyMap<string, ArrayBuffer>,
    budget: number,
  ): Promise<void> {
    const bytes = transaction.objectStore(BYTES_STORE);
    const entries = transaction.objectStore(ENTRY_STORE);
    const ledgers = transaction.objectStore(LEDGER_STORE);
    const [ledger, ...replaced] = await Promise.all([
      requestResult(ledgers.get(LEDGER_KEY)).then(ledgerOf),
      ...[...assets.keys()].map((key) =>
        requestResult(entries.get(key)).then((entry) => assetEntry(entry)?.bytes ?? 0),
      ),
    ]);
    let clock = await this.stampTouched(entries, ledger.clock);
    let total = replaced.reduce((sum, size) => sum - size, ledger.total);
    for (const [key, stored] of assets) {
      clock += 1;
      total += stored.byteLength;
      bytes.put(stored, key);
      entries.put({ key, bytes: stored.byteLength, usedAt: clock } satisfies AssetEntry);
    }
    const kept = total > budget ? await evictOldest(bytes, entries, total, budget) : total;
    ledgers.put({ total: kept, clock } satisfies Ledger, LEDGER_KEY);
  }

  private touch(key: string): void {
    this.touched.delete(key);
    this.touched.add(key);
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      void this.flushTouches();
    }, TOUCH_FLUSH_MS);
  }

  private async flushTouches(): Promise<void> {
    const db = await this.database();
    if (db === null || this.touched.size === 0) return;
    await this.storeTouches(db).catch(() => undefined);
  }

  private async storeTouches(db: IDBDatabase): Promise<void> {
    const transaction = db.transaction([ENTRY_STORE, LEDGER_STORE], "readwrite");
    await Promise.all([this.writeTouches(transaction), transactionDone(transaction)]);
  }

  private async writeTouches(transaction: IDBTransaction): Promise<void> {
    const ledgers = transaction.objectStore(LEDGER_STORE);
    const ledger = ledgerOf(await requestResult(ledgers.get(LEDGER_KEY)));
    const clock = await this.stampTouched(transaction.objectStore(ENTRY_STORE), ledger.clock);
    ledgers.put({ total: ledger.total, clock } satisfies Ledger, LEDGER_KEY);
  }

  private async stampTouched(entries: IDBObjectStore, clock: number): Promise<number> {
    const keys = [...this.touched];
    this.touched.clear();
    const found = await Promise.all(keys.map((key) => requestResult(entries.get(key))));
    let stamped = clock;
    for (const value of found) {
      const entry = assetEntry(value);
      if (entry === null) continue;
      stamped += 1;
      entries.put({ ...entry, usedAt: stamped } satisfies AssetEntry);
    }
    return stamped;
  }
}
