import { DEFAULT_WORLD_DOCUMENT, worldShards, type WorldHeader } from "@brr/schema/world";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { storageModule } from "./storage.module.ts";
import { INDEXED_DB, PERSISTENT_STORAGE, WORLD_REPOSITORY } from "./tokens.ts";

const HEADER: WorldHeader = {
  name: "Club show",
  bundleVersion: "test",
  view: { targetX: 0, targetY: 0, targetZ: 0, distance: 1, yaw: 0, pitch: 0 },
  disclaimer: "disclaimer",
  ...DEFAULT_WORLD_DOCUMENT,
};

function repositoryOn(factory: IDBFactory) {
  const container = new Container();
  container.load(storageModule);
  container.rebind(INDEXED_DB).toConstantValue(factory);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  return container.get(WORLD_REPOSITORY);
}

function shardsAt(x: number) {
  return worldShards([{ ref: "ldraw:3811", color: 2, x, z: 0, yPlates: 0, rot: 0 }], []);
}

function fullOnce(storeName: string): void {
  const put = IDBObjectStore.prototype.put;
  const { mockRestore } = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function refusedOnCommit(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      const request = put.apply(this, args);
      if (this.name !== storeName) return request;
      mockRestore();
      const { transaction } = this;
      request.addEventListener("success", () => {
        transaction.abort();
        const error = new DOMException("The quota has been exceeded.", "QuotaExceededError");
        Object.defineProperty(transaction, "error", { value: error });
      });
      return request;
    });
}

it.each(["manifest", "worlds"])(
  "leaves no second copy when a new world is created again after full storage refused its %s entry",
  async (storeName) => {
    const factory = new IDBFactory();
    const worlds = repositoryOn(factory);
    const shards = shardsAt(0);
    fullOnce(storeName);

    await expect(worlds.create(HEADER, shards, [])).rejects.toThrow("The quota has been exceeded.");
    const left = (await factory.databases()).filter(({ name }) => name?.startsWith("brr-world-"));
    const { id } = await worlds.create(HEADER, shards, []);
    await worlds.relistStored();

    expect({ left, listed: (await worlds.list()).map((world) => world.id) }).toEqual({
      left: [],
      listed: [id],
    });
  },
);

it("lists a restored world on a second try after full storage refused its list entry, and still refuses to restore different contents over it", async () => {
  const worlds = repositoryOn(new IDBFactory());
  const { id } = await worlds.create(HEADER, shardsAt(0), []);
  await worlds.remove(id);
  fullOnce("worlds");

  await expect(worlds.restore(id, HEADER, shardsAt(0), [])).rejects.toThrow(
    "The quota has been exceeded.",
  );
  await expect(worlds.restore(id, HEADER, shardsAt(640), [])).rejects.toThrow(
    `another tab saved world ${id}`,
  );
  const restored = await worlds.restore(id, HEADER, shardsAt(0), []);
  const read = await worlds.read(id);

  expect(await worlds.list()).toEqual([restored]);
  expect(read.ok ? read.value.shards : read.issues).toEqual(shardsAt(0));
});

it("says so when full storage keeps a stored world off the world list, so the caller can make room and try again", async () => {
  const factory = new IDBFactory();
  const worlds = repositoryOn(factory);
  await worlds.create(HEADER, shardsAt(0), []);
  await worlds.create(HEADER, shardsAt(0), []);
  await new Promise((resolve) => {
    factory.deleteDatabase("brr-worlds").addEventListener("success", resolve);
  });
  fullOnce("worlds");

  await expect(worlds.relistStored()).rejects.toThrow("The quota has been exceeded.");
  const listedMeanwhile = (await worlds.list()).length;
  await worlds.relistStored();

  expect({ listedMeanwhile, listed: (await worlds.list()).length }).toEqual({
    listedMeanwhile: 1,
    listed: 2,
  });
});
