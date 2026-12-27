import { PerformanceObserver } from "node:perf_hooks";

let collections = 0;
const observer = new PerformanceObserver((list) => {
  collections += list.getEntries().length;
});
observer.observe({ entryTypes: ["gc"] });

export const collectGarbage = (globalThis as { gc?: () => void }).gc;

export function collectionsSoFar(): number {
  return collections;
}

export function stopCounting(): void {
  observer.disconnect();
}

export function settle(): Promise<void> {
  collectGarbage?.();
  return new Promise((resolve) => setTimeout(resolve, 50));
}
