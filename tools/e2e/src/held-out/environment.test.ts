import { afterEach, expect, it, vi } from "vitest";
import { countFromEnvironment } from "./environment.ts";

const COUNT = "HELD_OUT_BUILDS_PER_KIND";
const FALLBACK = 4;

afterEach(() => {
  vi.unstubAllEnvs();
});

it("falls back when a held-out count is unset or empty, so a run never checks nothing", () => {
  vi.stubEnv(COUNT, undefined);
  expect(countFromEnvironment(COUNT, FALLBACK)).toBe(FALLBACK);
  vi.stubEnv(COUNT, "");
  expect(countFromEnvironment(COUNT, FALLBACK)).toBe(FALLBACK);
});

it("reads a whole held-out count of at least one and refuses anything else by name", () => {
  vi.stubEnv(COUNT, "2");
  expect(countFromEnvironment(COUNT, FALLBACK)).toBe(2);
  for (const given of ["abc", "0", "-1", "1.5"]) {
    vi.stubEnv(COUNT, given);
    expect(() => countFromEnvironment(COUNT, FALLBACK)).toThrow(`${COUNT} ${given} is not a count`);
  }
});
