import { DEFAULT_WORLD_DOCUMENT, worldShards, type WorldHeader } from "@brr/schema/world";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { openDatabase, requestResult, transactionDone } from "./indexed-db.ts";
import { storageModule } from "./storage.module.ts";
import { IMPORT_COMPACTOR, INDEXED_DB, PERSISTENT_STORAGE, WORLD_REPOSITORY } from "./tokens.ts";
import {
  contentSha256,
  IMPORT_DATABASE,
  IMPORT_STORE,
  withImportDatabase,
} from "./world-repository.ts";

const utf8 = new TextEncoder();
const ARCHIVE_BYTES = 65_536;
const NO_PAUSE = async (): Promise<void> => undefined;

const HEADER: WorldHeader = {
  name: "My layout",
  bundleVersion: "test",
  view: { targetX: 0, targetY: 0, targetZ: 0, distance: 1, yaw: 0, pitch: 0 },
  disclaimer: "disclaimer",
  ...DEFAULT_WORLD_DOCUMENT,
};

interface RawImport {
  readonly sha256: string;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly number?: number;
}

function storage(factory: IDBFactory) {
  const container = new Container();
  container.load(storageModule);
  container.rebind(INDEXED_DB).toConstantValue(factory);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  return { worlds: container.get(WORLD_REPOSITORY), compactor: container.get(IMPORT_COMPACTOR) };
}

async function storedTheOldWay(name: string, text: string, at: number): Promise<RawImport> {
  const own = utf8.encode(text);
  const archive = new Uint8Array(ARCHIVE_BYTES);
  archive.set(own, at);
  return { sha256: await contentSha256(own), name, bytes: archive.subarray(at, at + own.length) };
}

async function putRaw(factory: IDBFactory, records: ReadonlyArray<RawImport>): Promise<void> {
  await withImportDatabase(factory, async (db) => {
    const transaction = db.transaction(IMPORT_STORE, "readwrite");
    for (const record of records) transaction.objectStore(IMPORT_STORE).put(record);
    await transactionDone(transaction);
  });
}

async function rawImports(factory: IDBFactory): Promise<ReadonlyArray<RawImport>> {
  return withImportDatabase(factory, (db) =>
    requestResult(db.transaction(IMPORT_STORE).objectStore(IMPORT_STORE).getAll()),
  );
}

function asStored(record: RawImport) {
  return {
    sha256: record.sha256,
    name: record.name,
    number: record.number,
    byteOffset: record.bytes.byteOffset,
    byteLength: record.bytes.byteLength,
    buffer: new Uint8Array(record.bytes.buffer),
  };
}

async function contents(record: RawImport) {
  return {
    name: record.name,
    number: record.number,
    text: new TextDecoder().decode(record.bytes),
    hashesToItsKey: (await contentSha256(record.bytes)) === record.sha256,
    ownBuffer: record.bytes.buffer.byteLength === record.bytes.byteLength,
  };
}

async function everyOtherStore(factory: IDBFactory) {
  const dumped: Record<string, unknown> = {};
  for (const { name, version } of await factory.databases()) {
    if (name === undefined || name === IMPORT_DATABASE) continue;
    const db = await openDatabase(factory, name, [], version);
    for (const store of db.objectStoreNames) {
      const read = db.transaction(store).objectStore(store);
      dumped[`${name}/${store}`] = {
        keys: await requestResult(read.getAllKeys()),
        values: await requestResult(read.getAll()),
      };
    }
    db.close();
  }
  return dumped;
}

it("rewrites a model file stored as a view into the whole archive it came from to exactly its own bytes, with the same content, hash, name and number", async () => {
  const factory = new IDBFactory();
  const { worlds, compactor } = storage(factory);
  await worlds.importNames([{ sha256: "warm up", name: "warm up" }]);
  const cabin = await storedTheOldWay(
    "my-signal-cabin.ldr",
    "0 Signal cabin\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
    1_000,
  );
  await putRaw(factory, [{ ...cabin, number: 2 }]);

  const outcome = await compactor.compact(NO_PAUSE);
  const [stored] = await rawImports(factory);
  if (!stored) throw new Error("the record is gone");

  expect({ outcome, stored: await contents(stored) }).toEqual({
    outcome: {
      compacted: 1,
      mismatched: 0,
      freedBytes: ARCHIVE_BYTES - cabin.bytes.byteLength,
    },
    stored: {
      name: "my-signal-cabin.ldr",
      number: 2,
      text: "0 Signal cabin\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
      hashesToItsKey: true,
      ownBuffer: true,
    },
  });
});

it("leaves a record whose bytes don't match its sha256 exactly as stored and reports it, and changes nothing on a second run", async () => {
  const factory = new IDBFactory();
  const { worlds, compactor } = storage(factory);
  await worlds.importNames([{ sha256: "warm up", name: "warm up" }]);
  const shed = await storedTheOldWay(
    "my-shed.mpd",
    "0 FILE my-shed.mpd\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 my-brick.dat\n",
    2_000,
  );
  const kiosk = await storedTheOldWay(
    "my-kiosk.ldr",
    "0 Kiosk\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 3010.dat\n",
    9_000,
  );
  const damaged = {
    ...kiosk,
    sha256: shed.sha256.replace(/^./u, (first) => (first === "0" ? "1" : "0")),
  };
  await putRaw(factory, [shed, damaged]);
  const damagedBefore = (await rawImports(factory)).find((r) => r.sha256 === damaged.sha256);
  if (!damagedBefore) throw new Error("the damaged record wasn't stored");

  const first = await compactor.compact(NO_PAUSE);
  const afterFirst = (await rawImports(factory)).map(asStored);
  const second = await compactor.compact(NO_PAUSE);
  const afterSecond = (await rawImports(factory)).map(asStored);

  expect({
    first,
    second,
    damaged: afterFirst.find((r) => r.sha256 === damaged.sha256),
  }).toEqual({
    first: { compacted: 1, mismatched: 1, freedBytes: ARCHIVE_BYTES - shed.bytes.byteLength },
    second: { compacted: 0, mismatched: 1, freedBytes: 0 },
    damaged: asStored(damagedBefore),
  });
  expect(afterSecond).toEqual(afterFirst);
});

it("leaves every record readable with its own content when a run stops partway, one record per transaction, and a later run finishes the job", async () => {
  const factory = new IDBFactory();
  const { worlds, compactor } = storage(factory);
  await worlds.importNames([{ sha256: "warm up", name: "warm up" }]);
  const files = await Promise.all(
    ["my-tree.ldr", "my-shed.mpd", "my-kiosk.ldr"].map((name, index) =>
      storedTheOldWay(
        name,
        `0 ${name}\n1 ${index + 1} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n`,
        index * 500,
      ),
    ),
  );
  await putRaw(factory, files);
  let pauses = 0;
  const stopAtSecond = async (): Promise<void> => {
    pauses++;
    if (pauses === 2) throw new Error("the tab closed");
  };

  const stopped = await compactor.compact(stopAtSecond).catch((error: unknown) => String(error));
  const midway = await Promise.all(files.map((file) => worlds.importedFile(file.sha256)));
  const compactedMidway = (await rawImports(factory)).filter(
    (record) => record.bytes.buffer.byteLength === record.bytes.byteLength,
  ).length;
  const finished = await compactor.compact(NO_PAUSE);
  const after = await Promise.all((await rawImports(factory)).map(contents));

  expect({
    stopped,
    readable: await Promise.all(
      midway.map(
        async (file) => file !== undefined && (await contentSha256(file.bytes)) === file.sha256,
      ),
    ),
    compactedMidway,
    finished: finished.compacted,
    after: after.map((record) => [record.hashesToItsKey, record.ownBuffer]),
  }).toEqual({
    stopped: "Error: the tab closed",
    readable: [true, true, true],
    compactedMidway: 1,
    finished: 2,
    after: [
      [true, true],
      [true, true],
      [true, true],
    ],
  });
});

it("touches no world, plan, kit or other store", async () => {
  const factory = new IDBFactory();
  const { worlds, compactor } = storage(factory);
  const shards = worldShards([{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
  await worlds.create(HEADER, shards, []);
  await worlds.putKit(
    { id: "kit-1", name: "Passing siding", library: "personal", placements: 2, track: 9 },
    utf8.encode("kit archive"),
  );
  await putRaw(factory, [await storedTheOldWay("my-tree.ldr", "0 Tree\n", 100)]);
  const before = await everyOtherStore(factory);

  expect((await compactor.compact(NO_PAUSE)).compacted).toBe(1);
  expect(await everyOtherStore(factory)).toEqual(before);
});
