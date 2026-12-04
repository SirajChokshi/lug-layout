import type { MappedElement, RealElements } from "@brr/domain";
import type { RealSetMatch } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { elementCounts, PlaceableElementCounts } from "./real-elements-text.ts";

const WHITE = 15;
const ROAD_SIGNS = 38;
const WARMUP_READS = 20_000;
const WINDOW_READS = 10_000;
const WINDOWS = 5;

const sign: MappedElement = {
  part: "ldraw:3897",
  ldrawColor: WHITE,
  quantity: 2,
  expandedFrom: null,
  rebrickablePart: "3897",
  rebrickableColor: WHITE,
};

const usersStation: RealElements = {
  level: "never-produced",
  checked: 2,
  relative: [],
  neverProduced: [sign],
  unverifiable: [
    {
      part: "custom:abc/my-brick.dat",
      ldrawColor: WHITE,
      quantity: 1,
      expandedFrom: null,
      reason: "custom",
    },
  ],
};

const setListingTheSign: RealSetMatch = {
  set: "9020-1",
  inventory: { id: "1", version: 1 },
  verdict: "fails",
  matched: 0,
  missing: [{ part: "3897", color: WHITE, quantity: 2, category: ROAD_SIGNS }],
  surplus: [{ part: "upn0270", color: WHITE, quantity: 2, category: ROAD_SIGNS, ldraw: null }],
  unmapped: [],
};

it("counts a placeable's real elements once, and reads them on every later fact measure without allocating", () => {
  const counts = new PlaceableElementCounts();
  const placeable = {};
  expect(counts.known(placeable)).toBeUndefined();
  expect(counts.remember(placeable, usersStation, setListingTheSign)).toEqual(
    elementCounts(usersStation, setListingTheSign),
  );
  for (let read = 0; read < WARMUP_READS; read++) counts.known(placeable);
  const perRead: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    globalThis.gc?.();
    const { bytes } = youngAllocatedBy(() => {
      for (let read = 0; read < WINDOW_READS; read++) counts.known(placeable);
    });
    perRead.push(Math.round(bytes / WINDOW_READS));
  }
  expect({
    counts: counts.known(placeable),
    bytesPerRead: perRead.toSorted((a, b) => a - b)[Math.floor(WINDOWS / 2)],
  }).toEqual({
    counts: { neverProduced: 0, explained: 1, unverifiable: 1 },
    bytesPerRead: 0,
  });
});
