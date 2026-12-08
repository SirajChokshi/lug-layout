import { allocationWindows, MIN_WARM_CALLS } from "@brr/config/allocation";
import { expect, it } from "vitest";
import {
  addZeta16,
  zeta16,
  ZETA16_COEFFICIENT_COUNT,
  zeta16StudsInto,
  zeta16ToStuds,
} from "./zeta16.ts";

const WINDOW_CALLS = 1_000;
const MEASURED_WINDOWS = 10;
const VALUE = zeta16([12n, -3n, 7n, 0n, -5n, 2n, 0n, 9n]);
const SHIFT = Float64Array.from([3, -1, 4, -1, 5, -9, 2, -6]);

it("places a value within ±2^52 coefficients, shifted and unshifted, without allocating a byte in either generation in any measured window of 1,000 calls", () => {
  const scratch = new Float64Array(ZETA16_COEFFICIENT_COUNT);
  const unshifted = new Float64Array(2);
  const shifted = new Float64Array(2);
  const place = (): void => {
    zeta16StudsInto(VALUE, null, scratch, unshifted);
    zeta16StudsInto(VALUE, SHIFT, scratch, shifted);
  };

  const measured = allocationWindows(place, {
    windowCalls: WINDOW_CALLS,
    warmWindows: MIN_WARM_CALLS / WINDOW_CALLS,
    windows: MEASURED_WINDOWS,
  });

  const plain = zeta16ToStuds(VALUE);
  const moved = zeta16ToStuds(
    addZeta16(VALUE, zeta16(Array.from(SHIFT, (coefficient) => BigInt(coefficient)))),
  );
  expect({ measured, unshifted: Array.from(unshifted), shifted: Array.from(shifted) }).toEqual({
    measured: Array.from({ length: MEASURED_WINDOWS }, () => ({
      young: 0,
      old: 0,
      collections: 0,
    })),
    unshifted: [plain.x, plain.z],
    shifted: [moved.x, moved.z],
  });
});
