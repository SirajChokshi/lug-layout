import { afterEach, expect, it, vi } from "vitest";
import { poseAt, twoSignalBoxesOnATable } from "./held-group-plan.test-support.ts";

const ON_THE_TABLE = poseAt(0, 0);
const BESIDE_IT_ON_THE_TABLE = poseAt(0, 120);
const OVER_THE_EDGE = poseAt(640, 120);

afterEach(() => {
  vi.unstubAllGlobals();
});

it("warns for a moved selection of a user's own models when only its later member reaches over the table's edge, by that member's overhang", async () => {
  const { check, models, regions } = await twoSignalBoxesOnATable();

  expect({
    secondOverTheEdge: check.hintsForGroup(models, [ON_THE_TABLE, OVER_THE_EDGE], regions),
    bothOnTheTable: check.hintsForGroup(models, [ON_THE_TABLE, BESIDE_IT_ON_THE_TABLE], regions),
  }).toEqual({
    secondOverTheEdge: [{ kind: "overhang", mm: 16 }],
    bothOnTheTable: [],
  });
}, 120_000);
