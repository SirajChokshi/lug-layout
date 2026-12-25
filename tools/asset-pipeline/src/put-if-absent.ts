import { promisify } from "node:util";
import { constants as zlib, gzip } from "node:zlib";
import type { ObjectStore } from "./r2.ts";

const IMMUTABLE = "public, max-age=31536000, immutable";
export const RECORD_PACK_TYPE = "application/vnd.brr.record-pack";
const COMPRESSED_TYPES =
  /^(?:application\/(?:json|vnd\.brr\.record-pack)$|model\/gltf-binary$|text\/)/u;
const SMALLEST_COMPRESSED_BYTES = 2048;
const gzipped = promisify(gzip);

export async function putIfAbsent(
  store: ObjectStore,
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<boolean> {
  const headers = { "Content-Type": contentType, "Cache-Control": IMMUTABLE };
  if (body.length < SMALLEST_COMPRESSED_BYTES || !COMPRESSED_TYPES.test(contentType)) {
    if (await store.has(key)) return false;
    await store.put(key, body, headers);
    return true;
  }
  if (await store.has(key, "gzip")) return false;
  await store.put(key, await gzipped(body, { level: zlib.Z_BEST_COMPRESSION }), {
    ...headers,
    "Content-Encoding": "gzip",
  });
  return true;
}
