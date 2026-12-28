import { inject, injectable } from "inversify";
import { ASSET_CACHE_DATABASE_NAME, BAKE_CACHE_DATABASE_NAME } from "./asset-cache.ts";
import { CLUB_DATABASE } from "./club-library-repository.ts";
import { openStoredDatabase, requestResult, transactionDone } from "./indexed-db.ts";
import { INDEXED_DB, WORLD_REPOSITORY } from "./tokens.ts";
import {
  DELETED_WORLDS_DATABASE,
  IMPORT_DATABASE,
  KIT_DATABASE,
  VERSIONS_DATABASE_PREFIX,
  WORLD_DATABASE_PREFIX,
  WORLD_INDEX_DATABASE,
  versionsDatabaseName,
  worldDatabaseName,
  type IWorldRepository,
} from "./world-repository.ts";

const DATABASE_PREFIX = "brr-";
const SETTING_PREFIX = "brr.";
export const SAVED_COVERAGE_DATABASE = "brr-saved-coverage";
const UNMOVED_DATABASES: ReadonlyArray<string> = [
  SAVED_COVERAGE_DATABASE,
  DELETED_WORLDS_DATABASE,
  ASSET_CACHE_DATABASE_NAME,
  BAKE_CACHE_DATABASE_NAME,
];
const PAGED_DATABASES: ReadonlyArray<string> = [IMPORT_DATABASE, KIT_DATABASE, CLUB_DATABASE];
const PAGE_BYTES = 4_194_304;
const UNREADABLE_VERSION = 0;

interface StoredIndex {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly unique: boolean;
  readonly multiEntry: boolean;
}

interface StoredStore {
  readonly name: string;
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly indexes: ReadonlyArray<StoredIndex>;
}

export interface StoredDatabase {
  readonly name: string;
  readonly version: number;
  readonly stores: ReadonlyArray<StoredStore>;
}

interface StoredRecord {
  readonly store: string;
  readonly key: IDBValidKey;
  readonly value: unknown;
}

export interface StoredPosition {
  readonly store: string;
  readonly key: IDBValidKey;
}

export interface StoredPage {
  readonly records: ReadonlyArray<StoredRecord>;
  readonly next: StoredPosition | null;
}

export type StoredSettings = Readonly<Record<string, string>>;

export class StoredDataSourceGone extends Error {}

export interface StoredDataSource {
  databases(): Promise<ReadonlyArray<StoredDatabase>>;
  page(database: string, after: StoredPosition | null): Promise<StoredPage>;
  settings(): Promise<StoredSettings>;
}

export interface BroughtLayouts {
  readonly brought: number;
  readonly alreadyHere: number;
}

export interface BringProgress {
  readonly done: number;
  readonly total: number;
}

export interface IStoredData extends StoredDataSource {
  layouts(): Promise<number>;
  bringMissing(
    from: StoredDataSource,
    progress: (progress: BringProgress) => void,
  ): Promise<BroughtLayouts>;
}

function unmovedText(
  worlds: number,
  total: number,
  missing: ReadonlyArray<string>,
  unlisted: boolean,
  error: unknown,
): string {
  const reason = error instanceof Error ? error.message : String(error);
  const rest = missing.join(" and ");
  const listing = unlisted ? ["some layouts couldn't be added to the Worlds list"] : [];
  if (worlds === 0) {
    const left = [...(rest === "" ? [] : [`some of their ${rest} didn't`]), ...listing];
    return `every layout moved, but ${left.join(" and ")} (${reason}).`;
  }
  const others = rest === "" ? "" : `, and neither did some ${rest}`;
  const unlistedText = listing.map((text) => `, and ${text}`).join("");
  return `${worlds} of ${total} layouts didn't move${others}${unlistedText} (${reason}).`;
}

function isKept(name: string): boolean {
  return name.startsWith(DATABASE_PREFIX) && !UNMOVED_DATABASES.includes(name);
}

function isWorld(name: string): boolean {
  return name.startsWith(WORLD_DATABASE_PREFIX);
}

function isVersions(name: string): boolean {
  return name.startsWith(VERSIONS_DATABASE_PREFIX);
}

function isPaged(name: string): boolean {
  return PAGED_DATABASES.includes(name) || isVersions(name);
}

function databasesOf(worlds: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...worlds].flatMap((id) => [worldDatabaseName(id), versionsDatabaseName(id)]));
}

function byteSize(value: unknown): number {
  if (value instanceof Uint8Array) return value.byteLength;
  if (typeof value === "string") return value.length;
  if (typeof value !== "object" || value === null) return 0;
  return Object.values(value).reduce<number>((bytes, field) => bytes + byteSize(field), 0);
}

function storeShape(store: IDBObjectStore): StoredStore {
  return {
    name: store.name,
    keyPath: store.keyPath,
    autoIncrement: store.autoIncrement,
    indexes: Array.from(store.indexNames, (name) => {
      const { keyPath, unique, multiEntry } = store.index(name);
      return { name, keyPath, unique, multiEntry };
    }),
  };
}

function databaseShape(db: IDBDatabase): StoredDatabase {
  const names = Array.from(db.objectStoreNames);
  if (names.length === 0) return { name: db.name, version: db.version, stores: [] };
  const transaction = db.transaction(names);
  return {
    name: db.name,
    version: db.version,
    stores: names.map((name) => storeShape(transaction.objectStore(name))),
  };
}

function createDatabase(factory: IDBFactory, shape: StoredDatabase): Promise<IDBDatabase> {
  const request = factory.open(shape.name, shape.version);
  request.addEventListener("upgradeneeded", () => {
    for (const { name, keyPath, autoIncrement, indexes } of shape.stores) {
      const store = request.result.createObjectStore(name, { keyPath, autoIncrement });
      for (const index of indexes) {
        store.createIndex(index.name, index.keyPath, {
          unique: index.unique,
          multiEntry: index.multiEntry,
        });
      }
    }
  });
  return requestResult(request);
}

function readStore(
  store: IDBObjectStore,
  after: IDBValidKey | null,
  take: (record: StoredRecord) => boolean,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const cursor = store.openCursor(after === null ? null : IDBKeyRange.lowerBound(after, true));
    cursor.addEventListener("error", () => reject(cursor.error));
    cursor.addEventListener("success", () => {
      const at = cursor.result;
      if (at === null) {
        resolve(true);
        return;
      }
      if (take({ store: store.name, key: at.primaryKey, value: at.value })) at.continue();
      else resolve(false);
    });
  });
}

function addMissing(store: IDBObjectStore, { key, value }: StoredRecord): void {
  const request = store.keyPath === null ? store.add(value, key) : store.add(value);
  request.addEventListener("error", (event) => {
    if (request.error?.name !== "ConstraintError") return;
    event.preventDefault();
    event.stopPropagation();
  });
}

async function hasRecords(db: IDBDatabase): Promise<boolean> {
  const names = Array.from(db.objectStoreNames);
  if (names.length === 0) return false;
  const transaction = db.transaction(names);
  const counts = await Promise.all(
    names.map((name) => requestResult(transaction.objectStore(name).count())),
  );
  return counts.some((count) => count > 0);
}

@injectable()
export class BrowserStoredData implements IStoredData {
  constructor(
    @inject(INDEXED_DB) private readonly factory: IDBFactory,
    @inject(WORLD_REPOSITORY) private readonly worlds: Pick<IWorldRepository, "relistStored">,
  ) {}

  private async names(): Promise<string[]> {
    const databases = await this.factory.databases();
    const deleted = databasesOf(await this.deletedHere().catch(() => new Set<string>()));
    return databases.flatMap(({ name }) =>
      name !== undefined && isKept(name) && !deleted.has(name) ? [name] : [],
    );
  }

  private async withStored<T>(
    name: string,
    use: (db: IDBDatabase) => T | Promise<T>,
  ): Promise<T | null> {
    const db = await openStoredDatabase(this.factory, name);
    if (db === null) return null;
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  async layouts(): Promise<number> {
    const worlds = (await this.names()).filter(isWorld);
    const stored = await Promise.all(
      worlds.map((name) => this.withStored(name, hasRecords).catch(() => true)),
    );
    return stored.filter((holds) => holds === true).length;
  }

  async databases(): Promise<ReadonlyArray<StoredDatabase>> {
    const shapes = await Promise.all(
      (await this.names()).map((name) =>
        this.withStored(name, databaseShape).catch((): StoredDatabase => ({
          name,
          version: UNREADABLE_VERSION,
          stores: [],
        })),
      ),
    );
    return shapes.flatMap((shape) => (shape === null ? [] : [shape]));
  }

  async page(database: string, after: StoredPosition | null): Promise<StoredPage> {
    if (!isKept(database)) throw new Error(`${database} isn't a database this app keeps`);
    const limit = isPaged(database) ? PAGE_BYTES : Number.POSITIVE_INFINITY;
    const page = await this.withStored(database, async (db): Promise<StoredPage> => {
      const names = Array.from(db.objectStoreNames);
      const from = after === null ? 0 : names.indexOf(after.store);
      const records: StoredRecord[] = [];
      let bytes = 0;
      const take = (record: StoredRecord): boolean => {
        records.push(record);
        bytes += byteSize(record.value);
        return bytes < limit;
      };
      if (names.length === 0) return { records, next: null };
      const transaction = db.transaction(names);
      for (const name of names.slice(from)) {
        const start = after?.store === name ? after.key : null;
        if (!(await readStore(transaction.objectStore(name), start, take))) {
          const last = records.at(-1);
          return { records, next: last === undefined ? null : { store: name, key: last.key } };
        }
      }
      return { records, next: null };
    });
    return page ?? { records: [], next: null };
  }

  async settings(): Promise<StoredSettings> {
    const storage = globalThis.localStorage;
    return Object.fromEntries(
      Object.keys(storage)
        .filter((key) => key.startsWith(SETTING_PREFIX))
        .map((key) => [key, storage.getItem(key) ?? ""]),
    );
  }

  private addMissingSettings(settings: StoredSettings): void {
    const storage = globalThis.localStorage;
    for (const [key, value] of Object.entries(settings)) {
      if (key.startsWith(SETTING_PREFIX) && storage.getItem(key) === null) {
        storage.setItem(key, value);
      }
    }
  }

  private async deletedHere(): Promise<Set<string>> {
    const keys = await this.withStored(DELETED_WORLDS_DATABASE, async (db) => {
      const name = db.objectStoreNames.item(0);
      return name === null
        ? []
        : requestResult(db.transaction(name).objectStore(name).getAllKeys());
    });
    return new Set((keys ?? []).map(String));
  }

  private async copyMissing(
    from: StoredDataSource,
    shape: StoredDatabase,
    skipped: ReadonlySet<IDBValidKey>,
  ): Promise<void> {
    let page: StoredPage | null = await from.page(shape.name, null);
    const db =
      (await openStoredDatabase(this.factory, shape.name)) ??
      (await createDatabase(this.factory, shape));
    try {
      while (page !== null) {
        const records = page.records.filter(({ key }) => !skipped.has(key));
        if (records.length > 0) {
          const transaction = db.transaction(
            [...new Set(records.map(({ store }) => store))],
            "readwrite",
          );
          for (const record of records) addMissing(transaction.objectStore(record.store), record);
          await transactionDone(transaction);
        }
        page = page.next && (await from.page(shape.name, page.next));
      }
    } finally {
      db.close();
    }
  }

  async bringMissing(
    from: StoredDataSource,
    progress: (progress: BringProgress) => void,
  ): Promise<BroughtLayouts> {
    const deletedHere = await this.deletedHere();
    const deletedDatabases = databasesOf(deletedHere);
    const shapes = (await from.databases()).filter(
      ({ name }) => isKept(name) && !deletedDatabases.has(name),
    );
    const worlds = shapes.filter(({ name }) => isWorld(name));
    const versions = shapes.filter(({ name }) => isVersions(name));
    const index = shapes.filter(({ name }) => name === WORLD_INDEX_DATABASE);
    const shared = shapes.filter(
      ({ name }) => !isWorld(name) && !isVersions(name) && name !== WORLD_INDEX_DATABASE,
    );
    const total = shared.length + worlds.length + versions.length;
    let done = 0;
    let brought = 0;
    let alreadyHere = 0;
    const failures: unknown[] = [];
    const attempt = async (copy: () => Promise<void>): Promise<boolean> => {
      try {
        await copy();
        return true;
      } catch (error) {
        if (error instanceof StoredDataSourceGone) throw error;
        failures.push(error);
        return false;
      } finally {
        progress({ done: ++done, total });
      }
    };
    const none = new Set<IDBValidKey>();
    const copyEach = async (copied: ReadonlyArray<StoredDatabase>): Promise<boolean> => {
      let whole = true;
      for (const shape of copied) {
        if (!(await attempt(() => this.copyMissing(from, shape, none)))) whole = false;
      }
      return whole;
    };
    const missing: string[] = [];
    if (!(await copyEach(shared))) missing.push("model files, kits or club files");
    const notMoved = new Set<string>();
    for (const shape of worlds) {
      const moved = await attempt(async () => {
        if ((await this.withStored(shape.name, hasRecords)) === true) {
          alreadyHere += 1;
          return;
        }
        await this.copyMissing(from, shape, none);
        if ((await this.withStored(shape.name, hasRecords)) === true) brought += 1;
      });
      if (!moved) notMoved.add(shape.name.slice(WORLD_DATABASE_PREFIX.length));
    }
    for (const shape of index) {
      await this.copyMissing(from, shape, new Set([...deletedHere, ...notMoved])).catch(
        (error: unknown) => {
          if (error instanceof StoredDataSourceGone) throw error;
        },
      );
    }
    const listed = await this.worlds.relistStored().then(
      () => true,
      (error: unknown) => {
        failures.push(error);
        return false;
      },
    );
    this.addMissingSettings(await from.settings());
    if (!(await copyEach(versions))) missing.push("saved versions");
    if (failures.length > 0) {
      throw new Error(unmovedText(notMoved.size, worlds.length, missing, !listed, failures[0]));
    }
    return { brought, alreadyHere };
  }
}
