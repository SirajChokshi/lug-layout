import { setFlagsFromString } from "node:v8";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sideRaysAllocation } from "./side-rays.test-support.ts";

beforeAll(() => {
  setFlagsFromString("--no-turbo-inlining");
});

afterAll(() => {
  setFlagsFromString("--turbo-inlining");
});

it("casts rays through the sides of a 640 px canvas, given as two numbers or as an NDC array, without allocating once warm even when V8 inlines nothing", () => {
  expect(sideRaysAllocation()).toEqual({
    perspective: {
      numbers: { bytesPerRay: 0, collections: 0 },
      ndcArray: { bytesPerRay: 0, collections: 0 },
    },
    plan: {
      numbers: { bytesPerRay: 0, collections: 0 },
      ndcArray: { bytesPerRay: 0, collections: 0 },
    },
  });
}, 60_000);
