import { AssetResponseError } from "./asset-response-error.ts";

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 2_000;
const ALL_WAITS_MS = 31_000;
const PATIENCE_RETURNS_AFTER_MS = 30_000;
const WHOLE_SCHEDULE = Number.POSITIVE_INFINITY;
const OWN_ORIGIN = "";
const TOO_MANY_REQUESTS = 429;
const SERVICE_UNAVAILABLE = 503;
const MS_PER_S = 1_000;
const DELTA_SECONDS = /^\d+$/u;

function throttleStatus(status: number): boolean {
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

function originOf(url: string): string {
  return URL.canParse(url) ? new URL(url).origin : OWN_ORIGIN;
}

class OriginPatience {
  private spentUntilMs = Number.NEGATIVE_INFINITY;

  get spent(): boolean {
    return performance.now() < this.spentUntilMs;
  }

  spend(): void {
    this.spentUntilMs = performance.now() + PATIENCE_RETURNS_AFTER_MS;
  }

  restore(): void {
    this.spentUntilMs = Number.NEGATIVE_INFINITY;
  }
}

class RetryBackoff {
  private retries = 0;
  private waitedMs = 0;
  private networkFailures = 0;
  private readonly startedSpent: boolean;

  constructor(
    private readonly networkRetries: number,
    private readonly patience = new OriginPatience(),
  ) {
    this.startedSpent = patience.spent;
  }

  afterError(error: unknown): number | null {
    if (error instanceof AssetResponseError)
      return this.afterStatus(error.status, error.retryAfterMs);
    if (!(error instanceof TypeError) || offline()) return null;
    if (this.startedSpent && this.patience.spent) return this.unanswered();
    if (this.networkFailures >= this.networkRetries) return null;
    this.networkFailures += 1;
    const waitMs = this.next(null);
    return waitMs === null && this.heardNothing ? this.unanswered() : waitMs;
  }

  afterStatus(status: number, retryAfter: number | null): number | null {
    this.patience.restore();
    return throttleStatus(status) ? this.next(retryAfter) : null;
  }

  private get heardNothing(): boolean {
    return this.networkFailures > this.retries;
  }

  private unanswered(): null {
    this.patience.spend();
    return null;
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
  const patience = new Map<string, OriginPatience>();
  globalThis.addEventListener?.("online", () => {
    for (const withOrigin of patience.values()) withOrigin.restore();
  });
  return async (url) => {
    const origin = originOf(url);
    const withOrigin = patience.get(origin) ?? new OriginPatience();
    patience.set(origin, withOrigin);
    const backoff = new RetryBackoff(networkRetries, withOrigin);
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
