import { CLUB_LIBRARY_VERSION } from "@brr/schema/club-library";
import { DEFAULT_WORLD_DOCUMENT, type WorldHeader } from "@brr/schema/world";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { storageModule } from "./storage.module.ts";
import { StoredDataSourceGone, type StoredDataSource, type StoredPage } from "./stored-data.ts";
import {
  CLUB_LIBRARY_REPOSITORY,
  INDEXED_DB,
  PERSISTENT_STORAGE,
  STORED_DATA,
  WORLD_REPOSITORY,
} from "./tokens.ts";
import {
  contentSha256,
  DELETED_WORLDS_DATABASE,
  IMPORT_DATABASE,
  versionsDatabaseName,
  WORLD_INDEX_DATABASE,
  worldDatabaseName,
  type IWorldRepository,
  type StoredImport,
} from "./world-repository.ts";

const LARGE_FILE_BYTES = 3_000_000;

const fakeStorage = {
  getItem(this: Record<string, string>, key: string): string | null {
    return Object.hasOwn(this, key) ? (this[key] ?? null) : null;
  },
  setItem(this: Record<string, string>, key: string, value: string): void {
    this[key] = value;
  },
};

beforeEach(() => {
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function address(factory = new IDBFactory()) {
  const container = new Container();
  container.load(storageModule);
  container.rebind(INDEXED_DB).toConstantValue(factory);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  const settings: Record<string, string> = Object.create(fakeStorage);
  return {
    worlds: container.get(WORLD_REPOSITORY),
    club: container.get(CLUB_LIBRARY_REPOSITORY),
    stored: container.get(STORED_DATA),
    settings,
    here<T>(use: () => Promise<T>): Promise<T> {
      vi.stubGlobal("localStorage", settings);
      return use();
    },
  };
}

type Address = ReturnType<typeof address>;

function header(name: string): WorldHeader {
  return {
    name,
    bundleVersion: "test",
    view: { targetX: 0, targetY: 0, targetZ: 0, distance: 1, yaw: 0, pitch: 0 },
    disclaimer: "disclaimer",
    ...DEFAULT_WORLD_DOCUMENT,
  };
}

async function newLayout(worlds: IWorldRepository, name: string): Promise<string> {
  return (await worlds.create(header(name), [], [])).id;
}

async function largeModel(fill: number): Promise<StoredImport> {
  const bytes = new Uint8Array(LARGE_FILE_BYTES).fill(fill);
  return { sha256: await contentSha256(bytes), name: `model-${fill}.ldr`, bytes };
}

async function layoutNames(worlds: IWorldRepository): Promise<string[]> {
  return (await worlds.list()).map(({ name }) => name).toSorted();
}

async function move(from: Address, to: Address, source: StoredDataSource = from.stored) {
  const settings = await from.here(() => from.stored.settings());
  const reading: StoredDataSource = {
    databases: () => source.databases(),
    page: (database, after) => source.page(database, after),
    settings: async () => settings,
  };
  return to.here(() => to.stored.bringMissing(reading, () => undefined));
}

it("brings every layout, model file, kit and setting to an empty address, reading the model files a few at a time", async () => {
  const old = address();
  const fresh = address();
  const id = await newLayout(old.worlds, "Club show");
  await old.worlds.putSheetSets(id, [{ name: "Sheets" }]);
  const models = await Promise.all([1, 2, 3].map(largeModel));
  await old.worlds.putImportedFiles(models);
  const kit = { id: "kit", name: "Station", library: "club", placements: 1, track: 0 } as const;
  await old.worlds.putKit(kit, new Uint8Array([1, 2, 3]));
  old.settings["brr.panels"] = "folded";
  old.settings["another-app"] = "not ours";
  const pages: StoredPage[] = [];
  const watched: StoredDataSource = {
    databases: () => old.stored.databases(),
    page: async (database, after) => {
      const page = await old.stored.page(database, after);
      pages.push(page);
      return page;
    },
    settings: () => old.stored.settings(),
  };

  expect(await move(old, fresh, watched)).toEqual({ brought: 1, alreadyHere: 0 });

  expect(await fresh.worlds.list()).toEqual(await old.worlds.list());
  expect(await fresh.worlds.read(id)).toEqual(await old.worlds.read(id));
  expect(await fresh.worlds.sheetSets(id)).toEqual([{ name: "Sheets" }]);
  for (const model of models) {
    expect((await fresh.worlds.importedFile(model.sha256))?.bytes).toEqual(model.bytes);
  }
  expect(await fresh.worlds.kits()).toEqual(await old.worlds.kits());
  expect(await fresh.worlds.kitArchive("kit")).toEqual(new Uint8Array([1, 2, 3]));
  expect({ ...fresh.settings }).toEqual({ "brr.panels": "folded" });
  const modelsPerPage = pages.map(
    ({ records }) =>
      records.filter(({ key }) => models.some(({ sha256 }) => sha256 === key)).length,
  );
  expect(Math.max(...modelsPerPage)).toBe(2);
});

it("moving again brings only what's missing: it keeps edits and settings made at the new address, and neither brings back a layout deleted there nor deletes one deleted at the old address", async () => {
  const old = address();
  const fresh = address();
  const edited = await newLayout(old.worlds, "Edited");
  const deletedThere = await newLayout(old.worlds, "Deleted at the new address");
  const deletedHere = await newLayout(old.worlds, "Deleted at the old address");
  old.settings["brr.panels"] = "folded";
  await move(old, fresh);

  await fresh.worlds.save(edited, {
    header: header("Edited at the new address"),
    put: [],
    drop: [],
    putNotes: [],
    dropNotes: [],
  });
  fresh.settings["brr.panels"] = "open";
  await fresh.worlds.tombstone(deletedThere);
  await fresh.worlds.remove(deletedThere);
  await old.worlds.tombstone(deletedHere);
  await old.worlds.remove(deletedHere);
  await newLayout(old.worlds, "Made later");

  expect(await move(old, fresh)).toEqual({ brought: 1, alreadyHere: 1 });
  expect(await layoutNames(fresh.worlds)).toEqual([
    "Deleted at the old address",
    "Edited at the new address",
    "Made later",
  ]);
  expect(await fresh.worlds.tombstoned(deletedHere)).toBe(false);
  expect(fresh.settings["brr.panels"]).toBe("open");
  expect(await layoutNames(old.worlds)).toEqual([
    "Deleted at the new address",
    "Edited",
    "Made later",
  ]);
});

it("brings a layout's saved versions, and every layout even when some versions can't be read, saying so", async () => {
  const old = address();
  const fresh = address();
  const id = await newLayout(old.worlds, "Club show");
  await newLayout(old.worlds, "Other show");
  await old.worlds.saveVersion(id, "Before the show");
  let readable = false;
  const failing: StoredDataSource = {
    databases: () => old.stored.databases(),
    page: async (database, after) => {
      if (!readable && database === versionsDatabaseName(id)) throw new Error("the disk failed");
      return old.stored.page(database, after);
    },
    settings: () => old.stored.settings(),
  };

  await expect(move(old, fresh, failing)).rejects.toThrow(
    "every layout moved, but some of their saved versions didn't (the disk failed).",
  );
  expect(await layoutNames(fresh.worlds)).toEqual(["Club show", "Other show"]);

  readable = true;
  expect(await move(old, fresh, failing)).toEqual({ brought: 0, alreadyHere: 2 });
  expect(await fresh.worlds.readVersion(id, 1)).toEqual(await old.worlds.readVersion(id, 1));
  expect((await fresh.worlds.versions(id)).map(({ name }) => name)).toEqual(["Before the show"]);
});

function unreadable(factory: IDBFactory, names: ReadonlyArray<string>): { mend(): void } {
  const open = factory.open.bind(factory);
  const refusing = vi.spyOn(factory, "open").mockImplementation((name, version) => {
    if (names.includes(name)) throw new DOMException("The disk can't be read.", "UnknownError");
    return open(name, version);
  });
  return { mend: () => refusing.mockRestore() };
}

it("brings every layout it can read when a layout, the model files and the world list can't be opened, says what's missing, and brings the rest the next time", async () => {
  const disk = new IDBFactory();
  const old = address(disk);
  const fresh = address();
  const broken = await newLayout(old.worlds, "Broken");
  await newLayout(old.worlds, "Club show");
  await newLayout(old.worlds, "Other show");
  const model = await largeModel(1);
  await old.worlds.putImportedFiles([model]);
  await newLayout(fresh.worlds, "Made here");
  const damage = unreadable(disk, [
    worldDatabaseName(broken),
    IMPORT_DATABASE,
    WORLD_INDEX_DATABASE,
  ]);

  await expect(move(old, fresh)).rejects.toThrow(
    "1 of 3 layouts didn't move, and neither did some model files, kits or club files (The disk can't be read.).",
  );
  expect(await layoutNames(fresh.worlds)).toEqual(["Club show", "Made here", "Other show"]);

  damage.mend();
  expect(await move(old, fresh)).toEqual({ brought: 1, alreadyHere: 2 });
  expect(await layoutNames(fresh.worlds)).toEqual([
    "Broken",
    "Club show",
    "Made here",
    "Other show",
  ]);
  expect((await fresh.worlds.importedFile(model.sha256))?.bytes).toEqual(model.bytes);
});

it("counts a layout that can't be opened, so the page still offers to move them", async () => {
  const disk = new IDBFactory();
  const old = address(disk);
  const broken = await newLayout(old.worlds, "Broken");
  unreadable(disk, [worldDatabaseName(broken)]);

  expect(await old.stored.layouts()).toBe(1);
});

it("stops at the first unanswered question once the old address is gone", async () => {
  const old = address();
  const fresh = address();
  await newLayout(old.worlds, "Club show");
  await newLayout(old.worlds, "Other show");
  const page = vi.fn<StoredDataSource["page"]>(() =>
    Promise.reject(new StoredDataSourceGone("Keep its tab open.")),
  );

  await expect(
    move(old, fresh, {
      databases: () => old.stored.databases(),
      page,
      settings: () => old.stored.settings(),
    }),
  ).rejects.toThrow("Keep its tab open.");
  expect(page).toHaveBeenCalledTimes(1);
});

it("brings the club library a few files at a time", async () => {
  const old = address();
  const fresh = address();
  const files = await Promise.all([1, 2, 3].map(largeModel));
  await old.club.write(
    { version: CLUB_LIBRARY_VERSION, folder: "Club", entries: [] },
    new Map(files.map(({ sha256, bytes }) => [sha256, bytes])),
  );
  const sizes: number[] = [];

  await move(old, fresh, {
    databases: () => old.stored.databases(),
    page: async (database, after) => {
      const page = await old.stored.page(database, after);
      sizes.push(page.records.length);
      return page;
    },
    settings: () => old.stored.settings(),
  });

  expect(sizes).toEqual([2, 2]);
  expect(await fresh.club.read()).toEqual(await old.club.read());
  for (const { sha256, bytes } of files) expect(await fresh.club.bytes(sha256)).toEqual(bytes);
});

it("keeps a layout deleted at the new address when its deletion list can't be read, and moves the rest on retry", async () => {
  const old = address();
  const disk = new IDBFactory();
  const fresh = address(disk);
  const deleted = await newLayout(old.worlds, "Deleted here");
  await old.worlds.saveVersion(deleted, "Earlier");
  await move(old, fresh);
  await fresh.worlds.tombstone(deleted);
  await fresh.worlds.remove(deleted);
  await newLayout(old.worlds, "Added later");

  const damage = unreadable(disk, [DELETED_WORLDS_DATABASE]);
  await expect(move(old, fresh)).rejects.toThrow("The disk can't be read.");
  expect(await layoutNames(fresh.worlds)).toEqual([]);
  damage.mend();

  expect(await move(old, fresh)).toEqual({ brought: 1, alreadyHere: 0 });
  expect(await layoutNames(fresh.worlds)).toEqual(["Added later"]);
  expect(await fresh.worlds.tombstoned(deleted)).toBe(true);
});

it("still moves layouts when the old address can't read its deletion list", async () => {
  const disk = new IDBFactory();
  const old = address(disk);
  const fresh = address();
  await newLayout(old.worlds, "Club show");
  unreadable(disk, [DELETED_WORLDS_DATABASE]);

  expect(await move(old, fresh)).toEqual({ brought: 1, alreadyHere: 0 });
  expect(await layoutNames(fresh.worlds)).toEqual(["Club show"]);
});

it("finishes moving settings and saved versions when full storage keeps a layout off the Worlds list, and says so", async () => {
  const disk = new IDBFactory();
  const old = address(disk);
  const fresh = address();
  const id = await newLayout(old.worlds, "Club show");
  await old.worlds.saveVersion(id, "Before the show");
  old.settings["brr.panels"] = "folded";
  const damage = unreadable(disk, [WORLD_INDEX_DATABASE]);
  const put = IDBObjectStore.prototype.put;
  const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    ...args: Parameters<typeof put>
  ) {
    const request = put.apply(this, args);
    if (this.name === "worlds") {
      const { transaction } = this;
      request.addEventListener("success", () => {
        transaction.abort();
        const error = new DOMException("The quota has been exceeded.", "QuotaExceededError");
        Object.defineProperty(transaction, "error", { value: error });
      });
    }
    return request;
  });

  await expect(move(old, fresh)).rejects.toThrow(
    "every layout moved, but some layouts couldn't be added to the Worlds list (The quota has been exceeded.).",
  );
  full.mockRestore();
  expect(await layoutNames(fresh.worlds)).toEqual([]);
  expect(fresh.settings["brr.panels"]).toBe("folded");
  expect((await fresh.worlds.versions(id)).map(({ name }) => name)).toEqual(["Before the show"]);

  damage.mend();
  expect(await move(old, fresh)).toEqual({ brought: 0, alreadyHere: 1 });
  expect(await layoutNames(fresh.worlds)).toEqual(["Club show"]);
});
