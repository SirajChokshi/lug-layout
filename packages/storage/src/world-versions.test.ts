import { DEFAULT_WORLD_DOCUMENT, worldShards, type WorldHeader } from "@brr/schema/world";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";
import { openDatabase, requestResult, transactionDone } from "./indexed-db.ts";
import {
  IndexedDbWorldRepository,
  versionsDatabaseName,
  worldDatabaseName,
} from "./world-repository.ts";

const HEADER: WorldHeader = {
  name: "Club layout",
  bundleVersion: "test",
  view: { targetX: 0, targetY: 0, targetZ: 0, distance: 1, yaw: 0, pitch: 0 },
  disclaimer: "disclaimer",
  ...DEFAULT_WORLD_DOCUMENT,
};
const BASEPLATE_STEP = 640;

function baseplates(count: number) {
  return worldShards(
    Array.from({ length: count }, (_, i) => ({
      ref: "ldraw:3811",
      color: 2,
      x: i * BASEPLATE_STEP,
      z: 0,
      yPlates: 0,
      rot: 0 as const,
    })),
    [],
  );
}

function repositoryOn(factory: IDBFactory): IndexedDbWorldRepository {
  return new IndexedDbWorldRepository(factory, null);
}

async function saveBaseplates(worlds: IndexedDbWorldRepository, id: string, count: number) {
  await worlds.save(id, {
    header: HEADER,
    put: baseplates(count),
    drop: [],
    putNotes: [],
    dropNotes: [],
  });
}

async function baseplatesIn(worlds: IndexedDbWorldRepository, id: string, version: number) {
  const read = await worlds.readVersion(id, version);
  return read.ok ? read.value.manifest.placements : read.issues;
}

async function rewriteList(
  factory: IDBFactory,
  id: string,
  rewritten: (list: string) => string,
): Promise<void> {
  const db = await openDatabase(factory, versionsDatabaseName(id), [{ name: "versions" }]);
  const transaction = db.transaction("versions", "readwrite");
  const store = transaction.objectStore("versions");
  store.put(rewritten(String(await requestResult(store.get("versions")))), "versions");
  await transactionDone(transaction);
  db.close();
}

it("numbers a new version after every copy it holds, so a list it can't read never costs an older version its copy", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, baseplates(3), []);
  await worlds.saveVersion(id, "Three");
  await rewriteList(factory, id, (list) => list.slice(0, -5));

  await saveBaseplates(worlds, id, 1);
  expect((await worlds.saveVersion(id, "One")).version).toBe(2);

  expect(await baseplatesIn(worlds, id, 1)).toBe(3);
  expect(await baseplatesIn(worlds, id, 2)).toBe(1);
});

it("lists a version a newer app wrote with a field this one doesn't know, and keeps that field and any entry it can't read when it saves or deletes another", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, baseplates(3), []);
  await worlds.saveVersion(id, "Three");
  const newer = { version: 1, name: "Three", savedAt: 5, note: "before the show" };
  const unreadable = { version: "two", label: "Later" };
  await rewriteList(factory, id, () => JSON.stringify([newer, unreadable]));

  expect((await worlds.versions(id)).map(({ name }) => name)).toEqual(["Three"]);
  await worlds.saveVersion(id, "Again");
  await worlds.removeVersion(id, 2);

  const lists: unknown[] = [];
  await rewriteList(factory, id, (list) => {
    lists.push(JSON.parse(list));
    return list;
  });
  expect(lists).toEqual([[newer, unreadable]]);
});

it("asks the browser to put a version on disk before it is listed, as it does for the world itself", async () => {
  const factory = new IDBFactory();
  const asked = new Map<string, IDBTransactionDurability | undefined>();
  const open = factory.open.bind(factory);
  factory.open = (name, version) => {
    const request = open(name, version);
    request.addEventListener("success", () => {
      const db = request.result;
      const start = db.transaction.bind(db);
      db.transaction = (stores, mode, options) => {
        if (mode === "readwrite") asked.set(name, options?.durability);
        return start(stores, mode, options);
      };
    });
    return request;
  };
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, baseplates(1), []);
  await worlds.saveVersion(id, "One");

  expect(asked.get(worldDatabaseName(id))).toBe("strict");
  expect(asked.get(versionsDatabaseName(id))).toBe("strict");
});

it("keeps a world's versions when deleting the world fails, and deletes the world when only its versions can't be deleted", async () => {
  const factory = new IDBFactory();
  const remove = factory.deleteDatabase.bind(factory);
  let undeletable = "";
  factory.deleteDatabase = (name) => {
    if (name === undeletable) throw new Error("the disk failed");
    return remove(name);
  };
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, baseplates(3), []);
  await worlds.saveVersion(id, "Three");

  undeletable = worldDatabaseName(id);
  await expect(worlds.remove(id)).rejects.toThrow("the disk failed");
  expect((await worlds.read(id)).ok).toBe(true);
  expect(await baseplatesIn(worlds, id, 1)).toBe(3);

  undeletable = versionsDatabaseName(id);
  await worlds.remove(id);
  expect(await worlds.list()).toEqual([]);
  expect((await worlds.read(id)).ok).toBe(false);
});
