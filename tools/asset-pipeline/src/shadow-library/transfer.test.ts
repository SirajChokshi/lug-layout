import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import type { PrunableStore } from "../r2.ts";
import { adaptiveReader, listedStore } from "./transfer.ts";

const INITIAL_CONCURRENT_READS = 16;
const INITIAL_SUCCESSFUL_READS = 128;

it("reuses a bucket listing for uploads while checking the index and stored encoding directly", async () => {
  const objects = new Map<string, Uint8Array>([["shadow-library/existing", new Uint8Array([1])]]);
  const calls: string[] = [];
  const store: PrunableStore & {
    has(key: string, contentEncoding?: string): Promise<boolean>;
  } = {
    async has(key: string, contentEncoding?: string) {
      calls.push(`has ${key}${contentEncoding === undefined ? "" : ` ${contentEncoding}`}`);
      return objects.has(key) && contentEncoding === undefined;
    },
    async put(key, body) {
      calls.push(`put ${key}`);
      objects.set(key, body);
    },
    async get(key) {
      return objects.get(key);
    },
    async list(prefix) {
      calls.push(`list ${prefix}`);
      return [...objects].map(([key, body]) => ({ key, size: body.length }));
    },
    async delete(keys) {
      for (const key of keys) objects.delete(key);
    },
  };
  const wrapped = listedStore(store, "shadow-library/", "shadow-library/index");

  expect(
    await Promise.all([
      wrapped.has("shadow-library/existing"),
      wrapped.has("shadow-library/missing"),
    ]),
  ).toEqual([true, false]);
  await wrapped.put("shadow-library/missing", new Uint8Array([2]), {});
  expect(await wrapped.has("shadow-library/missing")).toBe(true);
  expect(await wrapped.has("shadow-library/existing", "gzip")).toBe(false);
  expect(await wrapped.has("shadow-library/index")).toBe(false);
  expect(calls).toEqual([
    "list shadow-library/",
    "put shadow-library/missing",
    "has shadow-library/existing gzip",
    "has shadow-library/index",
  ]);
});

it("fails when the bucket cannot be listed", async () => {
  const store: PrunableStore = {
    has: async () => false,
    put: async () => {},
    get: async () => undefined,
    list: async () => {
      throw new Error("listing failed");
    },
    delete: async () => {},
  };
  await expect(
    listedStore(store, "shadow-library/", "shadow-library/index").has("shadow-library/file"),
  ).rejects.toThrow("listing failed");
});

it("reads every public file, retries throttled reads, and reports missing files", async () => {
  const requests = new Map<string, number>();
  const held: Array<() => void> = [];
  let finished = 0;
  let expanded = false;
  let active = 0;
  let maximum = 0;
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const count = (requests.get(path) ?? 0) + 1;
    requests.set(path, count);
    active += 1;
    maximum = Math.max(maximum, active);
    response.on("finish", () => {
      active -= 1;
      finished += 1;
    });
    if (path === "/missing") {
      response.writeHead(404).end();
    } else if (path === "/throttled" && count === 1) {
      response.writeHead(429, { "Retry-After": "1" }).end();
    } else if (path === "/broken") {
      response.writeHead(403).end();
    } else if (expanded || finished < INITIAL_SUCCESSFUL_READS) {
      response.end(`content ${path}`);
    } else {
      held.push(() => response.end(`content ${path}`));
      if (active > INITIAL_CONCURRENT_READS) {
        expanded = true;
        for (const release of held.splice(0)) release();
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const read = adaptiveReader(`http://127.0.0.1:${port}/`);
    const keys = Array.from({ length: 600 }, (_, i) => `file-${i}`);
    const bodies = await Promise.all(keys.map((key) => read(key)));
    expect(
      bodies.map((body) => (body === undefined ? undefined : new TextDecoder().decode(body))),
    ).toEqual(keys.map((key) => `content /${key}`));
    expect(maximum).toBeGreaterThan(16);
    expect(maximum).toBeLessThanOrEqual(64);
    expect(await read("missing")).toBeUndefined();
    expect(new TextDecoder().decode(await read("throttled"))).toBe("content /throttled");
    expect(requests.get("/throttled")).toBe(2);
    await expect(read("broken")).rejects.toThrow("failed with 403");
    for (const key of keys) expect(requests.get(`/${key}`)).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
