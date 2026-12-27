import { openDatabase, SAVED_COVERAGE_DATABASE as DATABASE } from "@brr/storage";

const STORE = "coverage";
const MOST_SAVED = 2;
const MOST_BYTES = 128 * 1024 * 1024;
const LOCK_PREFIX = `${DATABASE}:`;

interface SavedRecord<T> {
  readonly key: string;
  readonly bytes: number;
  readonly value: T;
}

interface SavedKey {
  readonly key: string;
  readonly bytes: number;
  readonly owner: string;
}

const active = new Set<WeakRef<{ settle(): Promise<void> }>>();

function parseKey(key: IDBValidKey): SavedKey | null {
  if (typeof key !== "string") return null;
  const [, bytes, owner] = key.split("|");
  return { key, bytes: Number(bytes), owner: owner ?? "" };
}

function transactionResult<R>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore, done: (value: R) => void) => void,
): Promise<R | null> {
  return new Promise<R | null>((resolve, reject) => {
    const transaction = database.transaction(STORE, mode, { durability: "relaxed" });
    let result: R | null = null;
    action(transaction.objectStore(STORE), (value) => {
      result = value;
    });
    transaction.addEventListener("complete", () => resolve(result));
    transaction.addEventListener("abort", () => reject(transaction.error));
    transaction.addEventListener("error", () => reject(transaction.error));
  });
}

function lockManager(): LockManager | undefined {
  return globalThis.navigator?.locks;
}

async function liveOwners(): Promise<Set<string> | null> {
  const locks = lockManager();
  if (!locks) return null;
  try {
    const state = await locks.query();
    return new Set(
      (state.held ?? []).flatMap(({ name }) =>
        name?.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : [],
      ),
    );
  } catch {
    return null;
  }
}

export async function clearSavedCoverage(): Promise<void> {
  for (const ref of active) {
    const cache = ref.deref();
    if (cache) await cache.settle();
    else active.delete(ref);
  }
  const factory: IDBFactory | undefined = globalThis.indexedDB;
  if (factory === undefined || typeof factory.databases !== "function") return;
  try {
    if (!(await factory.databases()).some(({ name }) => name === DATABASE)) return;
    const database = await openDatabase(factory, DATABASE, [{ name: STORE, keyPath: "key" }], 1);
    try {
      await transactionResult<null>(database, "readwrite", (store) => store.clear());
    } finally {
      database.close();
    }
  } catch {
    return;
  }
}

export class SavedCoverage<T> {
  private database: Promise<IDBDatabase | null> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly saved = new Map<string, string>();
  private readonly owner = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
    n.toString(16),
  ).join("-");
  private holding: Promise<void> | null = null;
  private sequence = 0;

  save(key: string, bytes: number, value: T): void {
    const previous = this.saved.get(key);
    this.saved.delete(key);
    if (bytes > MOST_BYTES) {
      if (previous !== undefined) {
        void this.run("readwrite", (store) => store.delete(previous));
      }
      return;
    }
    this.sequence++;
    const order = `${Date.now().toString().padStart(16, "0")}-${this.sequence.toString().padStart(8, "0")}`;
    const stored = `${order}|${bytes}|${this.owner}|${key}`;
    this.saved.set(key, stored);
    let live: Set<string> | null = null;
    void this.run(
      "readwrite",
      (store) => {
        if (previous !== undefined) store.delete(previous);
        const request = store.getAllKeys();
        request.addEventListener("success", () => {
          const kept: SavedKey[] = [];
          for (const existing of request.result) {
            if (existing === previous) continue;
            const parsed = parseKey(existing);
            if (
              parsed === null ||
              (live !== null && !live.has(parsed.owner) && parsed.owner !== this.owner)
            ) {
              store.delete(existing);
            } else kept.push(parsed);
          }
          kept.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
          let total = bytes + kept.reduce((sum, entry) => sum + entry.bytes, 0);
          while (kept.length >= MOST_SAVED || total > MOST_BYTES) {
            const oldest = kept.shift();
            if (oldest === undefined) break;
            store.delete(oldest.key);
            total -= oldest.bytes;
          }
          const record: SavedRecord<T> = { key: stored, bytes, value };
          store.put(record);
        });
      },
      async () => {
        live = await liveOwners();
      },
    );
  }

  async read(key: string): Promise<T | null> {
    const stored = this.saved.get(key);
    if (stored === undefined) return null;
    return this.run<T>("readonly", (store, done) => {
      const request = store.get(stored);
      request.addEventListener("success", () => {
        const record: SavedRecord<T> | undefined = request.result;
        if (record !== undefined) done(record.value);
      });
    });
  }

  remove(key: string): void {
    const stored = this.saved.get(key);
    if (stored === undefined) return;
    this.saved.delete(key);
    void this.run("readwrite", (store) => store.delete(stored));
  }

  clear(): void {
    if (this.saved.size === 0) return;
    const keys = [...this.saved.values()];
    this.saved.clear();
    void this.run("readwrite", (store) => {
      for (const key of keys) store.delete(key);
    });
  }

  async settle(): Promise<void> {
    await this.queue;
    this.saved.clear();
  }

  private run<R = null>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore, done: (value: R) => void) => void,
    before?: () => Promise<void>,
  ): Promise<R | null> {
    const next = this.queue
      .then(async () => {
        await before?.();
        const database = await this.open();
        if (database === null) return null;
        return transactionResult(database, mode, action);
      })
      .catch(() => null);
    this.queue = next;
    return next;
  }

  private open(): Promise<IDBDatabase | null> {
    this.database ??= this.connect().catch(() => {
      this.database = null;
      return null;
    });
    return this.database;
  }

  private hold(): Promise<void> {
    this.holding ??= new Promise<void>((resolve) => {
      const locks = lockManager();
      if (!locks) {
        resolve();
        return;
      }
      void locks
        .request(`${LOCK_PREFIX}${this.owner}`, () => {
          resolve();
          return new Promise<void>(() => undefined);
        })
        .catch(() => resolve());
    });
    return this.holding;
  }

  private async connect(): Promise<IDBDatabase | null> {
    const factory: IDBFactory | undefined = globalThis.indexedDB;
    if (factory === undefined) return null;
    await this.hold();
    const live = await liveOwners();
    const database = await openDatabase(factory, DATABASE, [{ name: STORE, keyPath: "key" }], 1);
    if (![...active].some((ref) => ref.deref() === this)) active.add(new WeakRef(this));
    database.addEventListener("versionchange", () => {
      database.close();
      this.database = null;
    });
    try {
      await transactionResult<null>(database, "readwrite", (store) => {
        const request = store.getAllKeys();
        request.addEventListener("success", () => {
          for (const key of request.result) {
            const parsed = parseKey(key);
            if (parsed === null || (live !== null && !live.has(parsed.owner))) store.delete(key);
          }
        });
      });
    } catch (error) {
      database.close();
      throw error;
    }
    return database;
  }
}
