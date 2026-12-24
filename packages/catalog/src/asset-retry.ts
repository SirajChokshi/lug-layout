import { AssetResponseError } from "./asset-response-error.ts";

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 2_000;
const ALL_WAITS_MS = 31_000;
const WHOLE_SCHEDULE = Number.POSITIVE_INFINITY;
const TOO_MANY_REQUESTS = 429;
const SERVICE_UNAVAILABLE = 503;
const MS_PER_S = 1_000;
const DELTA_SECONDS = /^\d+$/u;

export function throttleStatus(status: number): boolean {
  return status === TOO_MANY_REQUESTS || status === SERVICE_UNAVAILABLE;
}

export function retryAfterMs(headers: Headers): number | null {
  const value = headers.get("Retry-After")?.trim() ?? "";
  return DELTA_SECONDS.test(value) ? Number(value) * MS_PER_S : null;
}

function offline(): boolean {
  return globalThis.navigator?.onLine === false;
}

function wait(ms: number): Promise<void> {
  return new Promise((resume) => setTimeout(resume, ms));
}

class RetryBackoff {
  private retries = 0;
  private waitedMs = 0;
  private networkFailures = 0;

  constructor(private readonly networkRetries: number) {}

  afterError(error: unknown): number | null {
    if (error instanceof AssetResponseError)
      return this.afterStatus(error.status, error.retryAfterMs);
    if (!(error instanceof TypeError) || offline()) return null;
    if (this.networkFailures >= this.networkRetries) return null;
    this.networkFailures += 1;
    return this.next(null);
  }

  afterStatus(status: number, retryAfter: number | null): number | null {
    return throttleStatus(status) ? this.next(retryAfter) : null;
  }

  private next(retryAfter: number | null): number | null {
    const scheduledMs = Math.min(FIRST_WAIT_MS * 2 ** this.retries, LONGEST_WAIT_MS);
    const waitMs = Math.max(scheduledMs, retryAfter ?? 0);
    if (this.waitedMs + waitMs > ALL_WAITS_MS) return null;
    this.retries += 1;
    this.waitedMs += waitMs;
    return waitMs;
  }
}

export async function retried<T>(attempt: () => Promise<T>): Promise<T> {
  const backoff = new RetryBackoff(WHOLE_SCHEDULE);
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      const waitMs = backoff.afterError(error);
      if (waitMs === null) throw error;
      await wait(waitMs);
    }
  }
}

export function retryingFetch(
  fetchUrl: (url: string) => Promise<Response>,
  networkRetries: number = WHOLE_SCHEDULE,
): (url: string) => Promise<Response> {
  return async (url) => {
    const backoff = new RetryBackoff(networkRetries);
    for (;;) {
      let waitMs: number | null;
      try {
        const response = await fetchUrl(url);
        waitMs = backoff.afterStatus(response.status, retryAfterMs(response.headers));
        if (waitMs === null) return response;
        await response.body?.cancel();
      } catch (error) {
        waitMs = backoff.afterError(error);
        if (waitMs === null) throw error;
      }
      await wait(waitMs);
    }
  };
}
