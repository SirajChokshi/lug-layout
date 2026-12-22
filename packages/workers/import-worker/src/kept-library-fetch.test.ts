import { LINK_PROGRESS_SHARE } from "@brr/catalog/link-progress";
import type { RpcPort } from "@brr/rpc";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { importWorkerModules } from "./import-worker.module.ts";
import { SharedProgress } from "./shared-progress.test-support.ts";
import { PART_LIBRARY_FETCH } from "./tokens.ts";

const idlePort: RpcPort = { postMessage: () => undefined, addEventListener: () => undefined };
const MIRROR =
  "https://ldraw-library.test/kulits/ldraw-parts/c70360d1c588be894997b2168c61909bc8058c4d/ldraw/parts";
const PART = `${MIRROR}/3023b.dat`;
const MISSING = `${MIRROR}/not-a-part.dat`;
const PART_TEXT = "0 Plate 2 x 4\n";

function worker(indexedDb: IDBFactory): Container {
  const container = new Container();
  container.load(...importWorkerModules(idlePort));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(new SharedProgress());
  container.rebind(INDEXED_DB).toConstantValue(indexedDb);
  return container;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps an LDraw library file the import worker read, so a later import worker reads it with no network, and never keeps a missing one", async () => {
  const indexedDb = new IDBFactory();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return url === PART ? new Response(PART_TEXT) : new Response(null, { status: 404 });
  });
  const online = worker(indexedDb);
  expect(await (await online.get(PART_LIBRARY_FETCH)(PART)).text()).toBe(PART_TEXT);
  expect((await online.get(PART_LIBRARY_FETCH)(MISSING)).status).toBe(404);
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    throw new TypeError("Failed to fetch");
  });
  const offline = worker(indexedDb).get(PART_LIBRARY_FETCH);
  await vi.waitFor(async () => {
    const read = await offline(PART).catch(() => null);
    expect(read === null ? null : await read.text()).toBe(PART_TEXT);
  });
  await expect(offline(MISSING)).rejects.toThrow("Failed to fetch");
  asked.length = 0;
  expect(await (await worker(indexedDb).get(PART_LIBRARY_FETCH)(PART)).text()).toBe(PART_TEXT);
  expect(asked).toEqual([]);
});
