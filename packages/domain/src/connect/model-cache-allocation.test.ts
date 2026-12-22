import { allocationWindows } from "@brr/config/allocation";
import { expect, it } from "vitest";
import { ModelCache } from "./model-cache.ts";
import { studs } from "./stud-models.test-support.ts";

const CONNECTORS = 10;
const MODELS = 3;
const WINDOW_SWITCHES = 100;
const WARM_WINDOWS = 4_000;
const WINDOWS = 20;
const TEST_TIMEOUT_MS = 5_000;
const NOTHING = { young: 0, old: 0 };

it(
  "hits cached models without allocating: switching between two cached models, as a finder does for a held group, allocates 0 young and 0 old bytes in every window of 100 switches once warm, and every hit returns its model's entry",
  () => {
    const [a, b] = [studs(4), studs(4)] as const;
    const cache = new ModelCache<string>(CONNECTORS, MODELS);
    cache.set(a, "a");
    cache.set(b, "b");
    let misses = 0;
    const switching = () => {
      if (cache.get(a) !== "a") misses++;
      if (cache.get(b) !== "b") misses++;
    };

    const windows = allocationWindows(switching, {
      windowCalls: WINDOW_SWITCHES,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });

    expect({
      windows: windows.map(({ young, old }) => ({ young, old })),
      misses,
      held: [cache.get(a), cache.get(b)],
    }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      misses: 0,
      held: ["a", "b"],
    });
  },
  TEST_TIMEOUT_MS,
);
