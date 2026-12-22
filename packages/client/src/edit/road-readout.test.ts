import { RoadFit } from "@brr/domain";
import { expect, it } from "vitest";
import { readsAlike, type ShownRoadReadout } from "./road-readout.ts";

const SHOWN: ShownRoadReadout = {
  state: "mismatched",
  metCells: 20,
  equalCells: 12,
  joinedCells: 16,
  joinedRoadCells: 8,
  mismatchedCells: 4,
  overlappingCells: 0,
  partners: [],
};

const ONE_CHANGED: ReadonlyArray<readonly [string, Partial<ShownRoadReadout>]> = [
  ["state", { state: "free" }],
  ["met cell count", { metCells: 21 }],
  ["equal cell count", { equalCells: 13 }],
  ["joined cell count", { joinedCells: 17 }],
  ["joined road cell count", { joinedRoadCells: 9 }],
  ["mismatched cell count", { mismatchedCells: 6 }],
  ["overlapping cell count", { overlappingCells: 1 }],
  ["partner list", { partners: [] }],
];

function readsLikeShown(reading: ShownRoadReadout): boolean {
  const fit = new RoadFit();
  fit.metCells = reading.metCells;
  fit.equalCells = reading.equalCells;
  fit.joinedCells = reading.joinedCells;
  fit.joinedRoadCells = reading.joinedRoadCells;
  fit.mismatchedCells = reading.mismatchedCells;
  return readsAlike(SHOWN, reading.state, fit, reading.overlappingCells, reading.partners);
}

it("has a row changing each field of the shown road readout, so a field added to the readout without a row fails", () => {
  const changed = ONE_CHANGED.flatMap(([, change]) => Object.keys(change));
  expect(changed.toSorted()).toEqual(Object.keys(SHOWN).toSorted());
});

it("keeps the shown road readout when its state and every count read the same", () => {
  expect(readsLikeShown(SHOWN)).toBe(true);
});

it.each(ONE_CHANGED)("shows a new road readout when only its %s changes", (_value, change) => {
  expect(readsLikeShown({ ...SHOWN, ...change })).toBe(false);
});
