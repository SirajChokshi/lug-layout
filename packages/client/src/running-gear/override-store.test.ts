import type { RunningGearOverride } from "@brr/schema/bundle";
import { forceCloseDatabase, IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { IndexedDbRunningGearOverrideStore } from "./override-store.ts";

const MODEL = "a".repeat(64);
const OVERRIDE: RunningGearOverride = {
  version: 2,
  modelSha256: MODEL,
  model: "my-wagon.ldr",
  vehicles: [{ vehicle: 0, bogies: [] }],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function abortingOnceWritten(method: "put" | "delete"): void {
  const write = IDBObjectStore.prototype[method];
  vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (
    this: IDBObjectStore,
    ...args: unknown[]
  ) {
    const request = Reflect.apply(write, this, args) as IDBRequest;
    request.addEventListener("success", () => request.transaction?.abort());
    return request;
  });
}

it("reports running gear as saved only once the browser has committed it, so a write the browser throws away isn't called saved", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const store = new IndexedDbRunningGearOverrideStore();
  abortingOnceWritten("put");

  const saved = await store.save(OVERRIDE).then(
    () => "saved",
    () => "refused",
  );
  vi.restoreAllMocks();

  expect({ saved, stored: await store.load(MODEL) }).toEqual({ saved: "refused", stored: null });
});

it("reports saved running gear as removed only once the browser has committed the removal", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const store = new IndexedDbRunningGearOverrideStore();
  await store.save(OVERRIDE);
  abortingOnceWritten("delete");

  const removed = await store.remove(MODEL).then(
    () => "removed",
    () => "refused",
  );
  vi.restoreAllMocks();

  expect({ removed, stored: await store.load(MODEL) }).toEqual({
    removed: "refused",
    stored: OVERRIDE,
  });
});

it("writes running gear in a strict-durability transaction, so gear it reported saved survives a power cut", async () => {
  const factory = new IDBFactory();
  vi.stubGlobal("indexedDB", factory);
  const store = new IndexedDbRunningGearOverrideStore();
  await store.all();
  const written: string[] = [];
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    ...args: unknown[]
  ) {
    written.push(this.transaction.durability);
    return Reflect.apply(put, this, args) as IDBRequest<IDBValidKey>;
  });

  await store.save(OVERRIDE);

  expect(written).toEqual(["strict"]);
});

it("reads and saves running gear again after the browser drops the storage link", async () => {
  const factory = new IDBFactory();
  const opened: IDBDatabase[] = [];
  const open = factory.open.bind(factory);
  vi.spyOn(factory, "open").mockImplementation((...asked) => {
    const request = open(...asked);
    request.addEventListener("success", () => opened.push(request.result));
    return request;
  });
  vi.stubGlobal("indexedDB", factory);
  const store = new IndexedDbRunningGearOverrideStore();
  await store.save(OVERRIDE);

  for (const link of opened) Reflect.apply(forceCloseDatabase, undefined, [link]);
  const read = await store.load(MODEL);
  await store.save({ ...OVERRIDE, model: "renamed.ldr" });

  expect(read).toEqual(OVERRIDE);
  expect((await store.load(MODEL))?.model).toBe("renamed.ldr");
});
