import type { ILinkProgress } from "@brr/catalog";

const BUNDLE_WAIT_NOTICE_MS = 10_000;
const FIRST_RETRY_MS = 2_000;
const RETRY_CAP_MS = 60_000;

export type StartNotice = "waiting" | "unreachable" | "engine-waiting" | "engine" | "graphics";

export function retryDelayMs(attempt: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** attempt, RETRY_CAP_MS);
}

export class RetryWait {
  private wake: (() => void) | null = null;

  wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  now(): void {
    this.wake?.();
  }
}

export function watchSilence(link: ILinkProgress, onSilent: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const check = (): void => {
    const silent = link.silenceMs();
    if (silent >= BUNDLE_WAIT_NOTICE_MS) {
      onSilent();
      return;
    }
    timer = setTimeout(check, BUNDLE_WAIT_NOTICE_MS - silent);
  };
  timer = setTimeout(check, BUNDLE_WAIT_NOTICE_MS);
  return () => clearTimeout(timer);
}
