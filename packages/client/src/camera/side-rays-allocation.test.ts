import { expect, it } from "vitest";
import { sideRaysAllocation } from "./side-rays.test-support.ts";

it("casts rays through the sides of a 640 px canvas in 3D and the 2D plan, given as two numbers or as an NDC array, without allocating in either generation once warm, even when V8 inlines nothing", () => {
  expect(sideRaysAllocation()).toEqual({
    perspective: {
      numbers: { youngPerRay: 0, oldPerRay: 0, collections: 0 },
      ndcArray: { youngPerRay: 0, oldPerRay: 0, collections: 0 },
    },
    plan: {
      numbers: { youngPerRay: 0, oldPerRay: 0, collections: 0 },
      ndcArray: { youngPerRay: 0, oldPerRay: 0, collections: 0 },
    },
  });
}, 60_000);
