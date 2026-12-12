import { getHeapStatistics } from "node:v8";
import { expect, it } from "vitest";
import { builderName } from "./builder-name.ts";

const NAMES_A_CACHE_KEEPS = 1024;
const WARM_CACHES = 4;
const DISTINCT_LABELS = 100_000;

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the allocation tests with --expose-gc");
  return () => collect({ type: "major" });
}

async function nextTask(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function retainedHeap(collect: () => void): Promise<number> {
  await nextTask();
  collect();
  await nextTask();
  collect();
  return getHeapStatistics().used_heap_size;
}

let labelled = 0;

function nameFreshLabels(count: number): void {
  for (let n = 0; n < count; n++, labelled++) {
    builderName(`my-wall-${labelled} with its yard and goods shed, version 2.ldr`);
  }
}

it("keeps no more after naming 100,000 distinct labels than a full cache of 1,024 names holds, as measured per name from filling it", async () => {
  const collect = collectOrThrow();
  nameFreshLabels(WARM_CACHES * NAMES_A_CACHE_KEEPS + 1);
  const oneKept = await retainedHeap(collect);
  nameFreshLabels(NAMES_A_CACHE_KEEPS - 1);
  const fullCache = await retainedHeap(collect);
  const perName = (fullCache - oneKept) / (NAMES_A_CACHE_KEEPS - 1);
  nameFreshLabels(DISTINCT_LABELS);
  const afterMany = await retainedHeap(collect);

  expect({
    perNameMeasured: perName > 0,
    bytesBeyondAFullCache: Math.max(0, afterMany - oneKept - NAMES_A_CACHE_KEEPS * perName),
  }).toEqual({ perNameMeasured: true, bytesBeyondAFullCache: 0 });
}, 120_000);
