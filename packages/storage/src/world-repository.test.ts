import { planManifest, planShards, type PlanArchive } from "@brr/schema/plan";
import {
  BASE_LAYER,
  DEFAULT_WORLD_DOCUMENT,
  WORLD_FILE_REASON,
  canonicalJson,
  importRef,
  noteShards,
  shardEntry,
  shardName,
  shardToV3,
  worldManifest,
  worldShards,
  type ImportedFile,
  type KitIndexEntry,
  type PlacementRecordV1,
  type StationsFileV1,
  type WorldArchive,
  type WorldHeader,
} from "@brr/schema/world";
import v1Manifest from "../../test-fixtures/world-schema/v1/manifest.json" with { type: "json" };
import v1ShardWest from "../../test-fixtures/world-schema/v1/shards/-1_0.json" with { type: "json" };
import v1Shard from "../../test-fixtures/world-schema/v1/shards/0_0.json" with { type: "json" };
import { IDBDatabase, IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import type { PersistentStorage } from "./persistent-storage.ts";
import { storageModule } from "./storage.module.ts";
import { INDEXED_DB, PERSISTENT_STORAGE, WORLD_REPOSITORY } from "./tokens.ts";
import {
  DELETED_WORLDS_DATABASE,
  IMPORT_DATABASE,
  WORLD_INDEX_DATABASE,
  contentSha256,
  IndexedDbWorldRepository,
  WORLD_DATABASE_VERSION,
  WorldNotStored,
  WorldSavedElsewhere,
  worldDatabaseName,
} from "./world-repository.ts";
import {
  StoredByNewerVersion,
  deleteDatabase,
  openDatabase,
  requestResult,
  transactionDone,
} from "./indexed-db.ts";
import { readZip, writeStoredZip } from "./zip.ts";

const utf8 = new TextEncoder();

const NO_DATABASE: IDBFactory = {
  open: () => {
    throw new Error("archives are packed and read without a database");
  },
  deleteDatabase: () => {
    throw new Error("archives are packed and read without a database");
  },
  cmp: () => 0,
  databases: async () => [],
};

const HEADER: WorldHeader = {
  name: "Imported models",
  bundleVersion: "test",
  view: { targetX: 0, targetY: 0, targetZ: 0, distance: 1, yaw: 0, pitch: 0 },
  disclaimer: "disclaimer",
  ...DEFAULT_WORLD_DOCUMENT,
};

const NO_NOTES = { putNotes: [], dropNotes: [] } as const;

async function modelFile(name: string, text: string): Promise<ImportedFile> {
  const bytes = utf8.encode(text);
  return { sha256: await contentSha256(bytes), name, bytes };
}

function placing(placed: ReadonlyArray<ImportedFile>): PlacementRecordV1[] {
  return placed.map((file, i) => ({
    ref: importRef(file.sha256),
    color: 0,
    x: i * 640,
    z: 0,
    yPlates: 0,
    rot: 0,
  }));
}

function archivePlacing(
  placed: ReadonlyArray<ImportedFile>,
  carried: ReadonlyArray<ImportedFile>,
): WorldArchive {
  const shards = worldShards(placing(placed), []);
  return {
    manifest: worldManifest(HEADER, shards.map(shardEntry)),
    shards,
    notes: [],
    credits: "credits",
    imports: carried,
  };
}

it("carries each placed model file under its content hash, and one the world keeps unplaced, refuses one that is altered or neither placed nor kept, and reads the world without one that is missing", async () => {
  const repository = new IndexedDbWorldRepository(NO_DATABASE, null);
  const road = await modelFile("custom road.ldr", "0 Road\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat\n");
  const modular = await modelFile(
    "modular.mpd",
    "0 FILE a.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
  );

  const read = await repository.readArchive(
    repository.packArchive(archivePlacing([road, modular], [road, modular])),
  );
  expect(read.ok && read.value.imports.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
    { ...road, name: "custom road.ldr" },
    modular,
  ]);

  const altered = { ...road, bytes: utf8.encode("0 Road, edited after hashing\n") };
  const tampered = await repository.readArchive(
    repository.packArchive(archivePlacing([road], [altered])),
  );
  expect(tampered.ok ? [] : tampered.issues.map((issue) => issue.message)).toContain(
    "does not hash to the SHA-256 in its path",
  );

  const missing = await repository.readArchive(
    repository.packArchive(archivePlacing([road, modular], [modular])),
  );
  expect(
    missing.ok && {
      placed: missing.value.shards.flatMap((shard) => shard.placements.map(({ ref }) => ref)),
      carried: missing.value.imports,
    },
  ).toEqual({
    placed: [importRef(road.sha256), importRef(modular.sha256)],
    carried: [modular],
  });

  const unplaced = await repository.readArchive(
    repository.packArchive(archivePlacing([road], [road, modular])),
  );
  expect(unplaced.ok ? [] : unplaced.issues.map((issue) => issue.message)).toEqual([
    "is not used by any placement",
  ]);

  const keeping = archivePlacing([road], [road, modular]);
  const kept = await repository.readArchive(
    repository.packArchive({
      ...keeping,
      manifest: { ...keeping.manifest, models: [modular.sha256] },
    }),
  );
  expect(kept.ok && kept.value.imports.map((file) => file.name).toSorted()).toEqual([
    "custom road.ldr",
    "modular.mpd",
  ]);
});

it("stores each model file a world archive carries in bytes of its own, not in the whole archive it was read from", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const road = await modelFile("custom road.ldr", "0 Road\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat\n");
  const modular = await modelFile(
    "modular.mpd",
    "0 FILE a.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
  );
  const read = await worlds.readArchive(
    worlds.packArchive(archivePlacing([road, modular], [road, modular])),
  );
  if (!read.ok) throw new Error(`the archive didn't read: ${JSON.stringify(read.issues)}`);

  const carried = read.value.imports
    .map((file) => [file.name, file.bytes.buffer.byteLength] as const)
    .toSorted(([a], [b]) => a.localeCompare(b));
  await worlds.putImportedFiles(read.value.imports.map((file) => ({ ...file, number: 1 })));
  const stored = await Promise.all(
    [road, modular].map(async (file) => {
      const kept = await worlds.importedFile(file.sha256);
      return [file.name, kept?.bytes.buffer.byteLength] as const;
    }),
  );

  const ownSizes = [
    [road.name, road.bytes.byteLength],
    [modular.name, modular.bytes.byteLength],
  ];
  expect({ carried, stored }).toEqual({ carried: ownSizes, stored: ownSizes });
});

function planPlacing(
  placed: ReadonlyArray<ImportedFile>,
  carried: ReadonlyArray<ImportedFile>,
): PlanArchive {
  const shards = planShards(placing(placed), []);
  const plan = {
    name: "Table",
    originChunkX: 0,
    originChunkZ: 0,
    maxOverhangMm: 0,
    maxReachMm: 700,
    footprint: { roomWidthMm: 1000, roomDepthMm: 1000, tables: [], obstacles: [] },
  };
  return {
    manifest: planManifest(
      { bundleVersion: "test", plan, disclaimer: "disclaimer" },
      shards.map(shardEntry),
    ),
    shards,
    credits: "credits",
    outputs: {
      "plan.svg": "<svg/>",
      "parts.csv": "",
      "bricklink.xml": "",
      "rebrickable.csv": "",
    },
    imports: carried,
  };
}

it("carries every model file a plan places in the same bytes whichever order they come in, and refuses one that is missing", async () => {
  const repository = new IndexedDbWorldRepository(NO_DATABASE, null);
  const cottage = await modelFile(
    "my-cottage.ldr",
    "0 Cottage\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
  );
  const shed = await modelFile(
    "my-shed.mpd",
    "0 FILE a.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 roof.dat\n0 FILE roof.dat\n3 4 0 0 0 1 0 0 0 0 1\n",
  );
  const placed = [cottage, shed];

  const packed = repository.packPlanArchive(planPlacing(placed, [cottage, shed]));
  const read = await repository.readPlanArchive(packed);
  expect(read.ok && read.value.imports.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
    cottage,
    shed,
  ]);
  expect(repository.packPlanArchive(planPlacing(placed, [shed, cottage]))).toEqual(packed);

  const missing = await repository.readPlanArchive(
    repository.packPlanArchive(planPlacing(placed, [cottage])),
  );
  expect(missing.ok ? [] : missing.issues.map((issue) => issue.message)).toEqual([
    "is used by a placement but missing",
  ]);
});

it("says a ZIP file from another program isn't a file this app saved, opened as a world or as a plan, instead of faulting the first picture in it", async () => {
  const repository = new IndexedDbWorldRepository(NO_DATABASE, null);
  const fromAnotherProgram = writeStoredZip([
    { name: "model.ldr", bytes: utf8.encode("0 Untitled\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n") },
    { name: "thumbnail.png", bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  ]);
  const notSaved = {
    ok: false,
    issues: [
      {
        path: "archive",
        message: "is a ZIP file with no manifest.json",
        code: WORLD_FILE_REASON.notSaved,
      },
    ],
  };

  expect(await repository.readArchive(fromAnotherProgram)).toEqual(notSaved);
  expect(await repository.readPlanArchive(fromAnotherProgram)).toEqual(notSaved);
  expect(await repository.readArchive(writeStoredZip([]))).toEqual(notSaved);
});

class RecordingStorage implements PersistentStorage {
  persistRequests = 0;

  async persist(): Promise<boolean> {
    this.persistRequests++;
    return true;
  }

  async persisted(): Promise<boolean> {
    return this.persistRequests > 0;
  }
}

it("carries model files under the names their owners saved them, in world and plan files, changing only what a file name can't hold", async () => {
  const repository = new IndexedDbWorldRepository(NO_DATABASE, null);
  const names = [
    "Häuserzeile.ldr",
    "Ha\u0308userzeile.ldr",
    "Bob's Diner (v2) [2025] & co, 100% #1.mpd",
    "Вокзал.ldr",
    "駅.ldr",
    "駅".repeat(251) + ".ldr",
    "\u{1f682}.io",
    "aux.ldr",
    "yard.",
    " yard 2.ldr ",
    'a/b\\c:d*e?f"g<h>i|j\tk\u0085l.ldr',
    "yard\u202erdl.\u202c.io",
    ".io",
    "\u3000",
  ];
  const files = await Promise.all(names.map((name, i) => modelFile(name, `0 Model ${i}\n`)));
  const [unnamedStudio, unnamed] = files.slice(-2).map((file) => file.sha256);
  const carriedNames = [
    "Häuserzeile.ldr",
    "Häuserzeile.ldr",
    ...names.slice(2, 5),
    "駅".repeat(83) + ".ldr",
    "\u{1f682}.io",
    "aux.ldr",
    "yard",
    "yard 2.ldr",
    "a_b_c_d_e_f_g_h_i_j_k_l.ldr",
    "yardrdl.io",
    `${unnamedStudio}.io`,
    unnamed,
  ];

  const world = await repository.readArchive(repository.packArchive(archivePlacing(files, files)));
  const plan = await repository.readPlanArchive(
    repository.packPlanArchive(planPlacing(files, files)),
  );

  const readNames = (read: typeof world | typeof plan) => {
    if (!read.ok) return read.issues;
    const bySha256 = new Map(read.value.imports.map((file) => [file.sha256, file.name]));
    return files.map((file) => bySha256.get(file.sha256));
  };
  expect({ world: readNames(world), plan: readNames(plan) }).toEqual({
    world: carriedNames,
    plan: carriedNames,
  });
});

async function packedAgainOnAMac(archive: Uint8Array): Promise<Uint8Array> {
  const entries = await readZip(archive);
  if (!entries.ok) throw new Error("the packed archive can't be read");
  return writeStoredZip(
    [...entries.value].map(([name, bytes]) => ({ name: name.normalize("NFD"), bytes })),
  );
}

it("opens a world and a plan file packed again on a Mac, which spells accented letters in file names as two characters", async () => {
  const repository = new IndexedDbWorldRepository(NO_DATABASE, null);
  const file = await modelFile("Häuserzeile.ldr", "0 Row of houses\n");

  const world = await repository.readArchive(
    await packedAgainOnAMac(repository.packArchive(archivePlacing([file], [file]))),
  );
  const plan = await repository.readPlanArchive(
    await packedAgainOnAMac(repository.packPlanArchive(planPlacing([file], [file]))),
  );

  const carried = (read: typeof world | typeof plan) =>
    read.ok ? read.value.imports.map(({ name, sha256 }) => ({ name, sha256 })) : read.issues;
  const decomposed = [{ name: "Ha\u0308userzeile.ldr", sha256: file.sha256 }];
  expect({ world: carried(world), plan: carried(plan) }).toEqual({
    world: decomposed,
    plan: decomposed,
  });
});

it("asks for persistent storage once, on the first save that changes a world's content", async () => {
  const storage = new RecordingStorage();
  const container = new Container();
  container.load(storageModule);
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(PERSISTENT_STORAGE).toConstantValue(storage);
  const worlds = container.get(WORLD_REPOSITORY);
  const shards = worldShards([{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
  const { id } = await worlds.create(HEADER, [], []);
  await worlds.save(id, { header: HEADER, put: [], drop: [], ...NO_NOTES });
  expect(storage.persistRequests).toBe(0);
  await worlds.save(id, { header: HEADER, put: shards, drop: [], ...NO_NOTES });
  await worlds.save(id, {
    header: HEADER,
    put: [],
    drop: shards.map((shard) => shard.superChunk),
    ...NO_NOTES,
  });
  expect(storage.persistRequests).toBe(1);
});

it("counts every model of a train standing on the rails among the world's placements in its summary", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const loco = { ref: "omr:10133-1", color: 0, reversed: false };
  const header: WorldHeader = {
    ...HEADER,
    consists: [
      {
        ...loco,
        track: {
          on: "track",
          ref: "ldraw:74746",
          heading: 0,
          position: ["0", "0", "0", "0", "0", "0", "0", "0"],
          yPlates: 0,
        },
        route: 0,
        offsetLdu: 0,
        coupled: [
          { ref: "omr:10014-1", color: 0, reversed: false },
          { ref: "omr:10017-1", color: 0, reversed: true },
        ],
      },
    ],
  };
  const shards = worldShards([{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }], []);

  const { id } = await worlds.create(header, shards, []);

  expect((await worlds.list()).find((world) => world.id === id)?.placements).toBe(4);
});

function repositoryOn(factory: IDBFactory) {
  const container = new Container();
  container.load(storageModule);
  container.rebind(INDEXED_DB).toConstantValue(factory);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  return container.get(WORLD_REPOSITORY);
}

it("lets a world be saved again after a delete stopped before removing it, and finishes one that was already recorded as deleted", async () => {
  const factory = new IDBFactory();
  const deleting = repositoryOn(factory);
  const unmarked = await deleting.create(HEADER, [], []);
  const world = await openDatabase(
    factory,
    worldDatabaseName(unmarked.id),
    [{ name: "manifest" }, { name: "shards" }, { name: "sheet-sets" }],
    WORLD_DATABASE_VERSION,
  );
  const transaction = world.transaction("manifest", "readwrite");
  transaction.objectStore("manifest").put(true, "removing");
  await transactionDone(transaction);
  world.close();
  const later = repositoryOn(factory);
  const reopened = await later.read(unmarked.id);
  await later.save(unmarked.id, {
    header: { ...HEADER, name: "kept" },
    put: [],
    drop: [],
    ...NO_NOTES,
  });
  const recorded = await deleting.create(HEADER, [], []);
  await deleting.tombstone(recorded.id);
  const afterRemoval = await repositoryOn(factory).read(recorded.id);
  const saved = await later.read(unmarked.id);
  expect({
    reopened: reopened.ok,
    saved: saved.ok ? saved.value.manifest.name : null,
    afterRemoval: afterRemoval.ok,
    listed: (await later.list()).map((entry) => entry.id),
  }).toEqual({ reopened: true, saved: "kept", afterRemoval: false, listed: [unmarked.id] });
});

it("refuses a change to a world whose stored copy is gone, writing nothing and creating no database, and restores the whole world under its id only while nothing is stored there", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const west = worldShards([{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
  const east = worldShards(
    [{ ref: "ldraw:3811", color: 2, x: 10_240, z: 0, yPlates: 0, rot: 0 }],
    [],
  );
  const { id } = await worlds.create(HEADER, [...west, ...east], []);
  await new Promise<void>((resolve, reject) => {
    const request = factory.deleteDatabase(worldDatabaseName(id));
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });

  const change = worlds.save(id, { header: HEADER, put: west, drop: [], ...NO_NOTES });
  await expect(change).rejects.toBeInstanceOf(WorldNotStored);
  const createdOnRefusal = (await factory.databases()).some(
    ({ name }) => name === worldDatabaseName(id),
  );
  const afterRefusal = await storedShardTexts(factory, id);
  await worlds.restore(id, HEADER, [...west, ...east], []);
  const restored = await worlds.read(id);
  const overwrite = worlds.restore(id, HEADER, west, []);

  expect({
    createdOnRefusal,
    afterRefusal,
    restored: restored.ok ? restored.value.shards.length : restored.issues,
  }).toEqual({ createdOnRefusal: false, afterRefusal: [], restored: 2 });
  await expect(overwrite).rejects.toBeInstanceOf(WorldSavedElsewhere);
  const kept = await worlds.read(id);
  expect(kept.ok ? kept.value.shards.length : kept.issues).toBe(2);
});

function deletion(factory: IDBFactory, name: string): Promise<"blocked" | "deleted"> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.addEventListener("blocked", () => resolve("blocked"));
    request.addEventListener("success", () => resolve("deleted"));
    request.addEventListener("error", () => reject(request.error));
  });
}

it("takes a removed world off the list at once while another tab still has its database open, and deletes the database once that tab lets go", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, [], []);
  const otherTab = await openDatabase(
    factory,
    worldDatabaseName(id),
    [{ name: "manifest" }, { name: "shards" }, { name: "sheet-sets" }],
    WORLD_DATABASE_VERSION,
  );
  const databases = async () => (await factory.databases()).map(({ name }) => name);

  await worlds.remove(id);
  const whileOpen = { listed: await worlds.list(), databases: await databases() };
  otherTab.close();

  await vi.waitFor(async () => expect(await databases()).not.toContain(worldDatabaseName(id)));
  expect(whileOpen).toEqual({
    listed: [],
    databases: expect.arrayContaining([worldDatabaseName(id)]),
  });
});

it("lists a world whose entry a newer version of the app wrote with a field this one doesn't know", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const entry = await worlds.create(HEADER, [], []);
  const db = await openDatabase(factory, WORLD_INDEX_DATABASE, []);
  const transaction = db.transaction("worlds", "readwrite");
  transaction.objectStore("worlds").put({ ...entry, addedLater: "2027" });
  await transactionDone(transaction);
  db.close();

  expect(await worlds.list()).toEqual([entry]);
});

it("leaves out a list entry whose world was deleted and lost its saved copy, and keeps a tombstoned world whose copy is still stored", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const leftover = await worlds.create(HEADER, [], []);
  const marked = await worlds.create(HEADER, [], []);
  const cleared = await worlds.create(HEADER, [], []);
  await worlds.tombstone(leftover.id);
  await worlds.tombstone(marked.id);
  await deleteDatabase(factory, worldDatabaseName(leftover.id));
  await deleteDatabase(factory, worldDatabaseName(cleared.id));

  const listed = (await repositoryOn(factory).list()).map(({ id }) => id).toSorted();

  expect(listed).toEqual([marked.id, cleared.id].toSorted());
});

it("keeps a deleted world's tombstone in a database of its own, apart from the world list, until it's taken back or the world is restored under its id", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const deleted = await worlds.create(HEADER, [], []);
  const takenBack = await worlds.create(HEADER, [], []);
  const untouched = await worlds.create(HEADER, [], []);

  await worlds.tombstone(deleted.id);
  await worlds.tombstone(takenBack.id);
  const written = {
    deleted: await worlds.tombstoned(deleted.id),
    takenBack: await worlds.tombstoned(takenBack.id),
    untouched: await worlds.tombstoned(untouched.id),
    databases: (await factory.databases()).map(({ name }) => name),
  };
  await worlds.untombstone(takenBack.id);
  await worlds.remove(deleted.id);
  const removed = await worlds.tombstoned(deleted.id);
  await worlds.restore(deleted.id, HEADER, [], []);

  expect({
    written,
    afterTakingBack: await worlds.tombstoned(takenBack.id),
    removed,
    afterRestore: await worlds.tombstoned(deleted.id),
    listed: (await worlds.list()).map(({ id }) => id).toSorted(),
  }).toEqual({
    written: {
      deleted: true,
      takenBack: true,
      untouched: false,
      databases: expect.arrayContaining(["brr-deleted-worlds"]),
    },
    afterTakingBack: false,
    removed: true,
    afterRestore: false,
    listed: [deleted.id, takenBack.id, untouched.id].toSorted(),
  });
});

it("refuses to update the model file database while a tab of an older version has it open, rather than waiting, and updates it once that tab lets go, leaving no connection behind", async () => {
  const factory = new IDBFactory();
  const olderTab = await openDatabase(factory, IMPORT_DATABASE, [
    { name: "files", keyPath: "sha256" },
  ]);
  const imports = repositoryOn(factory);
  const file = await modelFile("my-station.ldr", "0 Station");

  await expect(imports.importedFile(file.sha256)).rejects.toThrow(
    `another tab of the editor still has ${IMPORT_DATABASE} open from an older version, so this one can't update it. Close the editor's other tabs and reload`,
  );
  olderTab.close();
  await imports.putImportedFiles([{ ...file, number: 1 }]);

  expect(await imports.importedFile(file.sha256)).toEqual({ ...file, number: 1 });
  expect(await deletion(factory, IMPORT_DATABASE)).toBe("deleted");
});

afterEach(() => {
  vi.useRealTimers();
});

it("gives up on a database the browser doesn't answer for within 30 seconds, as it doesn't while the update before it waits on a tab of an older version, rather than waiting forever, and leaves no connection behind when the answer comes after all", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const factory = new IDBFactory();
  const olderTab = await openDatabase(factory, IMPORT_DATABASE, [
    { name: "files", keyPath: "sha256" },
  ]);
  const imports = repositoryOn(factory);
  const file = await modelFile("my-station.ldr", "0 Station");
  await imports.importedFile(file.sha256).catch(() => undefined);

  const unanswered = imports.importedFile(file.sha256).then(
    () => "answered",
    (error: unknown) => (error instanceof Error ? error.message : error),
  );
  await vi.advanceTimersByTimeAsync(29_999);
  const early = await Promise.race([unanswered, "still waiting"]);
  await vi.advanceTimersByTimeAsync(1);
  const late = await Promise.race([unanswered, "still waiting"]);
  olderTab.close();

  expect({ early, late, left: await deletion(factory, IMPORT_DATABASE) }).toEqual({
    early: "still waiting",
    late: "this browser's storage for the site didn't answer",
    left: "deleted",
  });
});

function updatingFor(factory: IDBFactory, name: string, updateMs: number) {
  const begun = Promise.withResolvers<void>();
  const slow: IDBFactory = {
    open: (opened: string, version?: number) => {
      const request = version === undefined ? factory.open(opened) : factory.open(opened, version);
      if (opened === name) {
        request.addEventListener("upgradeneeded", () => {
          let updated = false;
          setTimeout(() => {
            updated = true;
          }, updateMs);
          const work = (): void => {
            if (updated) return;
            request.transaction?.objectStore("files").count().addEventListener("success", work);
          };
          work();
          begun.resolve();
        });
      }
      return request;
    },
    deleteDatabase: (deleted: string) => factory.deleteDatabase(deleted),
    cmp: (first: unknown, second: unknown) => factory.cmp(first, second),
    databases: () => factory.databases(),
  };
  return { slow, updating: begun.promise };
}

it("keeps waiting for a database the browser takes longer than 30 seconds to update, and reads it once the update is done", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const factory = new IDBFactory();
  const file = await modelFile("my-station.ldr", "0 Station");
  await seedUnnumberedImport(factory, file);
  const { slow, updating } = updatingFor(factory, IMPORT_DATABASE, 40_000);

  const read = repositoryOn(slow)
    .importedFile(file.sha256)
    .catch((error: unknown) => (error instanceof Error ? error.message : error));
  await updating;
  await vi.advanceTimersByTimeAsync(40_000);

  expect(await read).toEqual(file);
});

async function seedV1World(factory: IDBFactory, id: string): Promise<void> {
  const index = await openDatabase(factory, WORLD_INDEX_DATABASE, [
    { name: "worlds", keyPath: "id" },
  ]);
  const listed = index.transaction("worlds", "readwrite");
  listed
    .objectStore("worlds")
    .put({ id, name: v1Manifest.name, placements: 3, track: 2, shards: 2, savedAt: 1 });
  await transactionDone(listed);
  index.close();
  const world = await openDatabase(factory, worldDatabaseName(id), [
    { name: "manifest" },
    { name: "shards" },
  ]);
  const stored = world.transaction(["manifest", "shards"], "readwrite");
  stored.objectStore("manifest").put(canonicalJson(v1Manifest), "manifest");
  stored.objectStore("shards").put(canonicalJson(v1Shard), "0_0");
  stored.objectStore("shards").put(canonicalJson(v1ShardWest), "-1_0");
  await transactionDone(stored);
  world.close();
}

async function storedShardTexts(factory: IDBFactory, id: string): Promise<string[]> {
  const world = await openDatabase(
    factory,
    worldDatabaseName(id),
    [{ name: "manifest" }, { name: "shards" }],
    WORLD_DATABASE_VERSION,
  );
  const texts = await requestResult(world.transaction("shards").objectStore("shards").getAll());
  world.close();
  return texts.map(String);
}

it("opens a world an earlier version saved as schema v1, and keeps saving it as v3 beside the shards it hasn't rewritten", async () => {
  const factory = new IDBFactory();
  await seedV1World(factory, "saved-by-v1");
  const worlds = repositoryOn(factory);

  const opened = await worlds.read("saved-by-v1");
  if (!opened.ok) throw new Error("the v1 world didn't open");
  expect(opened.value.manifest.schemaVersion).toBe(2);
  expect(opened.value.manifest.layers).toEqual([BASE_LAYER]);
  expect(opened.value.shards.map((shard) => shard.placements.length)).toEqual([1, 2]);

  const east = worldShards(
    [{ ref: "ldraw:3811", color: 2, x: 5120, z: 0, yPlates: 0, rot: 0 }],
    [],
  );
  const header: WorldHeader = { ...HEADER, name: "Club loop" };
  await worlds.save("saved-by-v1", { header, put: east, drop: [], ...NO_NOTES });

  const reopened = await worlds.read("saved-by-v1");
  if (!reopened.ok) throw new Error("the upgraded world didn't reopen");
  expect(reopened.value.manifest.placements).toBe(4);
  expect(reopened.value.shards.map((shard) => shard.schemaVersion)).toEqual([2, 2, 2]);
  expect(
    (await storedShardTexts(factory, "saved-by-v1")).map((text) => JSON.parse(text).schemaVersion),
  ).toEqual([1, 1, 3]);
});

async function seedUnnumberedImport(factory: IDBFactory, file: ImportedFile): Promise<void> {
  const imports = await openDatabase(factory, IMPORT_DATABASE, [
    { name: "files", keyPath: "sha256" },
  ]);
  const stored = imports.transaction("files", "readwrite");
  stored.objectStore("files").put({ ...file });
  await transactionDone(stored);
  imports.close();
}

it("keeps the number each model file is listed under with its stored file, finds the numbers a name has and what this device calls a file that arrives under another name, and reads a file an earlier version stored without one as not numbered yet", async () => {
  const factory = new IDBFactory();
  const name = "my-track-module.ldr";
  const file = async (text: string): Promise<ImportedFile> => {
    const bytes = utf8.encode(text);
    return { sha256: await contentSha256(bytes), name, bytes };
  };
  const [earlier, edited, other] = await Promise.all([
    file("0 stored by an earlier version"),
    file("0 edited"),
    file("0 named apart"),
  ]);
  await seedUnnumberedImport(factory, earlier);
  const imports = repositoryOn(factory);
  const names = async (sha256: string) => {
    const { stored, taken } = await imports.importNames([{ sha256, name }]);
    return {
      stored: [...stored],
      taken: [...taken].map(([each, numbers]) => [each, numbers.toSorted()]),
    };
  };

  const before = {
    earlier: await imports.importedFile(earlier.sha256),
    names: await names(earlier.sha256),
  };
  await imports.putImportedFiles([
    { ...edited, number: 2 },
    { ...other, name: "my-station.ldr", number: 1 },
    { ...earlier, number: 1 },
  ]);

  expect({
    before,
    names: await names(other.sha256),
    edited: await imports.importedFile(edited.sha256),
  }).toEqual({
    before: { earlier, names: { stored: [[earlier.sha256, { name }]], taken: [[name, []]] } },
    names: {
      stored: [[other.sha256, { name: "my-station.ldr", number: 1 }]],
      taken: [
        [name, [1, 2]],
        ["my-station.ldr", [1]],
      ],
    },
    edited: { ...edited, number: 2 },
  });
});

const NOTES_HEADER: WorldHeader = {
  ...HEADER,
  layers: [
    BASE_LAYER,
    { id: 1, name: "Notes", kind: "notes", visible: true, locked: false, opacity: 100 },
  ],
};

const ZONE = {
  kind: "zone",
  index: 0,
  layer: 1,
  name: "Town",
  color: "#2ca02c",
  outline: [
    [0, 0],
    [200, 0],
    [200, 200],
  ],
} as const;

const UNREADABLE = "Failed to read large IndexedDB value";

async function worldOfTwoAreasAndANote(factory: IDBFactory) {
  const shards = worldShards(
    [
      { ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 },
      { ref: "ldraw:3811", color: 2, x: 5120, z: 0, yPlates: 0, rot: 0 },
    ],
    [],
  );
  const notes = noteShards([{ ...ZONE, outline: ZONE.outline.map(([x, z]) => [x, z]) }]);
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(NOTES_HEADER, shards, notes, {
    format: "brr.stations",
    schemaVersion: 1,
    nextId: 1,
    stations: [],
  });
  return { worlds, id };
}

async function overwriteStored(factory: IDBFactory, id: string, key: string): Promise<void> {
  const world = await openDatabase(
    factory,
    worldDatabaseName(id),
    [{ name: "manifest" }, { name: "shards" }],
    WORLD_DATABASE_VERSION,
  );
  const writing = world.transaction("shards", "readwrite");
  writing.objectStore("shards").put("x", key);
  await transactionDone(writing);
  world.close();
}

async function partLeftOf(damaged: string) {
  const factory = new IDBFactory();
  const { worlds, id } = await worldOfTwoAreasAndANote(factory);
  await overwriteStored(factory, id, damaged);
  const part = await worlds.readReadablePart(id);
  return {
    whole: (await worlds.read(id)).ok,
    placements: part?.world.manifest.placements,
    notes: part?.world.notes.length,
    stations: part?.world.stations !== undefined,
    unreadAreas: part && `${part.unreadAreas} of ${part.areas}`,
    notesUnread: part?.notesUnread,
    stationsUnread: part?.stationsUnread,
  };
}

it("reads the rest of a world whose stored areas, notes or stations are damaged, and says what it lacks", async () => {
  const { worlds, id } = await worldOfTwoAreasAndANote(new IDBFactory());
  const all = {
    whole: false,
    placements: 2,
    notes: 1,
    stations: true,
    unreadAreas: "0 of 2",
    notesUnread: false,
    stationsUnread: false,
  };
  expect({
    undamaged: await worlds.readReadablePart(id),
    area: await partLeftOf("0_0"),
    notes: await partLeftOf("notes/0_0"),
    stations: await partLeftOf("stations.json"),
  }).toEqual({
    undamaged: null,
    area: { ...all, placements: 1, unreadAreas: "1 of 2" },
    notes: { ...all, notes: 0, notesUnread: true },
    stations: { ...all, stations: false, stationsUnread: true },
  });
});

it("reads a world again one value at a time when reading them together fails, and never drops one it can't read without saying so", async () => {
  const { worlds, id } = await worldOfTwoAreasAndANote(new IDBFactory());
  vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(() => {
    throw new DOMException(UNREADABLE, "UnknownError");
  });
  const onceMore = await worlds.read(id);
  const get = IDBObjectStore.prototype.get;
  vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (
    this: IDBObjectStore,
    key,
  ) {
    if (key === "stations.json") throw new DOMException(UNREADABLE, "UnknownError");
    return get.call(this, key);
  });
  const withoutStations = await worlds.read(id);
  const part = await worlds.readReadablePart(id);
  const checked = await worlds.checkStored(id, []);

  expect({
    onceMore: onceMore.ok && onceMore.value.manifest.placements,
    withoutStations,
    stored: checked.manifest,
    stationsUnread: part?.stationsUnread,
    placements: part?.world.manifest.placements,
  }).toEqual({
    onceMore: 2,
    withoutStations: {
      ok: false,
      issues: [{ path: "stations.json", message: "can't be read" }],
    },
    stored: true,
    stationsUnread: true,
    placements: 2,
  });
});

it("stores a world's note shards beside its parts and drops them on request", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const notes = noteShards([{ ...ZONE, outline: ZONE.outline.map(([x, z]) => [x, z]) }]);
  const { id } = await worlds.create(NOTES_HEADER, [], notes);

  const read = await worlds.read(id);
  expect(read.ok && read.value.notes).toEqual(notes);
  expect(read.ok && read.value.manifest.notes).toBe(1);

  await worlds.save(id, {
    header: NOTES_HEADER,
    put: [],
    drop: [],
    putNotes: [],
    dropNotes: notes.map((shard) => shard.superChunk),
  });
  const dropped = await worlds.read(id);
  expect(dropped.ok && [dropped.value.notes, dropped.value.manifest.noteShards]).toEqual([[], []]);
});

it("refuses to save a placement on a layer the header doesn't list, or a note on a parts layer", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const { id } = await worlds.create(NOTES_HEADER, [], []);
  const onLayerSeven = worldShards(
    [{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0, layer: 7 }],
    [],
  );
  const noteOnParts = noteShards([
    { ...ZONE, layer: 0, outline: ZONE.outline.map(([x, z]) => [x, z]) },
  ]);

  await expect(
    worlds.save(id, { header: NOTES_HEADER, put: onLayerSeven, drop: [], ...NO_NOTES }),
  ).rejects.toThrow("shard 0_0.placements.0.layer: names layer 7, which the manifest doesn't list");
  await expect(
    worlds.save(id, {
      header: NOTES_HEADER,
      put: [],
      drop: [],
      putNotes: noteOnParts,
      dropNotes: [],
    }),
  ).rejects.toThrow("note shard 0_0.notes.0.layer: names layer 0, a parts layer, not a notes one");
  const unchanged = await worlds.read(id);
  expect(unchanged.ok && [unchanged.value.shards, unchanged.value.notes]).toEqual([[], []]);
});

it("keeps each kit's archive apart from its index entry, lists kits by name, refuses an entry the schema doesn't accept and drops both on removal", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const station: KitIndexEntry = {
    id: "b",
    name: "Station throat",
    library: "club",
    placements: 0,
    track: 6,
  };
  const siding: KitIndexEntry = {
    id: "a",
    name: "Passing siding",
    library: "personal",
    placements: 2,
    track: 9,
  };
  const stationBytes = utf8.encode("station archive");
  await worlds.putKit(station, stationBytes);
  await worlds.putKit(siding, utf8.encode("siding archive"));

  const listed = await worlds.kits();
  const archive = await worlds.kitArchive("b");
  await expect(worlds.putKit({ ...siding, id: "c", name: " " }, stationBytes)).rejects.toThrow(
    "the kit wasn't saved",
  );
  await worlds.removeKit("a");

  expect({ listed, archive }).toEqual({ listed: [siding, station], archive: stationBytes });
  expect({ kits: await worlds.kits(), archive: await worlds.kitArchive("a") }).toEqual({
    kits: [station],
    archive: undefined,
  });
});

it("keeps a world's sheet sets beside it, deletes them with the world, and writes none for a world it doesn't list", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const sets = { version: 1, plans: { "plan-0": [{ name: "Yard sheet" }] } };
  const { id } = await worlds.create(HEADER, [], []);
  await worlds.putSheetSets(id, sets);
  const kept = await worlds.sheetSets(id);
  await worlds.remove(id);
  const afterRemove = await worlds.sheetSets(id);
  await worlds.putSheetSets(id, sets);
  const databases = (await factory.databases()).map((database) => database.name);

  expect(kept).toEqual(sets);
  expect(afterRemove).toBeUndefined();
  expect(databases).not.toContain(worldDatabaseName(id));
});

it("writes a world's sheet sets in a strict-durability transaction, so sheet sets it reported stored survive a power cut", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const { id } = await worlds.create(HEADER, [], []);
  const opened = vi.spyOn(IDBDatabase.prototype, "transaction");

  await worlds.putSheetSets(id, { version: 1, plans: {} });
  const written = opened.mock.results.flatMap((result) =>
    result.type === "return" &&
    result.value.mode === "readwrite" &&
    result.value.objectStoreNames.contains("sheet-sets")
      ? [result.value.durability]
      : [],
  );

  expect(written).toEqual(["strict"]);
});

it("writes no sheet sets, and creates no database, for a listed world whose database is gone", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, [], []);
  await deleteDatabase(factory, worldDatabaseName(id));

  await worlds.putSheetSets(id, { version: 1, plans: {} });
  const read = await worlds.sheetSets(id);
  const databases = (await factory.databases()).map((database) => database.name);

  expect({ read, database: databases.includes(worldDatabaseName(id)) }).toEqual({
    read: undefined,
    database: false,
  });
});

it("checks and watches a listed world whose database is gone without creating it, and the watch reports it lost", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, [], []);
  await deleteDatabase(factory, worldDatabaseName(id));
  const lost = vi.fn<() => void>();

  const check = await worlds.checkStored(id, []);
  const stop = worlds.watchStored(id, lost);
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
  stop();
  const databases = (await factory.databases()).map((database) => database.name);

  expect({ check, database: databases.includes(worldDatabaseName(id)) }).toEqual({
    check: { listed: true, manifest: false, missingImports: [] },
    database: false,
  });
});

async function olderWorldDatabase(factory: IDBFactory, id: string): Promise<IDBDatabase> {
  await deleteDatabase(factory, worldDatabaseName(id));
  return openDatabase(factory, worldDatabaseName(id), [{ name: "manifest" }, { name: "shards" }]);
}

it("upgrades a world database an older version left without the sheet-set store, and stores the sheet sets in it", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const sets = { version: 1, plans: { "plan-0": [{ name: "Yard sheet" }] } };
  const { id } = await worlds.create(HEADER, [], []);
  (await olderWorldDatabase(factory, id)).close();

  await worlds.putSheetSets(id, sets);
  const databases = await factory.databases();

  expect({
    read: await worlds.sheetSets(id),
    version: databases.find((database) => database.name === worldDatabaseName(id))?.version,
  }).toEqual({ read: sets, version: WORLD_DATABASE_VERSION });
});

it("refuses to store sheet sets in a world database a tab of an older version still holds open, with the message that tab's upgrade gives", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, [], []);
  const olderTab = await olderWorldDatabase(factory, id);

  await expect(worlds.putSheetSets(id, { version: 1, plans: {} })).rejects.toThrow(
    `another tab of the editor still has ${worldDatabaseName(id)} open from an older version, so this one can't update it. Close the editor's other tabs and reload`,
  );
  olderTab.close();
});

it("tells a tab left open on an older version, once a newer version has updated a world's database, that it can no longer save and to export the world and reload, in place of the browser's version error", async () => {
  const factory = new IDBFactory();
  const olderTab = repositoryOn(factory);
  const { id } = await olderTab.create(HEADER, [], []);
  (await openDatabase(factory, worldDatabaseName(id), [], WORLD_DATABASE_VERSION + 1)).close();

  const refused = olderTab.save(id, { header: HEADER, put: [], drop: [], ...NO_NOTES });

  await expect(refused).rejects.toThrow(
    "a newer version of the editor has updated this browser's storage, so this tab can no longer save. Export the world (File menu, .brr.zip) and reload",
  );
  await expect(refused).rejects.toBeInstanceOf(StoredByNewerVersion);
});

function removingAtFirstOpen(factory: IDBFactory, name: string, remove: () => Promise<void>) {
  let removal: Promise<void> | null = null;
  const removing: IDBFactory = {
    open: (opened: string, version?: number) => {
      const request = version === undefined ? factory.open(opened) : factory.open(opened, version);
      if (opened === name && removal === null) {
        request.addEventListener("success", () => {
          removal = remove();
        });
      }
      return request;
    },
    deleteDatabase: (deleted: string) => factory.deleteDatabase(deleted),
    cmp: (first: unknown, second: unknown) => factory.cmp(first, second),
    databases: () => factory.databases(),
  };
  return { removing, removal: () => removal };
}

it("leaves no database behind when the world is removed while a sheet-set write is opening its older database", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, [], []);
  (await olderWorldDatabase(factory, id)).close();
  const { removing, removal } = removingAtFirstOpen(factory, worldDatabaseName(id), () =>
    worlds.remove(id),
  );

  await repositoryOn(removing).putSheetSets(id, { version: 1, plans: {} });
  await removal();

  await vi.waitFor(async () =>
    expect({
      database: (await factory.databases()).some(({ name }) => name === worldDatabaseName(id)),
      listed: (await worlds.list()).some((world) => world.id === id),
    }).toEqual({ database: false, listed: false }),
  );
});

const SAME_MILLISECOND = 1_765_000_000_000;
const CLOCK_SET_BACK_MS = 60_000;

type WorldId = `${string}-${string}-${string}-${string}-${string}`;

function named(name: string): WorldHeader {
  return { ...HEADER, name };
}

function idsInOrder(count: number): WorldId[] {
  return Array.from(
    { length: count },
    (_, n): WorldId => `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  );
}

it("lists the world saved last first when saves share a millisecond, as New world saves the open world and then creates the new one and a second tab saves straight after, and when the clock is set back", async () => {
  const factory = new IDBFactory();
  const tab = repositoryOn(factory);
  const otherTab = repositoryOn(factory);
  const ids = idsInOrder(3);
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
    const next = ids.shift();
    if (next === undefined) throw new Error("the test made more worlds than it named");
    return next;
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(SAME_MILLISECOND);

  const open = await tab.create(named("World 1"), [], []);
  await tab.save(open.id, { header: named("World 1"), put: [], drop: [], ...NO_NOTES });
  const fresh = await tab.create(named("Fresh"), [], []);
  const reopened = (await otherTab.list())[0]?.name;
  await otherTab.create(named("Elsewhere"), [], []);
  const afterTwoTabs = (await tab.list()).map((entry) => entry.name);
  clock.mockReturnValue(SAME_MILLISECOND - CLOCK_SET_BACK_MS);
  await tab.save(open.id, { header: named("World 1"), put: [], drop: [], ...NO_NOTES });
  const afterClockSetBack = (await otherTab.list()).map((entry) => entry.name);

  expect({ fresh: fresh.name, reopened, afterTwoTabs, afterClockSetBack }).toEqual({
    fresh: "Fresh",
    reopened: "Fresh",
    afterTwoTabs: ["Elsewhere", "Fresh", "World 1"],
    afterClockSetBack: ["World 1", "Elsewhere", "Fresh"],
  });
});

it("keeps a newer stations file's stored text byte for byte when the world is saved", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const newerText = '{\n  "format": "brr.stations",\n  "schemaVersion": 2,\n  "stations": []\n}';
  const newer = { keptStations: newerText, schemaVersion: 2 };
  const { id } = await worlds.create(HEADER, [], [], newer);
  const read = await worlds.read(id);
  await worlds.save(id, { header: HEADER, put: [], drop: [], ...NO_NOTES, stations: null });
  const afterSave = await storedShardTexts(factory, id);
  const reread = await worlds.read(id);

  expect(read.ok && read.value.stations).toEqual(newer);
  expect(afterSave.filter((text) => text.includes("brr.stations"))).toEqual([newerText]);
  expect(reread.ok && reread.value.stations).toEqual(newer);
});

it("saves a tab's edit after another tab saved only its camera, and refuses a stale tab after that edit", async () => {
  const factory = new IDBFactory();
  const first = repositoryOn(factory);
  const second = repositoryOn(factory);
  const shards = worldShards([{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
  const { id } = await first.create(HEADER, shards, []);
  await first.read(id);
  await second.read(id);
  await first.save(id, {
    header: { ...HEADER, view: { ...HEADER.view, distance: 2 } },
    put: [],
    drop: [],
    ...NO_NOTES,
  });
  await second.save(id, {
    header: HEADER,
    put: [],
    drop: shards.map((shard) => shard.superChunk),
    ...NO_NOTES,
  });
  await expect(
    first.save(id, { header: HEADER, put: shards, drop: [], ...NO_NOTES }),
  ).rejects.toBeInstanceOf(WorldSavedElsewhere);
  const stored = await second.read(id);
  expect(stored.ok ? stored.value.manifest.placements : null).toBe(0);
});

it.each([
  { name: "moves", x: 40, color: 2, camera: false },
  { name: "moves", x: 40, color: 2, camera: true },
  { name: "recolors", x: 0, color: 4, camera: false },
  { name: "recolors", x: 0, color: 4, camera: true },
])(
  "refuses a stale tab when another tab $name an object within its chunk (camera changed: $camera)",
  async ({ x, color, camera }) => {
    const factory = new IDBFactory();
    const first = repositoryOn(factory);
    const second = repositoryOn(factory);
    const original = worldShards(
      [{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }],
      [],
    );
    const changed = worldShards([{ ref: "ldraw:3811", color, x, z: 0, yPlates: 0, rot: 0 }], []);
    expect(changed.map((shard) => shard.superChunk)).toEqual(
      original.map((shard) => shard.superChunk),
    );
    const { id } = await first.create(HEADER, original, []);

    await first.read(id);
    await second.read(id);
    expect((await second.checkStored(id, [])).savedElsewhere).not.toBe(true);

    await first.save(id, {
      header: { ...HEADER, view: { ...HEADER.view, distance: 2 } },
      put: [],
      drop: [],
      ...NO_NOTES,
    });
    expect((await second.checkStored(id, [])).savedElsewhere).not.toBe(true);
    await second.putSheetSets(id, { version: 1, plans: {} });
    await second.putPicture(id, "picture");
    expect((await second.checkStored(id, [])).savedElsewhere).not.toBe(true);
    await first.read(id);

    await first.save(id, {
      header: { ...HEADER, view: { ...HEADER.view, distance: camera ? 3 : 2 } },
      put: changed,
      drop: [],
      ...NO_NOTES,
    });
    expect((await first.checkStored(id, [])).savedElsewhere).not.toBe(true);
    await first.save(id, {
      header: { ...HEADER, view: { ...HEADER.view, distance: 4 } },
      put: [],
      drop: [],
      ...NO_NOTES,
    });

    expect((await second.checkStored(id, [])).savedElsewhere).toBe(true);
    await expect(
      second.save(id, { header: HEADER, put: original, drop: [], ...NO_NOTES }),
    ).rejects.toBeInstanceOf(WorldSavedElsewhere);
    await expect(
      second.putSheetSets(id, { version: 1, plans: { stale: true } }),
    ).rejects.toBeInstanceOf(WorldSavedElsewhere);
    await second.putPicture(id, "stale picture");
    expect(await first.picture(id)).toBe("picture");
    await expect(second.tombstone(id)).rejects.toBeInstanceOf(WorldSavedElsewhere);

    const stored = await second.read(id);
    expect(stored.ok ? stored.value.shards : null).toEqual(changed);
    await second.save(id, {
      header: { ...HEADER, name: "Edited after rereading" },
      put: [],
      drop: [],
      ...NO_NOTES,
    });
    await expect(
      first.save(id, { header: HEADER, put: [], drop: [], ...NO_NOTES }),
    ).rejects.toBeInstanceOf(WorldSavedElsewhere);
    await first.forgetRead(id);
    await first.tombstone(id);
    expect(await second.tombstoned(id)).toBe(true);
  },
);

it.each([
  { name: "moves", x: 40, color: 2, camera: false },
  { name: "moves", x: 40, color: 2, camera: true },
  { name: "recolors", x: 0, color: 4, camera: false },
  { name: "recolors", x: 0, color: 4, camera: true },
])(
  "refuses a stale tab when an older version $name an object within its chunk (camera changed: $camera)",
  async ({ x, color, camera }) => {
    const factory = new IDBFactory();
    const tab = repositoryOn(factory);
    const original = worldShards(
      [{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }],
      [],
    );
    const changed = worldShards([{ ref: "ldraw:3811", color, x, z: 0, yPlates: 0, rot: 0 }], []);
    const { id } = await tab.create(HEADER, original, []);
    await tab.read(id);
    const db = await openDatabase(
      factory,
      worldDatabaseName(id),
      [{ name: "manifest" }, { name: "shards" }, { name: "sheet-sets" }],
      WORLD_DATABASE_VERSION,
    );
    try {
      const olderSave = async (distance: number, put: typeof original): Promise<void> => {
        const transaction = db.transaction(["manifest", "shards"], "readwrite");
        const done = transactionDone(transaction);
        const manifests = transaction.objectStore("manifest");
        const text = await requestResult(manifests.get("manifest"));
        const manifest = JSON.parse(String(text)) as { view: WorldHeader["view"] };
        manifest.view = { ...manifest.view, distance };
        manifests.put(canonicalJson(manifest), "manifest");
        for (const shard of put) {
          transaction
            .objectStore("shards")
            .put(canonicalJson(shardToV3(shard)), shardName(shard.superChunk));
        }
        await done;
      };

      await olderSave(2, []);
      expect((await tab.checkStored(id, [])).savedElsewhere).not.toBe(true);
      await tab.save(id, {
        header: { ...HEADER, view: { ...HEADER.view, distance: 2 } },
        put: original,
        drop: [],
        ...NO_NOTES,
      });

      await olderSave(camera ? 3 : 2, changed);
      expect((await tab.checkStored(id, [])).savedElsewhere).toBe(true);
      await expect(
        tab.save(id, { header: HEADER, put: original, drop: [], ...NO_NOTES }),
      ).rejects.toBeInstanceOf(WorldSavedElsewhere);
      await expect(tab.putSheetSets(id, { version: 1, plans: {} })).rejects.toBeInstanceOf(
        WorldSavedElsewhere,
      );
      await expect(tab.tombstone(id)).rejects.toBeInstanceOf(WorldSavedElsewhere);

      const reopened = repositoryOn(factory);
      const stored = await reopened.read(id);
      expect(stored.ok ? stored.value.shards : null).toEqual(changed);
      expect(db.version).toBe(WORLD_DATABASE_VERSION);
    } finally {
      db.close();
    }
  },
);

it("changes the stored manifest text on each content save so older tabs detect it, and keeps that marker across camera saves", async () => {
  const factory = new IDBFactory();
  const tab = repositoryOn(factory);
  const other = repositoryOn(factory);
  const original = worldShards(
    [{ ref: "ldraw:3811", color: 2, x: 0, z: 0, yPlates: 0, rot: 0 }],
    [],
  );
  const moved = worldShards([{ ref: "ldraw:3811", color: 2, x: 40, z: 0, yPlates: 0, rot: 0 }], []);
  const recolored = worldShards(
    [{ ref: "ldraw:3811", color: 4, x: 40, z: 0, yPlates: 0, rot: 0 }],
    [],
  );
  const { id } = await tab.create(HEADER, original, []);
  const readManifest = async (): Promise<string> => {
    const db = await openDatabase(
      factory,
      worldDatabaseName(id),
      [{ name: "manifest" }, { name: "shards" }, { name: "sheet-sets" }],
      WORLD_DATABASE_VERSION,
    );
    try {
      return String(
        await requestResult(db.transaction("manifest").objectStore("manifest").get("manifest")),
      );
    } finally {
      db.close();
    }
  };
  const initial = await readManifest();
  let previous = initial;
  for (const put of [moved, recolored, moved, original, moved]) {
    await tab.save(id, { header: HEADER, put, drop: [], ...NO_NOTES });
    const current = await readManifest();
    expect(current).not.toBe(previous);
    expect(JSON.parse(current)).toEqual(JSON.parse(initial));
    expect(current.length).toBe(initial.length);
    previous = current;
  }

  await other.read(id);
  const camera = { ...HEADER, view: { ...HEADER.view, distance: 2 } };
  await tab.save(id, { header: camera, put: [], drop: [], ...NO_NOTES });
  const afterCamera = await readManifest();
  expect(afterCamera.slice(afterCamera.trimEnd().length)).toBe(
    previous.slice(previous.trimEnd().length),
  );
  expect((await other.checkStored(id, [])).savedElsewhere).not.toBe(true);

  await tab.restore(id, camera, moved, []);
  expect(await readManifest()).toBe(afterCamera);

  await tab.remove(id);
  await tab.restore(id, camera, moved, []);
  const restored = await readManifest();
  expect(restored).not.toBe(afterCamera);
  expect(JSON.parse(restored)).toEqual(JSON.parse(afterCamera));
  const read = await repositoryOn(factory).read(id);
  expect(read.ok ? read.value.shards : null).toEqual(moved);
  await tab.save(id, { header: camera, put: recolored, drop: [], ...NO_NOTES });
});

it("refuses to save a tab's stations over stations another tab saved since it read the world, and keeps them through that tab's other saves", async () => {
  const factory = new IDBFactory();
  const tab = repositoryOn(factory);
  const otherTab = repositoryOn(factory);
  const { id } = await tab.create(HEADER, [], []);
  await tab.read(id);
  await otherTab.read(id);
  const saved: StationsFileV1 = {
    format: "brr.stations",
    schemaVersion: 1,
    nextId: 2,
    stations: [],
  };
  await otherTab.save(id, { header: HEADER, put: [], drop: [], ...NO_NOTES, stations: saved });

  const overwrite = tab.save(id, {
    header: HEADER,
    put: [],
    drop: [],
    ...NO_NOTES,
    stations: { ...saved, nextId: 5 },
  });
  await expect(overwrite).rejects.toBeInstanceOf(WorldSavedElsewhere);
  await tab.save(id, { header: HEADER, put: [], drop: [], ...NO_NOTES });
  const kept = await tab.read(id);

  expect(kept.ok && kept.value.stations).toEqual(saved);
});

it("restores a world over its stored copy only when that copy holds the same stations, refusing rather than dropping them", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const stations: StationsFileV1 = {
    format: "brr.stations",
    schemaVersion: 1,
    nextId: 2,
    stations: [],
  };
  const withoutStations = await worlds.create(HEADER, [], []);
  const withStations = await worlds.create(HEADER, [], [], stations);

  const overStationless = worlds.restore(withoutStations.id, HEADER, [], [], stations);
  await expect(overStationless).rejects.toBeInstanceOf(WorldSavedElsewhere);
  await worlds.restore(withStations.id, HEADER, [], [], stations);
  const stationless = await worlds.read(withoutStations.id);
  const kept = await worlds.read(withStations.id);

  expect({
    stationless: stationless.ok && stationless.value.stations,
    kept: kept.ok && kept.value.stations,
  }).toEqual({ stationless: undefined, kept: stations });
});

it("keeps each named version of a world as it was saved through later edits, deletes one on request, and drops them with their world", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  const model = await modelFile(
    "my wagons.ldr",
    "0 Wagons\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
  );
  const ref = importRef(model.sha256);
  const first = worldShards([{ ref, color: 0, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
  const later = worldShards(
    [
      { ref, color: 0, x: 640, z: 0, yPlates: 0, rot: 1 },
      { ref: "ldraw:3811", color: 2, x: 1280, z: 0, yPlates: 0, rot: 0 },
    ],
    [],
  );
  const { id } = await worlds.create(HEADER, first, []);

  await worlds.saveVersion(id, "BW 2027 v1");
  await worlds.save(id, { header: HEADER, put: later, drop: [], ...NO_NOTES });
  await worlds.saveVersion(id, "BW 2027 v2");
  await expect(worlds.saveVersion(id, "   ")).rejects.toThrow("the version wasn't saved");

  const names = async () => (await worlds.versions(id)).map(({ version, name }) => [version, name]);
  expect(await names()).toEqual([
    [1, "BW 2027 v1"],
    [2, "BW 2027 v2"],
  ]);
  const saved = await worlds.readVersion(id, 1);
  expect(saved.ok && saved.value.shards).toEqual(first);
  expect(await worlds.readVersion(id, 2)).toEqual(await worlds.read(id));

  await new Promise<void>((resolve, reject) => {
    const request = factory.deleteDatabase(worldDatabaseName(id));
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
  await worlds.restore(id, HEADER, later, []);
  const kept = await worlds.readVersion(id, 1);
  expect(kept.ok && kept.value.shards).toEqual(first);

  await worlds.removeVersion(id, 1);
  expect(await names()).toEqual([[2, "BW 2027 v2"]]);
  expect((await worlds.readVersion(id, 1)).ok).toBe(false);
  expect((await worlds.saveVersion(id, "BW 2027 v3")).version).toBe(3);

  await worlds.remove(id);
  expect(await worlds.versions(id)).toEqual([]);
});

it("refuses a version past the most a world keeps until one is deleted", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const { id } = await worlds.create(HEADER, [], []);
  for (let n = 1; n <= 20; n++) await worlds.saveVersion(id, `Version ${n}`);
  await expect(worlds.saveVersion(id, "One more")).rejects.toThrow("delete one to save another");
  expect(await worlds.versions(id)).toHaveLength(20);
  await worlds.removeVersion(id, 7);
  expect((await worlds.saveVersion(id, "One more")).name).toBe("One more");
});

it("keeps a world's named versions when deleting its database fails and the delete is rolled back", async () => {
  const real = new IDBFactory();
  let refused: string | null = null;
  const factory = new Proxy(real, {
    get(target, key) {
      if (key === "deleteDatabase") {
        return (name: string) => {
          if (name === refused) throw new Error("the disk refused the delete");
          return target.deleteDatabase(name);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const worlds = repositoryOn(factory);
  const { id } = await worlds.create(HEADER, [], []);
  await worlds.saveVersion(id, "before the refit");

  refused = worldDatabaseName(id);
  await worlds.tombstone(id);
  const removal = worlds.remove(id);
  await expect(removal).rejects.toThrow("the disk refused the delete");
  await worlds.untombstone(id);
  refused = null;

  const kept = await worlds.read(id);
  expect({
    kept: kept.ok,
    listed: (await worlds.list()).map((entry) => entry.id),
    versions: (await worlds.versions(id)).map((version) => version.name),
  }).toEqual({ kept: true, listed: [id], versions: ["before the refit"] });
});

it.each([
  ["one stored world", (broken: string) => worldDatabaseName(broken), ["Fine"]],
  ["the record of deleted worlds", () => DELETED_WORLDS_DATABASE, ["Fine", "Broken"]],
])(
  "lists every world it can read again when the world list is gone and %s can't be opened",
  async (_, unreadable, names) => {
    const factory = new IDBFactory();
    const worlds = repositoryOn(factory);
    const { id: broken } = await worlds.create({ ...HEADER, name: "Broken" }, [], []);
    await worlds.create({ ...HEADER, name: "Fine" }, [], []);
    await deleteDatabase(factory, WORLD_INDEX_DATABASE);
    const refused = unreadable(broken);
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((name, version) => {
      if (name === refused) throw new DOMException("The disk can't be read.", "UnknownError");
      return open(name, version);
    });

    const relisted = await worlds.relistStored().then(() => "done", String);

    expect({ relisted, listed: (await worlds.list()).map(({ name }) => name).toSorted() }).toEqual({
      relisted: "done",
      listed: names.toSorted(),
    });
  },
);

it("leaves the worlds already on the list as they were when it lists the others again", async () => {
  const worlds = repositoryOn(new IDBFactory());
  await worlds.create({ ...HEADER, name: "First" }, [], []);
  await worlds.create({ ...HEADER, name: "Second" }, [], []);
  const before = await worlds.list();

  await worlds.relistStored();

  expect(await worlds.list()).toEqual(before);
});
