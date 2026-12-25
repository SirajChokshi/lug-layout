import { PerformanceObserver, performance } from "node:perf_hooks";

export const CALLS = 1_000;
export const WARMUP_CALLS = 6_000;

export async function probe(
  name: string,
  { warmupCalls = WARMUP_CALLS, decimals = 1 }: { warmupCalls?: number; decimals?: number },
  call: (index: number) => void,
): Promise<string> {
  let collections = 0;
  const observer = new PerformanceObserver((list) => {
    collections += list.getEntries().length;
  });
  for (let i = 0; i < warmupCalls; i++) call(i);
  await new Promise((resolve) => setTimeout(resolve, 50));
  observer.observe({ entryTypes: ["gc"] });
  const heapBefore = process.memoryUsage().heapUsed;
  const start = performance.now();
  for (let i = 0; i < CALLS; i++) call(i);
  const elapsedMs = performance.now() - start;
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
  await new Promise((resolve) => setTimeout(resolve, 50));
  observer.disconnect();
  return `| ${name} | ${((elapsedMs * 1000) / CALLS).toFixed(decimals)} | ${collections} | ${(heapGrowth / CALLS).toFixed(1)} |`;
}
