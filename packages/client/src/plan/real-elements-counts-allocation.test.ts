import type { MappedElement, RealElements } from "@brr/domain";
import type { RealSetMatch } from "@brr/schema/bundle";
import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";
import { expect, it } from "vitest";
import { elementCounts, PlaceableElementCounts } from "./real-elements-text.ts";

const WHITE = 15;
const ROAD_SIGNS = 38;
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);
const SINGLE_WARM_READS = 4_000;
const WINDOW_READS = 10_000;
const WARM_WINDOWS = 4;
const WARM_BRACKETS = 2_000;
const ROUNDS = 7;

interface Generations {
  readonly young: number;
  readonly old: number;
}

interface Bracketed extends Generations {
  readonly collections: number;
}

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

function liveGenerations(): Generations {
  let young = 0;
  let old = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_SPACES.has(space.space_name)) young += space.space_used_size;
    else if (OLD_SPACES.has(space.space_name)) old += space.space_used_size;
  }
  return { young, old };
}

function generationsAt(spaces: ReadonlyArray<HeapSpaceStatistics>): Generations {
  let young = 0;
  let old = 0;
  for (const space of spaces) {
    if (YOUNG_SPACES.has(space.spaceName)) young += space.spaceUsedSize;
    else if (OLD_SPACES.has(space.spaceName)) old += space.spaceUsedSize;
  }
  return { young, old };
}

function minorCollection(): void {
  const collect = globalThis.gc;
  const missing = INLINING_OFF.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  collect({ type: "minor" });
}

function bracketed(readWindow: (reads: number) => void, reads: number): Bracketed {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  readWindow(reads);
  const after = liveGenerations();
  const { statistics } = profiler.stop();
  let young = 0;
  let old = 0;
  let segmentStart = before;
  for (const collection of statistics) {
    const atCollection = generationsAt(collection.beforeGC.heapSpaceStatistics);
    young += atCollection.young - segmentStart.young;
    old += atCollection.old - segmentStart.old;
    segmentStart = generationsAt(collection.afterGC.heapSpaceStatistics);
  }
  return {
    young: young + after.young - segmentStart.young,
    old: old + after.old - segmentStart.old,
    collections: statistics.length,
  };
}

function bytesBeyondControl(readWindow: (reads: number) => void): ReadonlyArray<Bracketed> {
  for (let read = 0; read < SINGLE_WARM_READS; read++) readWindow(1);
  for (let warm = 0; warm < WARM_WINDOWS; warm++) readWindow(WINDOW_READS);
  for (let bracket = 0; bracket < WARM_BRACKETS; bracket++) bracketed(readWindow, 0);
  return Array.from({ length: ROUNDS }, () => {
    minorCollection();
    const control = bracketed(readWindow, 0);
    minorCollection();
    const reading = bracketed(readWindow, WINDOW_READS);
    return {
      young: reading.young - control.young,
      old: reading.old - control.old,
      collections: reading.collections + control.collections,
    };
  });
}

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
}

it("counts a placeable's real elements once, and reads them on every later fact measure without allocating in the young or old generation", () => {
  const counts = new PlaceableElementCounts();
  const placeable = {};
  expect(counts.known(placeable)).toBeUndefined();
  expect(counts.remember(placeable, usersStation, setListingTheSign)).toEqual(
    elementCounts(usersStation, setListingTheSign),
  );
  const windows = bytesBeyondControl((reads) => {
    for (let read = 0; read < reads; read++) counts.known(placeable);
  });
  expect({
    counts: counts.known(placeable),
    bytesBeyondControl: {
      young: median(windows.map((window) => window.young)),
      old: median(windows.map((window) => window.old)),
    },
    windows,
  }).toEqual({
    counts: { neverProduced: 0, explained: 1, unverifiable: 1 },
    bytesBeyondControl: { young: 0, old: 0 },
    windows: expect.any(Array),
  });
});
