import { describe, expect, it } from "vitest";
import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { AXIS_FREE, AXIS_POS_Z } from "./connector-table.ts";
import {
  ALL_COORDINATES,
  IDENTIFICATION_RESIDUAL_LDU,
  IdentifiedPoint,
  identifyDirection,
  identifyPoint,
} from "./submodel-frames.ts";
import { chain, translation } from "./matrices.test-support.ts";

const JUST_BEYOND_THE_GUARDED_LIMIT_LDU = 2e-9;

describe("sixteenth identification", () => {
  it("reads the limit per coordinate with a representation guard: sixteenths printed to three decimals identify, and 2e-9 beyond the limit doesn't", () => {
    const identity = Float64Array.from(translation(0, 0, 0));
    const point = new IdentifiedPoint();
    for (const whole of [0, STUD_LDU, 5 * STUD_LDU]) {
      for (const sign of [1, -1]) {
        const exact = sign * (whole + 1 / SIXTEENTHS_PER_LDU);
        const printed = Number(exact.toFixed(3));
        expect(Math.abs(printed - exact)).toBeCloseTo(IDENTIFICATION_RESIDUAL_LDU, 12);
        expect(identifyPoint(identity, printed, 0, 0, ALL_COORDINATES, point)).toBe(true);
        expect(Array.from(point.sixteenths)).toEqual([exact * SIXTEENTHS_PER_LDU, 0, 0]);
      }
    }
    const atTheLimit = IDENTIFICATION_RESIDUAL_LDU;
    expect(identifyPoint(identity, atTheLimit, 0, atTheLimit, ALL_COORDINATES, point)).toBe(true);
    expect(point.residual).toBeCloseTo(IDENTIFICATION_RESIDUAL_LDU, 12);
    const beyondTheGuard = IDENTIFICATION_RESIDUAL_LDU + JUST_BEYOND_THE_GUARDED_LIMIT_LDU;
    expect(identifyPoint(identity, beyondTheGuard, 0, 0, ALL_COORDINATES, point)).toBe(false);
    expect(point.residual).toBeCloseTo(beyondTheGuard, 12);
  });

  it("identifies a connector that nested placements printed to three decimals leave 0.0005 off on two coordinates, a hair beyond in double precision", () => {
    const outer = [0, 0, -1, 80, 0, 1, 0, 272, 1, 0, 0, -180];
    const c = Number(Math.SQRT1_2.toFixed(3));
    const turned = [-c, 0, c, 266.777, 0, 1, 0, 16, -c, 0, -c, 186.777];
    const placed = Float64Array.from(chain(chain(outer, turned), translation(80, 8, 0)));
    const origin = [2 * STUD_LDU, -4, 0] as const;
    const x = (placed[0] ?? 0) * origin[0] + (placed[1] ?? 0) * origin[1] + (placed[3] ?? 0);
    const offGrid = Math.abs(x * SIXTEENTHS_PER_LDU - Math.round(x * SIXTEENTHS_PER_LDU));
    expect(offGrid / SIXTEENTHS_PER_LDU).toBeGreaterThan(IDENTIFICATION_RESIDUAL_LDU);
    const point = new IdentifiedPoint();
    expect(identifyPoint(placed, ...origin, ALL_COORDINATES, point)).toBe(true);
    expect(point.residual).toBeCloseTo(IDENTIFICATION_RESIDUAL_LDU, 12);
    expect(Array.from(point.sixteenths)).toEqual([-351, 292 * SIXTEENTHS_PER_LDU, 31]);
  });

  it("identifies a direction stored in single precision 0.0005 off its axis, and not one 2e-9 further off", () => {
    const identity = Float64Array.from(translation(0, 0, 0));
    const stored = Math.fround(IDENTIFICATION_RESIDUAL_LDU);
    expect(stored).toBeGreaterThan(IDENTIFICATION_RESIDUAL_LDU);
    expect(identifyDirection(identity, stored, 0, 1)).toBe(AXIS_POS_Z);
    const beyond = IDENTIFICATION_RESIDUAL_LDU + JUST_BEYOND_THE_GUARDED_LIMIT_LDU;
    expect(identifyDirection(identity, beyond, 0, 1)).toBe(AXIS_FREE);
  });
});
