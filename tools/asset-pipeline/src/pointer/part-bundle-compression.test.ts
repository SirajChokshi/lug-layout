import { BundleLod } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { contentAddressedName } from "../publish.ts";
import { compressPublishedPartBundle } from "../publication/pinned-publication.ts";
import {
  withPublicBucket,
  type PublicBucket,
  type Serving,
} from "../publication/public-bucket.test-support.ts";
import { sha256Hex, type PrunableStore } from "../r2.ts";
import { partBundlePointer } from "./part-bundle-pointer.ts";

const MANIFEST = "manifest.0123456789abcdef.json";
const MARKER = `probe/part-bundle-compressed.${MANIFEST}`;
const IMMUTABLE = "public, max-age=31536000, immutable";
const pointer = partBundlePointer(async () => []);
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

async function withPublishedBundle(
  serving: Serving,
  run: (bucket: PublicBucket, bundle: ReadonlyMap<string, Uint8Array>) => Promise<void>,
): Promise<void> {
  const bundle = new Map<string, Uint8Array>();
  await withPublicBucket(serving, async (bucket) => {
    const add = async (key: string, body: Uint8Array, type: string): Promise<void> => {
      await bucket.store.put(key, body, { "Content-Type": type, "Cache-Control": IMMUTABLE });
      bundle.set(key, body);
    };
    for (const lod of BundleLod.options) {
      const file = async (name: string, body: Uint8Array, type: string): Promise<string> => {
        const addressed = contentAddressedName(name, sha256Hex(body));
        await add(`${lod}/${addressed}`, body, type);
        return addressed;
      };
      const glb = await file(
        "3001.glb",
        new TextEncoder().encode(`glTF ${lod} `.repeat(400)),
        "model/gltf-binary",
      );
      const small = await file("small.glb", new Uint8Array([1, 2, 3]), "model/gltf-binary");
      const pack = await file("mesh-pack.bin", new Uint8Array(3000), "application/octet-stream");
      const table = await file(
        "parts.json",
        json({ files: [glb, small, pack], padding: "x".repeat(3000) }),
        "application/json",
      );
      await add(
        `${lod}/${MANIFEST}`,
        json({ table, padding: "y".repeat(3000) }),
        "application/json",
      );
    }
    await bucket.store.put("standard/unreferenced.json", new Uint8Array(3000).fill(1), {
      "Content-Type": "application/json",
      "Cache-Control": IMMUTABLE,
    });
    bucket.writes.length = 0;
    await run(bucket, bundle);
  });
}

it("resumes a partial compression of every detail level, preserves content and metadata, and skips completed work", async () => {
  await withPublishedBundle(
    "decoded",
    async ({ store, publicUrl, objects, writes, requests }, bundle) => {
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

      objects.delete(MARKER);
      requests.length = 0;
      writes.length = 0;
      await compressPublishedPartBundle(pointer, store, MANIFEST, publicUrl);
      expect(writes).toEqual([MARKER]);
      expect(requests.filter((request) => /^GET .*3001\..*glb$/u.test(request))).toEqual([]);
    },
  );
});

it("leaves the bundle uncompressed and unrecorded when the public address does not serve compressed files", async () => {
  await withPublishedBundle("undecoded", async ({ store, publicUrl, objects, writes }) => {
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
    await withPublishedBundle("decoded", async ({ store, publicUrl, objects }) => {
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
