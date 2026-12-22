import { describe, expect, it } from "vitest";
import { ModelCache } from "./model-cache.ts";
import type { ModelConnectors } from "./model-connectors.ts";
import { studs } from "./stud-models.test-support.ts";

const CONNECTORS = 10;
const MODELS = 3;

function held(cache: ModelCache<string>, models: ReadonlyArray<ModelConnectors>): string[] {
  return models.flatMap((model) => cache.get(model) ?? []);
}

describe("ModelCache", () => {
  it("evicts the least recently used model once it holds more connectors or more models than its bounds, never the one just set, so a model larger than the budget is kept alone", () => {
    const [a, b, c] = [studs(4), studs(4), studs(4)] as const;
    const byConnectors = new ModelCache<string>(CONNECTORS, MODELS);
    byConnectors.set(a, "a");
    byConnectors.set(b, "b");
    byConnectors.get(a);
    byConnectors.set(c, "c");
    const resetNotCountedTwice = new ModelCache<string>(CONNECTORS, MODELS);
    resetNotCountedTwice.set(a, "a");
    resetNotCountedTwice.set(a, "a again");
    resetNotCountedTwice.set(b, "b");
    const ones = [studs(1), studs(1), studs(1), studs(1)];
    const byModels = new ModelCache<string>(CONNECTORS, MODELS);
    ones.forEach((one, k) => byModels.set(one, `one ${k}`));
    const big = studs(CONNECTORS + 2);
    const overBudget = new ModelCache<string>(CONNECTORS, MODELS);
    overBudget.set(a, "a");
    overBudget.set(big, "big");
    const bigAlone = held(overBudget, [a, big]);
    overBudget.set(b, "b");
    expect({
      byConnectors: held(byConnectors, [a, b, c]),
      resetNotCountedTwice: held(resetNotCountedTwice, [a, b]),
      byModels: held(byModels, ones),
      bigAlone,
      afterBig: held(overBudget, [a, b, big]),
    }).toEqual({
      byConnectors: ["a", "c"],
      resetNotCountedTwice: ["a again", "b"],
      byModels: ["one 1", "one 2", "one 3"],
      bigAlone: ["big"],
      afterBig: ["b"],
    });
  });

  it("never evicts a pinned model, so a held group larger than its bounds stays whole until the pins are replaced", () => {
    const [a, b, c, d, e] = [studs(4), studs(4), studs(4), studs(4), studs(4)] as const;
    const cache = new ModelCache<string>(CONNECTORS, MODELS);
    cache.pin(new Set([a, b, c]));
    cache.set(a, "a");
    cache.set(b, "b");
    cache.set(c, "c");
    const group = held(cache, [a, b, c]);
    cache.set(d, "d");
    const besideGroup = held(cache, [a, b, c, d]);
    cache.pin(new Set());
    cache.set(e, "e");
    expect({ group, besideGroup, released: held(cache, [a, b, c, d, e]) }).toEqual({
      group: ["a", "b", "c"],
      besideGroup: ["a", "b", "c", "d"],
      released: ["d", "e"],
    });
  });
});
