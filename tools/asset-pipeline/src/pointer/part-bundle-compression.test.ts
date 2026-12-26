import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { BundleLod } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { contentAddressedName } from "../publish.ts";
import { compressPublishedPartBundle } from "../publication/pinned-publication.ts";
import { R2ObjectStore, sha256Hex, type PrunableStore } from "../r2.ts";
import { partBundlePointer } from "./part-bundle-pointer.ts";

interface Stored {
  readonly body: Buffer;
  readonly headers: IncomingHttpHeaders;
}

const MANIFEST = "manifest.0123456789abcdef.json";
const MARKER = `probe/part-bundle-gzip.${MANIFEST}`;
const IMMUTABLE = "public, max-age=31536000, immutable";
const pointer = partBundlePointer(async () => []);
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

interface Bucket {
  readonly store: R2ObjectStore;
  readonly publicUrl: string;
  readonly objects: Map<string, Stored>;
  readonly writes: string[];
  readonly requests: string[];
  readonly bundle: Map<string, Uint8Array>;
}

async function withBucket(
  serving: "decoded" | "undecoded",
  run: (bucket: Bucket) => Promise<void>,
): Promise<void> {
  const objects = new Map<string, Stored>();
  const bundle = new Map<string, Uint8Array>();
  const writes: string[] = [];
  const requests: string[] = [];
  const add = (key: string, body: Uint8Array, type: string): void => {
    objects.set(key, {
      body: Buffer.from(body),
      headers: { "content-type": type, "cache-control": IMMUTABLE },
    });
    bundle.set(key, body);
  };
  for (const lod of BundleLod.options) {
    const file = (name: string, body: Uint8Array, type: string): string => {
      const addressed = contentAddressedName(name, sha256Hex(body));
      add(`${lod}/${addressed}`, body, type);
      return addressed;
    };
    const glb = file(
      "3001.glb",
      new TextEncoder().encode(`glTF ${lod} `.repeat(400)),
      "model/gltf-binary",
    );
    const small = file("small.glb", new Uint8Array([1, 2, 3]), "model/gltf-binary");
    const pack = file("mesh-pack.bin", new Uint8Array(3000), "application/octet-stream");
    const table = file(
      "parts.json",
      json({ files: [glb, small, pack], padding: "x".repeat(3000) }),
      "application/json",
    );
    add(`${lod}/${MANIFEST}`, json({ table, padding: "y".repeat(3000) }), "application/json");
  }
  objects.set("standard/unreferenced.json", {
    body: Buffer.alloc(3000, 1),
    headers: { "content-type": "application/json", "cache-control": IMMUTABLE },
  });
  const server = createServer((request, response) => {
    const key = decodeURIComponent((request.url ?? "").slice("/bucket/".length));
    requests.push(`${request.method} ${key}`);
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "PUT") {
        objects.set(key, { body: Buffer.concat(chunks), headers: request.headers });
        writes.push(key);
        response.end();
        return;
      }
      const stored = objects.get(key);
      if (stored === undefined) {
        response.writeHead(404).end();
        return;
      }
      const encoding = serving === "decoded" ? stored.headers["content-encoding"] : undefined;
      response.writeHead(200, encoding === undefined ? {} : { "Content-Encoding": encoding });
      response.end(request.method === "HEAD" ? undefined : stored.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const store = new R2ObjectStore({
      endpoint,
      bucket: "bucket",
      credentials: { accessKeyId: "id", secretAccessKey: "secret" },
    });
    await run({
      store,
      publicUrl: `${endpoint}/bucket/`,
      objects,
      writes,
      requests,
      bundle,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

it("resumes a partial compression of every detail level, preserves content and metadata, and skips completed work", async () => {
  await withBucket("decoded", async ({ store, publicUrl, objects, writes, requests, bundle }) => {
    const initialKeys = [...objects.keys()].toSorted();
    const original = new Map(objects);
    let attempts = 0;
    const failing: PrunableStore = {
      has: (key, encoding) => store.has(key, encoding),
      get: (key) => store.get(key),
      list: (prefix) => store.list(prefix),
      delete: (keys) => store.delete(keys),
      put: async (key, body, headers) => {
        if (bundle.has(key)) {
          attempts += 1;
          if (attempts > 1) throw new Error("write refused");
        }
        await store.put(key, body, headers);
      },
    };

    await expect(
      compressPublishedPartBundle(pointer, failing, MANIFEST, publicUrl),
    ).rejects.toThrow("write refused");
    expect(objects.has(MARKER)).toBe(false);
    const firstWrites = writes.filter((key) => bundle.has(key));
    expect(firstWrites).toHaveLength(1);
    const completed = new Map(firstWrites.map((key) => [key, objects.get(key)]));
    writes.length = 0;

    await compressPublishedPartBundle(pointer, store, MANIFEST, publicUrl);

    expect(writes.at(-1)).toBe(MARKER);
    expect(writes).toHaveLength(9);
    for (const [key, value] of completed) expect(objects.get(key)).toBe(value);
    for (const [key, bytes] of bundle) {
      const stored = objects.get(key);
      const eligible = (key.endsWith(".json") || key.endsWith(".glb")) && bytes.length >= 2048;
      expect(stored?.headers["content-encoding"]).toBe(eligible ? "gzip" : undefined);
      expect(stored?.headers["content-type"]).toBe(original.get(key)?.headers["content-type"]);
      expect(stored?.headers["cache-control"]).toBe(IMMUTABLE);
      expect(await store.get(key)).toEqual(bytes);
    }
    expect(objects.get("standard/unreferenced.json")).toBe(
      original.get("standard/unreferenced.json"),
    );
    expect([...objects.keys()].filter((key) => !key.startsWith("probe/")).toSorted()).toEqual(
      initialKeys,
    );

    requests.length = 0;
    await compressPublishedPartBundle(pointer, store, MANIFEST, publicUrl);
    expect(requests).toEqual([`HEAD ${MARKER}`]);
  });
});

it("leaves the bundle uncompressed and unrecorded when the public address does not serve compressed files", async () => {
  await withBucket("undecoded", async ({ store, publicUrl, objects, writes }) => {
    const original = new Map(objects);
    await compressPublishedPartBundle(pointer, store, MANIFEST, publicUrl);
    expect(objects.has(MARKER)).toBe(false);
    expect(writes.every((key) => key.startsWith("probe/gzip."))).toBe(true);
    for (const [key, value] of original) expect(objects.get(key)).toBe(value);
  });
});

it.each(["missing", "altered"] as const)(
  "does not record completion when a part shape is %s",
  async (problem) => {
    await withBucket("decoded", async ({ store, publicUrl, objects }) => {
      const key = [...objects.keys()].find((name) => name.startsWith("far/3001.")) ?? "";
      const stored = objects.get(key);
      if (stored === undefined) throw new Error("missing test shape");
      if (problem === "missing") objects.delete(key);
      else objects.set(key, { body: Buffer.alloc(3000, 2), headers: stored.headers });
      const before = objects.get(key);

      await expect(
        compressPublishedPartBundle(pointer, store, MANIFEST, publicUrl),
      ).rejects.toThrow(key);

      expect(objects.get(key)).toBe(before);
      expect(objects.has(MARKER)).toBe(false);
    });
  },
);
