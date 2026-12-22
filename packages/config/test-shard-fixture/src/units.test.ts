import { describe, expect, it } from "vitest";

it.each([1, 2, 3, 4, 5])("top-level test %i", (unit) => {
  expect(unit).toBeGreaterThan(0);
});

describe("a block whose tests share state", () => {
  let opened = false;

  it("opens", () => {
    opened = true;
    expect(opened).toBe(true);
  });

  it("sees it opened", () => {
    expect(opened).toBe(true);
  });
});
