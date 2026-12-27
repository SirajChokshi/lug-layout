import { randomUUID } from "node:crypto";
import { BUCKET_RETRY, fetchWithRetry } from "../fetch-retry.ts";
import { httpReader, publicObjectUrl, type ObjectReader } from "../library/ldraw-library.ts";
import { publicBucketNetwork } from "./public-bucket-reads.ts";

const RATE_LIMITED_ORIGIN = "https://pub-3223db7496e940cc821de2e207245b2f.r2.dev";
const CUSTOM_DOMAIN = "https://brickrailroad-parts.chokshi.org/";
const FALLBACK_CONCURRENCY = 16;
const CUSTOM_RETRY_MS = 30_000;

function limited(read: ObjectReader, concurrency: number): ObjectReader {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (key) => {
    if (active < concurrency) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await read(key);
    } finally {
      const next = waiting.shift();
      if (next === undefined) active -= 1;
      else next();
    }
  };
}

function libraryVerificationReader(baseUrl: string): ObjectReader {
  const original = httpReader(baseUrl);
  const url = new URL(baseUrl);
  if (url.origin === new URL(CUSTOM_DOMAIN).origin && url.pathname === "/") return original;
  if (url.origin !== RATE_LIMITED_ORIGIN || url.pathname !== "/") {
    return limited(original, FALLBACK_CONCURRENCY);
  }
  const network = { ...publicBucketNetwork(), policy: { ...BUCKET_RETRY, attempts: 2 } };
  const verificationId = randomUUID();
  const custom: ObjectReader = async (key) => {
    const target = `${publicObjectUrl(CUSTOM_DOMAIN, key)}?verify=${verificationId}`;
    const { status, bytes } = await fetchWithRetry(target, network);
    if (status === 404) return undefined;
    if (bytes === null) throw new Error(`GET ${target} failed with ${status}`);
    return bytes;
  };
  const fallback = limited(original, FALLBACK_CONCURRENCY);
  let first = true;
  let customRetryAt = Number.NEGATIVE_INFINITY;
  return async (key) => {
    if (first) {
      first = false;
      return original(key);
    }
    if (Date.now() >= customRetryAt) {
      try {
        const bytes = await custom(key);
        if (bytes !== undefined) return bytes;
      } catch {
        customRetryAt = Date.now() + CUSTOM_RETRY_MS;
      }
    }
    return fallback(key);
  };
}

export const libraryVerification = {
  concurrency: 64,
  read: libraryVerificationReader,
};
