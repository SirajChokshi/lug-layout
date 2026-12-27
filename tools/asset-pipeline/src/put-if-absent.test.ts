import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import type { LibraryBakePin } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { libraryBakePointer, libraryBakePublication } from "./library-bake/publish.ts";
import { httpReader } from "./library/ldraw-library.ts";
import { compressPublishedGlbs, publicationIndexKey } from "./publication/pinned-publication.ts";
import { contentAddressedName } from "./publish.ts";
import { putIfAbsent, servedEncoding } from "./put-if-absent.ts";
import { R2ObjectStore, sha256Hex } from "./r2.ts";

const BUCKET = "bucket";
const JSON_TYPE = "application/json";
const SHAPE_TYPE = "model/gltf-binary";
const PACK_TYPE = "application/octet-stream";

interface Stored {
  readonly body: Buffer;
  readonly headers: IncomingHttpHeaders;
}

async function withPublicBucket(
  serving: "decoded" | "undecoded",
  run: (store: R2ObjectStore, publicUrl: string, objects: Map<string, Stored>) => Promise<void>,
): Promise<void> {
  const objects = new Map<string, Stored>();
  const server = createServer((request, response) => {
    const key = (request.url ?? "").replace(`/${BUCKET}/`, "");
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "PUT") {
        objects.set(key, { body: Buffer.concat(chunks), headers: request.headers });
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
      bucket: BUCKET,
      credentials: { accessKeyId: "id", secretAccessKey: "secret" },
    });
    await run(store, `${endpoint}/${BUCKET}/`, objects);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function numbers(): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(Array.from({ length: 2000 }, (_, i) => i)));
}

it("stores JSON compressed once the public address serves a compressed probe decoded, serves it back as its own bytes, and compresses a copy stored plain before", async () => {
  await withPublicBucket("decoded", async (store, publicUrl, objects) => {
    const body = numbers();
    await store.put("a.json", body, { "Content-Type": JSON_TYPE });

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
  await withPublicBucket("undecoded", async (store, publicUrl, objects) => {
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
  await withPublicBucket("decoded", async (store, publicUrl, objects) => {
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
  "compresses the shapes of a library already published when its public address serves files $serving",
  async ({ serving, encoding, markers }) => {
    await withPublicBucket(serving, async (store, publicUrl, objects) => {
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
      const index = json({ buckets: [bucket] });
      const pin: LibraryBakePin = {
        index: { file: "library-bake.json", sha256: sha256Hex(index) },
        parts: 2,
        records: 2,
        failed: 0,
      };
      await store.put(publicationIndexKey(libraryBakePublication, pin), index, {
        "Content-Type": JSON_TYPE,
      });
      const untouched = [bin, small, bucket].map((file) => objects.get(`library-bake/${file}`));
      const migrate = () =>
        compressPublishedGlbs(libraryBakePublication, libraryBakePointer, store, pin, publicUrl);

      await migrate();

      expect(objects.get(`library-bake/${glb}`)?.headers["content-encoding"]).toBe(encoding);
      expect(await httpReader(publicUrl)(`library-bake/${glb}`)).toEqual(shape);
      expect(
        [...objects.keys()].filter((key) => key.startsWith("probe/library-bake-glb-gzip.")),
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
