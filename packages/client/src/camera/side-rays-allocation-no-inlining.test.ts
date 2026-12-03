import { setFlagsFromString } from "node:v8";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sideRaysAllocation } from "./side-rays.test-support.ts";

beforeAll(() => {
  setFlagsFromString("--no-turbo-inlining");
});

afterAll(() => {
  setFlagsFromString("--turbo-inlining");
});

it("casts rays through the sides of a 640 px canvas without allocating once warm even when V8 inlines nothing", () => {
  expect(sideRaysAllocation()).toEqual({
    perspective: { bytesPerRay: 0, collections: 0 },
    plan: { bytesPerRay: 0, collections: 0 },
  });
}, 60_000);
