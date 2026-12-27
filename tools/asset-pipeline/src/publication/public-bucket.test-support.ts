import { createServer, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { R2ObjectStore } from "../r2.ts";

const BUCKET = "bucket";

export type Serving = "decoded" | "undecoded";

export interface Stored {
  readonly body: Buffer;
  readonly headers: IncomingHttpHeaders;
}

export interface PublicBucket {
  readonly store: R2ObjectStore;
  readonly publicUrl: string;
  readonly objects: Map<string, Stored>;
  readonly writes: string[];
  readonly requests: string[];
}

function compressedInTransit(request: IncomingMessage, stored: Stored): boolean {
  return (
    stored.headers["content-encoding"] === undefined &&
    stored.headers["content-type"] === "application/json" &&
    String(request.headers["accept-encoding"]).includes("gzip")
  );
}

export async function withPublicBucket(
  serving: Serving,
  run: (bucket: PublicBucket) => Promise<void>,
): Promise<void> {
  const objects = new Map<string, Stored>();
  const writes: string[] = [];
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "", "http://bucket");
    const key = decodeURIComponent(url.pathname.slice(`/${BUCKET}/`.length));
    const prefix = url.searchParams.get("prefix");
    requests.push(`${request.method} ${prefix ?? key}`);
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "PUT") {
        objects.set(key, { body: Buffer.concat(chunks), headers: request.headers });
        writes.push(key);
        response.end();
        return;
      }
      if (prefix !== null) {
        const contents = [...objects]
          .filter(([name]) => name.startsWith(prefix))
          .map(
            ([name, { body }]) =>
              `<Contents><Key>${name}</Key><Size>${body.length}</Size></Contents>`,
          );
        response.end(
          `<ListBucketResult>${contents.join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`,
        );
        return;
      }
      const stored = objects.get(key);
      if (stored === undefined) {
        response.writeHead(404).end();
        return;
      }
      const inTransit = compressedInTransit(request, stored);
      const storedEncoding = serving === "decoded" ? stored.headers["content-encoding"] : undefined;
      const encoding = inTransit ? "gzip" : storedEncoding;
      response.writeHead(200, encoding === undefined ? {} : { "Content-Encoding": encoding });
      if (request.method === "HEAD") response.end();
      else response.end(inTransit ? gzipSync(stored.body) : stored.body);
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
    await run({ store, publicUrl: `${endpoint}/${BUCKET}/`, objects, writes, requests });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
