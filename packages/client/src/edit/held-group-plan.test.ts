import {
  coverageKernelOf,
  placementIssues,
  type PlanIssue,
  type PlanRegionContext,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelForTests,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
  testLayoutVolumes,
} from "../layout/layout-module.test-support.ts";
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

function droppedIssues(
  { placeable, carriedTrack }: Awaited<ReturnType<typeof heldFile>>,
  region: PlanRegionContext | undefined,
  x: number,
  rot: number,
): ReadonlyArray<PlanIssue> {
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
    label: placeable.id,
    box: posedBox(placeable.box, x, 0, 0, rot),
    shape,
    carried,
    anchor: { x, z: 0 },
  };
  if (region) placementIssues(region, placement, issues);
  return issues;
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
    const file = await heldFile(name, userTrackModule(name, base));
    const { check, placeable, plans } = file;
    const { planId } = plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });
    plans.drawTable({ minX: 0, minZ: -640, maxX: 1280, maxZ: 640 });
    const seamRows = (region: PlanRegionContext | undefined, x: number, rot: number) =>
      droppedIssues(file, region, x, rot).some(
        ({ rule }) => rule === "seam" || rule === "trackSeam",
      );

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

const OFF_TABLE_HINTS: ReadonlySet<string> = new Set(["overhang", "trackOverhang", "offTables"]);
const OFF_TABLE_RULES: ReadonlySet<string> = new Set(["fit", "trackOffTable"]);

it.each([
  { stands: "is nothing but track", base: "0 // no base" },
  { stands: "ends 4 studs short of its track", base: "1 2 -40 0 0 1 0 0 0 1 0 0 0 1 3035.dat" },
])(
  "warns while a user's track module that $stands is held at every spot past the table's edge where dropping it lists it or its track there, and nowhere else, with no allowed overhang and with 2 studs of it",
  async ({ base }) => {
    const name = "my-track-module.ldr";
    const file = await heldFile(name, userTrackModule(name, base));
    const { check, placeable, plans } = file;
    const { planId } = plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });

    const spots = [0, 16].flatMap((maxOverhangMm) => {
      plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048, maxOverhangMm });
      const regions = plans.tableRegions();
      return [0, 2].flatMap((rot) =>
        STUDS_PAST_THE_SEAM.map((past) => {
          const x = (past - HALF_MODULE_STUDS) * STUD_LDU;
          const hints = check.hintsFor(placeable, x, 0, 0, rot, regions);
          const rows = droppedIssues(file, regions[0], x, rot).filter(({ rule }) =>
            OFF_TABLE_RULES.has(rule),
          );
          return {
            spot: `${maxOverhangMm} mm, turn ${rot}, ${past} studs past`,
            held: hints.some((hint) => OFF_TABLE_HINTS.has(hint.kind)),
            dropped: rows.length > 0,
            heldOff: hints.some((hint) => hint.kind === "offTables"),
            droppedOff: rows.some((row) => row.entirelyOffTables),
          };
        }),
      );
    });

    expect(spots.filter((spot) => spot.held !== spot.dropped)).toEqual([]);
    expect(spots.filter((spot) => spot.heldOff !== spot.droppedOff)).toEqual([]);
    expect(spots.filter(({ dropped }) => dropped).map(({ spot }) => spot)).toContain(
      "0 mm, turn 0, 1 studs past",
    );
  },
  120_000,
);

it("asks the layout engine about a held module's own track only where it crosses a table's edge, not at every stud over a table or beside it, and still says it stands off the tables", async () => {
  const name = "my-track-module.ldr";
  const { check, placeable, plans } = await heldFile(name, userTrackModule(name, "0 // no base"));
  const { planId } = plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });
  plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048 });
  const regions = plans.tableRegions();
  const remote = regions[0] && coverageKernelOf(regions[0].coverage).remote;
  if (remote === undefined) throw new Error("the plan asks no layout worker");
  const ask = remote.trackPlan.bind(remote);
  let asked = 0;
  vi.spyOn(remote, "trackPlan").mockImplementation((words, ...rest) => {
    if (words[0] !== 0) asked += 1;
    return ask(words, ...rest);
  });
  const heldFrom = (fromStuds: number, toStuds: number) => {
    asked = 0;
    const kinds = new Set<string>();
    for (let stud = fromStuds; stud <= toStuds; stud++) {
      for (const { kind } of check.hintsFor(placeable, stud * STUD_LDU, 0, 0, 0, regions)) {
        kinds.add(kind);
      }
    }
    return { asked, kinds: [...kinds] };
  };

  expect({
    overTheTable: heldFrom(-40, -1 - HALF_MODULE_STUDS),
    besideIt: heldFrom(HALF_MODULE_STUDS + 1, 24),
  }).toEqual({
    overTheTable: { asked: 0, kinds: [] },
    besideIt: { asked: 0, kinds: ["offTables"] },
  });
  expect(heldFrom(1 - HALF_MODULE_STUDS, 0)).toEqual({
    asked: HALF_MODULE_STUDS,
    kinds: ["trackOverhang"],
  });
}, 120_000);

it("never says a held module of three straights stands off the tables while the layout engine still checks the one across a table's edge", async () => {
  const name = "my-long-module.ldr";
  const outerStraights = [-320, 320]
    .map((x) => `1 16 ${x} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`)
    .join("\n");
  const { check, placeable, plans } = await heldFile(
    name,
    userTrackModule(name, outerStraights),
    loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 })),
  );
  const { planId } = plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });
  plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048 });
  await vi.waitFor(() => expect(plans.editsWaiting()).toBe(false));
  await vi.waitFor(() => expect(plans.tableRegions()).toHaveLength(1));
  const regions = plans.tableRegions();
  const remote = regions[0] && coverageKernelOf(regions[0].coverage).remote;
  if (remote === undefined) throw new Error("the plan asks no layout worker");
  const spots = [];
  for (let past = 0; past < HALF_MODULE_STUDS; past++) {
    const x = (2 * HALF_MODULE_STUDS + past) * STUD_LDU;
    const kinds = () => check.hintsFor(placeable, x, 0, 0, 0, regions).map(({ kind }) => kind);
    const checking = kinds();
    await vi.waitFor(() => expect(remote.unsettled).toBe(false));
    spots.push({ checking, checked: kinds() });
  }

  expect(spots).toEqual(spots.map(() => ({ checking: [], checked: ["trackOverhang"] })));
}, 120_000);
