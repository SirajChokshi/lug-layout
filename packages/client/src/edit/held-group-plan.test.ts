import { placementIssues, type PlanIssue, type PlanRegionContext } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { layoutKernelForTests, testLayoutVolumes } from "../layout/layout-module.test-support.ts";
import { heldFile, poseAt, twoSignalBoxesOnATable } from "./held-group-plan.test-support.ts";
import { planFootprint, posedBox } from "./placed-chunks.ts";
import { PlanShapes } from "./plan-shapes.ts";

const planTestKernel = testLayoutVolumes(await layoutKernelForTests());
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

function userTrackModule(name: string, base: string): string {
  return [
    `0 ${name}, a user's own track module built from official parts`,
    `0 Name: ${name}`,
    "0 Author: lug-layout tests",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    base,
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "",
  ].join("\n");
}

const HALF_MODULE_STUDS = 8;
const STUDS_PAST_THE_SEAM = [-1, 0, 1, 2, 3, 8, 15, 16, 17];

it.each([
  { stands: "on its plate", base: "1 2 0 0 0 1 0 0 0 1 0 0 0 1 92438.dat" },
  {
    stands: "on a baseplate, which seats on no stud",
    base: "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  },
])(
  "warns of the seam while a user's track module $stands is held at every spot where dropping it lists a seam error, and nowhere else, with no allowed overhang and with 2 studs of it, whichever way the module is turned",
  async ({ base }) => {
    const name = "my-track-module.ldr";
    const { check, placeable, carriedTrack, plans } = await heldFile(
      name,
      userTrackModule(name, base),
    );
    const { planId } = plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });
    plans.drawTable({ minX: 0, minZ: -640, maxX: 1280, maxZ: 640 });
    const seamRows = (region: PlanRegionContext | undefined, x: number, rot: number) => {
      const issues: PlanIssue[] = [];
      const pose = { x, z: 0, yPlates: 0, rot };
      const { shape, carried } = planFootprint(
        placeable,
        pose,
        carriedTrack,
        new PlanShapes(planTestKernel),
      );
      const placement = {
        key: { chunkKey: 0, slot: 0 },
        ref: placeable.id,
        label: name,
        box: posedBox(placeable.box, x, 0, 0, rot),
        shape,
        carried,
        anchor: { x, z: 0 },
      };
      if (region) placementIssues(region, placement, issues);
      return issues.some((issue) => issue.rule === "seam" || issue.rule === "trackSeam");
    };

    const spots = [0, 16].flatMap((maxOverhangMm) => {
      plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048, maxOverhangMm });
      const regions = plans.tableRegions();
      return [0, 1].flatMap((rot) =>
        STUDS_PAST_THE_SEAM.map((past) => {
          const x = (past - HALF_MODULE_STUDS) * STUD_LDU;
          const hints = check.hintsFor(placeable, x, 0, 0, rot, regions);
          return {
            spot: `${maxOverhangMm} mm, turn ${rot}, ${past} studs past`,
            held: hints.some((hint) => hint.kind === "seam"),
            dropped: seamRows(regions[0], x, rot),
          };
        }),
      );
    });

    expect(spots.filter(({ held, dropped }) => held !== dropped)).toEqual([]);
    expect(spots.filter(({ dropped }) => dropped).map(({ spot }) => spot)).toContain(
      "16 mm, turn 0, 1 studs past",
    );
  },
  120_000,
);
