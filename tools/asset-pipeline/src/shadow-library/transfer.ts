import { setTimeout as sleep } from "node:timers/promises";
import { BUCKET_RETRY, fetchWithRetry, NETWORK } from "../fetch-retry.ts";
import { publicObjectUrl, type ObjectReader } from "../library/ldraw-library.ts";
import type { ObjectStore, PrunableStore } from "../r2.ts";
import { ThrottleGate } from "../throttle-gate.ts";

const TOO_MANY_REQUESTS = 429;
const SERVICE_UNAVAILABLE = 503;
const HTTP_NOT_FOUND = 404;
const INITIAL_READS = 16;
const MIN_READS = 8;
const MAX_READS = 64;
const GROWTH_READS = 128;

interface EncodedStore extends ObjectStore {
  has(key: string, contentEncoding?: string): Promise<boolean>;
}

export function listedStore(store: PrunableStore, prefix: string, indexKey: string): EncodedStore {
  const original: EncodedStore = store;
  let listing: Promise<Set<string>> | undefined;
  const wrapped: EncodedStore = {
    async has(key, contentEncoding) {
      if (contentEncoding !== undefined) return original.has(key, contentEncoding);
      if (key === indexKey) return original.has(key);
      listing ??= store
        .list(prefix)
        .then((objects) => new Set(objects.map((object) => object.key)));
      return (await listing).has(key);
    },
    async put(key, body, headers) {
      await store.put(key, body, headers);
      if (listing !== undefined) (await listing).add(key);
    },
  };
  return wrapped;
}

export function adaptiveReader(baseUrl: string): ObjectReader {
  const gate = new ThrottleGate(NETWORK.clock, BUCKET_RETRY);
  let limit = INITIAL_READS;
  let active = 0;
  let succeeded = 0;
  let pausedUntil = 0;
  let throttledAt = Number.NEGATIVE_INFINITY;
  const waiting: Array<() => void> = [];

  const wake = (): void => {
    while (active < limit && waiting.length > 0) {
      active += 1;
      waiting.shift()?.();
    }
  };

  return async (key) => {
    const url = publicObjectUrl(baseUrl, key);
    if (active < limit) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      const { status, bytes } = await fetchWithRetry(url, {
        ...NETWORK,
        policy: BUCKET_RETRY,
        fetch: (target) =>
          gate.send(async () => {
            while (pausedUntil > performance.now()) {
              await sleep(Math.ceil(pausedUntil - performance.now()));
            }
            const sentAt = performance.now();
            const response = await fetch(target);
            const now = performance.now();
            if (response.status === TOO_MANY_REQUESTS || response.status === SERVICE_UNAVAILABLE) {
              const retryAfter = response.headers.get("retry-after");
              let delay = BUCKET_RETRY.baseDelayMs;
              if (retryAfter !== null && retryAfter.trim() !== "") {
                const seconds = Number(retryAfter);
                const requested = Number.isFinite(seconds)
                  ? seconds * 1000
                  : Date.parse(retryAfter) - Date.now();
                if (Number.isFinite(requested)) {
                  delay = Math.max(delay, Math.min(requested, BUCKET_RETRY.maxDelayMs));
                }
              }
              pausedUntil = Math.max(pausedUntil, now + delay);
              if (sentAt > throttledAt) {
                throttledAt = now;
                limit = Math.max(MIN_READS, Math.floor(limit / 2));
                succeeded = 0;
              }
            } else if (sentAt > throttledAt) {
              succeeded += 1;
              if (succeeded >= GROWTH_READS) {
                succeeded = 0;
                limit = Math.min(MAX_READS, limit + INITIAL_READS);
                wake();
              }
            }
            return response;
          }),
      });
      if (status === HTTP_NOT_FOUND) return undefined;
      if (bytes === null) throw new Error(`GET ${url} failed with ${status}`);
      return bytes;
    } finally {
      active -= 1;
      wake();
    }
  };
}
