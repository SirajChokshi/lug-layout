import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { describe, expect, it } from "vitest";
import { COMPILER_WIRE } from "./index.ts";

describe("the compiler wire constants table", () => {
  it("pads the region a held part's faces are probed in by one LDU, in sixteenths", () => {
    expect(COMPILER_WIRE.units.nearMarginSixteenths).toBe(SIXTEENTHS_PER_LDU);
  });
});
