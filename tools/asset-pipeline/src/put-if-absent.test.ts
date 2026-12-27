import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { LibraryBakePin } from "@brr/schema/bundle";
import { expect, it, vi } from "vitest";
import { libraryBakePointer, libraryBakePublication } from "./library-bake/publish.ts";
import { httpReader } from "./library/ldraw-library.ts";
import {
  compressPublishedLibrary,
  publicationIndexKey,
  runPublicationCommand,
} from "./publication/pinned-publication.ts";
import { withPublicBucket } from "./publication/public-bucket.test-support.ts";
import { contentAddressedName } from "./publish.ts";
import { putIfAbsent, servedEncoding } from "./put-if-absent.ts";
import { sha256Hex } from "./r2.ts";

const JSON_TYPE = "application/json";
const SHAPE_TYPE = "model/gltf-binary";
const PACK_TYPE = "application/octet-stream";

function numbers(): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(Array.from({ length: 2000 }, (_, i) => i)));
}

it("stores JSON compressed once the public address serves a compressed probe decoded, and serves it back as its own bytes", async () => {
  await withPublicBucket("decoded", async ({ store, publicUrl, objects }) => {
    const body = numbers();

    const encoding = await servedEncoding(store, publicUrl);
    const uploads = [
      await putIfAbsent(store, "a.json", body, JSON_TYPE, encoding),
      await putIfAbsent(store, "a.json", body, JSON_TYPE, encoding),
    ];

    expect({ encoding, uploads }).toEqual({ encoding: "gzip", uploads: [true, false] });
    expect(objects.get("a.json")?.body.length).toBeLessThan(body.length / 2);
    expect(await httpReader(publicUrl)("a.json")).toEqual(body);
    expect(await store.get("a.json")).toEqual(body);
  });
});

it("stores files as they are, and leaves a copy stored plain alone, when the public address serves a compressed probe undecoded or isn't known", async () => {
  await withPublicBucket("undecoded", async ({ store, publicUrl, objects }) => {
    const body = numbers();
    await store.put("a.json", body, { "Content-Type": JSON_TYPE });

    const encoding = await servedEncoding(store, publicUrl);
    const unknown = await servedEncoding(store, undefined);
    const uploads = [
      await putIfAbsent(store, "a.json", body, JSON_TYPE, encoding),
      await putIfAbsent(store, "b.json", body, JSON_TYPE, encoding),
    ];

    expect({ encoding, unknown, uploads }).toEqual({
      encoding: "plain",
      unknown: "plain",
      uploads: [false, true],
    });
    expect(await httpReader(publicUrl)("a.json")).toEqual(body);
    expect(await httpReader(publicUrl)("b.json")).toEqual(body);
    expect([...objects.keys()].toSorted()).toEqual([
      "a.json",
      "b.json",
      expect.stringMatching(/^probe\/gzip\.[0-9a-f]{16}\.json$/u),
    ]);
  });
});

function shapeFile(): Uint8Array {
  const extras = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      extras: { studs: Array.from({ length: 400 }, () => [0, 8, 0]) },
    }),
  );
  const positions = new Uint8Array(
    new Float32Array(Array.from({ length: 900 }, (_, i) => i % 40)).buffer,
  );
  return new Uint8Array([...new TextEncoder().encode("glTF"), ...extras, ...positions]);
}

it("stores a part's shape compressed, serves it back as its own bytes, compresses a copy stored plain before, and leaves a mesh pack as it is", async () => {
  await withPublicBucket("decoded", async ({ store, publicUrl, objects }) => {
    const shape = shapeFile();
    const pack = gzipSync(shape);
    await store.put("3001.glb", shape, { "Content-Type": SHAPE_TYPE });

    const encoding = await servedEncoding(store, publicUrl);
    const uploads = [
      await putIfAbsent(store, "3001.glb", shape, SHAPE_TYPE, encoding),
      await putIfAbsent(store, "3001.glb", shape, SHAPE_TYPE, encoding),
      await putIfAbsent(store, "mesh-pack.bin", pack, PACK_TYPE, encoding),
    ];

    expect(uploads).toEqual([true, false, true]);
    expect(objects.get("3001.glb")?.headers["content-encoding"]).toBe("gzip");
    expect(objects.get("3001.glb")?.body.length).toBeLessThan(shape.length / 2);
    expect(await httpReader(publicUrl)("3001.glb")).toEqual(shape);
    expect(await store.get("3001.glb")).toEqual(shape);
    expect(objects.get("mesh-pack.bin")?.headers["content-encoding"]).toBeUndefined();
    expect(new Uint8Array(objects.get("mesh-pack.bin")?.body ?? [])).toEqual(new Uint8Array(pack));
  });
});

const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

it.each([
  { serving: "undecoded" as const, encoding: undefined, markers: 0 },
  { serving: "decoded" as const, encoding: "gzip", markers: 1 },
])(
  "compresses the shapes and JSON of a library already published when its public address serves files $serving",
  async ({ serving, encoding, markers }) => {
    await withPublicBucket(serving, async ({ store, publicUrl, objects }) => {
      const shape = shapeFile();
      const add = async (file: string, body: Uint8Array, type: string): Promise<string> => {
        const name = contentAddressedName(file, sha256Hex(body));
        await store.put(`library-bake/${name}`, body, { "Content-Type": type });
        return name;
      };
      const glb = await add("3001.glb", shape, SHAPE_TYPE);
      const bin = await add("3001.bin", numbers(), PACK_TYPE);
      const small = await add("small.glb", new Uint8Array([1, 2, 3]), SHAPE_TYPE);
      const bucket = await add(
        "bucket.json",
        json({
          parts: {
            a: { record: bin, glb },
            b: { record: bin, glb: small },
          },
        }),
        JSON_TYPE,
      );
      const index = json({ buckets: [bucket], padding: "x".repeat(3000) });
      const pin: LibraryBakePin = {
        index: { file: "library-bake.json", sha256: sha256Hex(index) },
        parts: 2,
        records: 2,
        failed: 0,
      };
      const indexKey = publicationIndexKey(libraryBakePublication, pin);
      await store.put(indexKey, index, { "Content-Type": JSON_TYPE });
      const untouched = [bin, small, bucket].map((file) => objects.get(`library-bake/${file}`));
      const migrate = () =>
        compressPublishedLibrary(libraryBakePublication, libraryBakePointer, store, pin, publicUrl);

      await migrate();

      expect(objects.get(`library-bake/${glb}`)?.headers["content-encoding"]).toBe(encoding);
      expect(await httpReader(publicUrl)(`library-bake/${glb}`)).toEqual(shape);
      expect(objects.get(indexKey)?.headers["content-encoding"]).toBe(encoding);
      expect(await httpReader(publicUrl)(indexKey)).toEqual(index);
      expect(
        [...objects.keys()].filter((key) => key.startsWith("probe/library-bake-compressed.")),
      ).toHaveLength(markers);
      expect([bin, small, bucket].map((file) => objects.get(`library-bake/${file}`))).toEqual(
        untouched,
      );
      const completed = new Map(objects);
      await migrate();
      expect(objects).toEqual(completed);
    });
  },
);

it("compresses a library's JSON an earlier release stored plain when the next upload finds it already there", async () => {
  await withPublicBucket("decoded", async ({ store, publicUrl, objects }) => {
    const root = await mkdtemp(join(tmpdir(), "library-upload-"));
    try {
      const bucket = json({ parts: {}, padding: "x".repeat(3000) });
      const bucketFile = contentAddressedName("bucket.json", sha256Hex(bucket));
      const index = json({ buckets: [bucketFile] });
      await writeFile(join(root, bucketFile), bucket);
      await writeFile(join(root, "library-bake.json"), index);
      await writeFile(join(root, "store.json"), JSON.stringify({ bucket_name: "bucket" }));
      await store.put(`library-bake/${bucketFile}`, bucket, { "Content-Type": JSON_TYPE });
      vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
      vi.stubEnv("CLOUDFLARE_API_TOKEN_ID", "id");
      vi.stubEnv("PART_BUNDLE_R2_ENDPOINT", new URL(publicUrl).origin);
      vi.stubEnv("PART_BUNDLE_BASE_URL", publicUrl);
      const commands = {
        publication: libraryBakePublication,
        compressStored: libraryBakePointer,
        storeConfigPath: join(root, "store.json"),
        root,
        readPin: async (): Promise<LibraryBakePin> => ({
          index: { file: "library-bake.json", sha256: sha256Hex(index) },
          parts: 0,
          records: 0,
          failed: 0,
        }),
        describeVerified: () => "",
      };

      await runPublicationCommand(commands, ["upload"]);
      await runPublicationCommand(commands, ["compress"]);

      expect(objects.get(`library-bake/${bucketFile}`)?.headers["content-encoding"]).toBe("gzip");
      expect(await httpReader(publicUrl)(`library-bake/${bucketFile}`)).toEqual(bucket);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});
