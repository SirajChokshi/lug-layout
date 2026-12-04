import { expect, it } from "vitest";
import { sideRaysAllocation } from "./side-rays.test-support.ts";

it("casts rays through the sides of a 640 px canvas in 3D and the 2D plan without allocating once warm, even when V8 inlines nothing", () => {
  expect(sideRaysAllocation()).toEqual({
    perspective: { bytesPerRay: 0, collections: 0 },
    plan: { bytesPerRay: 0, collections: 0 },
  });
}, 60_000);
