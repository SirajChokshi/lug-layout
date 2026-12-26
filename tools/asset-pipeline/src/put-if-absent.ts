import { promisify } from "node:util";
import { constants as zlib, gzip } from "node:zlib";
import { CONTENT_HASH_HEX_DIGITS } from "./content-hash.ts";
import { BUCKET_RETRY, fetchWithRetry, NETWORK } from "./fetch-retry.ts";
import { encodeObjectPath, sha256Hex, type ObjectStore } from "./r2.ts";

const IMMUTABLE = "public, max-age=31536000, immutable";
const JSON_TYPE = "application/json";
export const RECORD_PACK_TYPE = "application/vnd.brr.record-pack";
const COMPRESSED_TYPES =
  /^(?:application\/(?:json|vnd\.brr\.record-pack)$|model\/gltf-binary$|text\/)/u;
const SMALLEST_COMPRESSED_BYTES = 2048;
const HTTP_NOT_FOUND = 404;
const PROBE = new TextEncoder().encode(
  JSON.stringify({ probe: "0".repeat(SMALLEST_COMPRESSED_BYTES) }),
);
const PROBE_KEY = `probe/gzip.${sha256Hex(PROBE).slice(0, CONTENT_HASH_HEX_DIGITS)}.json`;
const gzipped = promisify(gzip);

export type StoredEncoding = "plain" | "gzip";

function shouldCompress(body: Uint8Array, contentType: string, encoding: StoredEncoding): boolean {
  return (
    encoding === "gzip" &&
    body.length >= SMALLEST_COMPRESSED_BYTES &&
    COMPRESSED_TYPES.test(contentType)
  );
}

export async function storeCompressed(
  store: ObjectStore,
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<boolean> {
  if (!shouldCompress(body, contentType, "gzip")) return false;
  await store.put(key, await gzipped(body, { level: zlib.Z_BEST_COMPRESSION }), {
    "Content-Type": contentType,
    "Cache-Control": IMMUTABLE,
    "Content-Encoding": "gzip",
  });
  return true;
}

export async function putIfAbsent(
  store: ObjectStore,
  key: string,
  body: Uint8Array,
  contentType: string,
  encoding: StoredEncoding,
): Promise<boolean> {
  if (!shouldCompress(body, contentType, encoding)) {
    if (await store.has(key)) return false;
    await store.put(key, body, { "Content-Type": contentType, "Cache-Control": IMMUTABLE });
    return true;
  }
  if (await store.has(key, "gzip")) return false;
  return storeCompressed(store, key, body, contentType);
}

export async function servedEncoding(
  store: ObjectStore,
  publicBaseUrl: string | undefined,
): Promise<StoredEncoding> {
  if (publicBaseUrl === undefined) return "plain";
  await putIfAbsent(store, PROBE_KEY, PROBE, JSON_TYPE, "gzip");
  const base = publicBaseUrl.endsWith("/") ? publicBaseUrl : `${publicBaseUrl}/`;
  const url = new URL(encodeObjectPath(PROBE_KEY), base).href;
  const { status, bytes } = await fetchWithRetry(url, { ...NETWORK, policy: BUCKET_RETRY });
  if (bytes === null && status !== HTTP_NOT_FOUND) {
    throw new Error(`GET ${url} failed with ${status}`);
  }
  return bytes !== null && Buffer.from(bytes).equals(PROBE) ? "gzip" : "plain";
}

export function storedEncodingNote(encoding: StoredEncoding): string {
  return encoding === "gzip"
    ? `the public address serves ${PROBE_KEY} decoded, so JSON, text and GLB are stored gzipped\n`
    : `nothing proved that the public address serves ${PROBE_KEY} decoded, so every file is stored uncompressed\n`;
}
