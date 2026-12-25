import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { httpReader } from "./library/ldraw-library.ts";
import { putIfAbsent } from "./put-if-absent.ts";
import { R2ObjectStore } from "./r2.ts";

const BUCKET = "bucket";
const JSON_TYPE = "application/json";

interface Stored {
  readonly body: Buffer;
  readonly headers: IncomingHttpHeaders;
}

async function withPublicBucket(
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
      const encoding = stored.headers["content-encoding"];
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

it("stores JSON compressed, serves it back as its own bytes, and compresses a copy stored plain before", async () => {
  await withPublicBucket(async (store, publicUrl, objects) => {
    const body = new TextEncoder().encode(
      JSON.stringify(Array.from({ length: 2000 }, (_, i) => i)),
    );
    await store.put("a.json", body, { "Content-Type": JSON_TYPE });

    const uploads = [
      await putIfAbsent(store, "a.json", body, JSON_TYPE),
      await putIfAbsent(store, "a.json", body, JSON_TYPE),
    ];

    expect(uploads).toEqual([true, false]);
    expect(objects.get("a.json")?.body.length).toBeLessThan(body.length / 2);
    expect(await httpReader(publicUrl)("a.json")).toEqual(body);
    expect(await store.get("a.json")).toEqual(body);
  });
});
