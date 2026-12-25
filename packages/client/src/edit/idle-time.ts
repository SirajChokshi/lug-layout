const IDLE_WAIT_LIMIT_MS = 5_000;
const IDLE_SLICE_MS = 8;

export function idleTime(): Promise<void> {
  if (typeof requestIdleCallback !== "function") {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  return new Promise((resolve) =>
    requestIdleCallback(() => resolve(), { timeout: IDLE_WAIT_LIMIT_MS }),
  );
}

export function idleSlices(wait: () => Promise<void> = idleTime): () => Promise<void> {
  let sliceStarted = performance.now();
  return async () => {
    if (performance.now() - sliceStarted < IDLE_SLICE_MS) return;
    await wait();
    sliceStarted = performance.now();
  };
}
