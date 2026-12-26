import { setTimeout as sleep } from "node:timers/promises";
import { BUCKET_RETRY, fetchWithRetry, NETWORK } from "../fetch-retry.ts";
import { publicObjectUrl, type ObjectReader } from "../library/ldraw-library.ts";
import type { ObjectStore, PrunableStore } from "../r2.ts";
import { ThrottleGate } from "../throttle-gate.ts";

const TOO_MANY_REQUESTS = 429;
const SERVICE_UNAVAILABLE = 503;
const HTTP_NOT_FOUND = 404;
const MIN_RATE = 1;
const RATE_REDUCTION = 0.7;
const RATE_RECOVERY = 1.05;
const RECOVERY_REQUESTS = 200;

interface EncodedStore extends ObjectStore {
  has(key: string, contentEncoding?: string): Promise<boolean>;
}

export function listedStore(store: PrunableStore, prefix: string, indexKey: string): ObjectStore {
  const original: EncodedStore = store;
  let listing: Promise<Set<string>> | undefined;
  const wrapped: EncodedStore = {
    async has(key, contentEncoding) {
      if (contentEncoding !== undefined) return original.has(key, contentEncoding);
      if (key === indexKey) return original.has(key);
      listing ??= store.list(prefix).then((objects) => new Set(objects.map((object) => object.key)));
      return (await listing).has(key);
    },
    async put(key, body, headers) {
      await store.put(key, body, headers);
      if (listing !== undefined) (await listing).add(key);
    },
  };
  return wrapped;
}

export function pacedReader(baseUrl: string): ObjectReader {
  const gate = new ThrottleGate(NETWORK.clock, BUCKET_RETRY);
  let rate = Number.POSITIVE_INFINITY;
  let nextAt = 0;
  let pausedUntil = 0;
  let throttledAt = Number.NEGATIVE_INFINITY;
  let activeSince = performance.now();
  let succeeded = 0;
  let sinceThrottle = 0;

  return async (key) => {
    const url = publicObjectUrl(baseUrl, key);
    const { status, bytes } = await fetchWithRetry(url, {
      ...NETWORK,
      policy: BUCKET_RETRY,
      fetch: (target) =>
        gate.send(async () => {
          for (;;) {
            await gate.pass();
            const now = performance.now();
            const turn = Math.max(pausedUntil, nextAt);
            if (turn <= now) {
              nextAt = Number.isFinite(rate) ? now + 1000 / rate : 0;
              break;
            }
            await sleep(Math.ceil(turn - now));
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
              const elapsed = Math.max(1, sentAt - activeSince);
              const observed = Math.max(MIN_RATE, (succeeded * 1000) / elapsed);
              rate = Math.max(MIN_RATE, Math.min(rate, observed) * RATE_REDUCTION);
              throttledAt = now;
              sinceThrottle = 0;
              succeeded = 0;
            }
            activeSince = pausedUntil;
          } else if (sentAt > throttledAt) {
            succeeded += 1;
            sinceThrottle += 1;
            if (Number.isFinite(rate) && sinceThrottle >= RECOVERY_REQUESTS) {
              rate *= RATE_RECOVERY;
              sinceThrottle = 0;
            }
          }
          return response;
        }),
    });
    if (status === HTTP_NOT_FOUND) return undefined;
    if (bytes === null) throw new Error(`GET ${url} failed with ${status}`);
    return bytes;
  };
}
