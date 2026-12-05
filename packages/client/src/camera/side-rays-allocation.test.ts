import { expect, it } from "vitest";
import { sideRaysAllocation } from "./side-rays.test-support.ts";

it("casts rays through the sides of a 640 px canvas in 3D and the 2D plan, given as two numbers or as an NDC array, without allocating once warm, even when V8 inlines nothing", () => {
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
