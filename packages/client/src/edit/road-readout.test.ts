import { RoadFit } from "@brr/domain";
import { expect, it } from "vitest";
import { readsAlike } from "./road-readout.ts";

function fitWith(mismatchedCells: number): RoadFit {
  const fit = new RoadFit();
  fit.metCells = 20;
  fit.equalCells = 12;
  fit.joinedCells = 16;
  fit.joinedRoadCells = 8;
  fit.mismatchedCells = mismatchedCells;
  return fit;
}

it("shows a new road readout when only its mismatched cells change, keeping the shown one when nothing changes", () => {
  const shown = { state: "mismatched" as const, ...fitWith(4), overlappingCells: 0 };

  expect([
    readsAlike(shown, "mismatched", fitWith(4), 0),
    readsAlike(shown, "mismatched", fitWith(6), 0),
  ]).toEqual([true, false]);
});
