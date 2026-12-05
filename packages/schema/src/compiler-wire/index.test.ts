import { CERTIFIED_RESIDUAL_LIMIT_LDU, SIXTEENTHS_PER_LDU } from "@brr/math";
import { describe, expect, it } from "vitest";
import { COMPILER_WIRE } from "./index.ts";

describe("the compiler wire constants table", () => {
  it("identifies to the same sixteenths and 0.0005 LDU limit that @brr/math certifies with", () => {
    expect(COMPILER_WIRE.units.sixteenthsPerLdu).toBe(SIXTEENTHS_PER_LDU);
    expect(COMPILER_WIRE.identify.limitLdu).toBe(CERTIFIED_RESIDUAL_LIMIT_LDU);
  });

  it("pads the region a held part's faces are probed in by one LDU, in sixteenths", () => {
    expect(COMPILER_WIRE.units.nearMarginSixteenths).toBe(SIXTEENTHS_PER_LDU);
  });
});
