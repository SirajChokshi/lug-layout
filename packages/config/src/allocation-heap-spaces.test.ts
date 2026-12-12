import type { HeapSpaceInfo } from "node:v8";
import { expect, it, vi } from "vitest";
import { allocationWindows } from "./allocation.ts";

vi.mock("node:v8", async (importOriginal) => {
  const actual = await importOriginal<{ getHeapSpaceStatistics: () => HeapSpaceInfo[] }>();
  return {
    ...actual,
    getHeapSpaceStatistics: () =>
      actual.getHeapSpaceStatistics().filter((space) => space.space_name !== "trusted_space"),
  };
});

it("refuses to measure on a V8 without a heap space the reading needs, naming it, rather than reading its bytes as 0", () => {
  expect(() =>
    allocationWindows(() => undefined, { windowCalls: 100, warmWindows: 40, windows: 1 }),
  ).toThrow(/^this V8 has no heap space named trusted_space, so its bytes would read as 0$/);
});
