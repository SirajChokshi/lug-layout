import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { lduFromMm, mmFromLdu, pose16, STUD_LDU, zeta16 } from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { carriedRuns } from "./carried-runs.ts";
import { PlanDelta, WRITE_ADD } from "./plan-delta.ts";
import { PlanEvaluation } from "./plan-evaluation.ts";
import {
  FACT_BESIDE,
  FACT_EXPLAINED_NEVER_PRODUCED,
  FACT_NEVER_PRODUCED,
  FACT_SET_DRAWN_NEVER_PRODUCED,
  FACT_STRIDE,
  FACT_UNVERIFIABLE_ELEMENTS,
  type PlacementFacts,
} from "./plan-facts.ts";
import type { LduRect, PlanFootprint, PlanObstacle, PlanRegion, PlanTable } from "./plan-region.ts";
import { LABEL_NAMED, MODEL_SEGMENT, TRACK_SEGMENT } from "./plan-rows.ts";
import {
  BOX_STRIDE,
  checkPlan,
  type PlanIssue,
  type PlanPlacement,
  type TrainClearanceGap,
} from "./plan-rules.ts";
import type { RealElementsDescription } from "./real-element-issues.ts";
import { meetingStretches } from "./seam-meetings.ts";
import { OutlineEdges, TrackOutline } from "./track-outline.ts";

const layoutKernel = freshLayoutKernel();
const ON_KERNEL = { kernel: layoutKernel };

const BRICK_FOOTING = [-40, -20, 40, 20];

type Venue = Partial<Pick<PlanFootprint, "rooms" | "obstacles" | "aisles">>;

function table(name: string, x: number, z: number, width: number, depth: number): PlanTable {
  return { id: name, number: 1, name, rect: { x, z, width, depth }, heightMm: 750 };
}

function region(
  tables: PlanTable[],
  overrides: Partial<PlanRegion> = {},
  venue: Venue = {},
): PlanRegion {
  return {
    id: "plan",
    name: "Test room",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: {
      roomWidthMm: 4000,
      roomDepthMm: 4000,
      rooms: [],
      tables,
      obstacles: [],
      aisles: [],
      ...venue,
    },
    maxOverhangMm: 0,
    maxReachMm: 700,
    ...overrides,
  };
}

function boundsOf(rects: ReadonlyArray<number>, x: number, z: number): LduRect {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < rects.length; i += 4) {
    minX = Math.min(minX, x + (rects[i] ?? 0));
    minZ = Math.min(minZ, z + (rects[i + 1] ?? 0));
    maxX = Math.max(maxX, x + (rects[i + 2] ?? 0));
    maxZ = Math.max(maxZ, z + (rects[i + 3] ?? 0));
  }
  return { minX, minZ, maxX, maxZ };
}

interface Shaped {
  readonly footing?: ReadonlyArray<number>;
  readonly occupancy?: ReadonlyArray<number>;
  readonly unsupported?: boolean;
  readonly carriedTrackUnsupported?: boolean;
  readonly facts?: Partial<PlacementFacts>;
  readonly realElements?: RealElementsDescription;
}

function placed(slot: number, xMm: number, zMm: number, shaped: Shaped = {}): PlanPlacement {
  const x = lduFromMm(xMm);
  const z = lduFromMm(zMm);
  const footing = shaped.footing ?? BRICK_FOOTING;
  const occupancy = shaped.occupancy ?? footing;
  return {
    key: { chunkKey: 1, slot },
    ref: "ldraw:3001",
    label: `brick ${slot}`,
    box: boundsOf(occupancy, x, z),
    shape: { footing: Float64Array.from(footing), occupancy: Float64Array.from(occupancy) },
    anchor: { x, z },
    unsupported: shaped.unsupported ?? false,
    carriedTrackUnsupported: shaped.carriedTrackUnsupported ?? false,
    facts: {
      unmeasured: false,
      overlapWith: null,
      roadJoinedCells: 0,
      roadMismatchedCells: 0,
      unmappedRebrickable: 0,
      unmappedBrickLink: 0,
      neverProduced: 0,
      setDrawnNeverProduced: 0,
      explainedNeverProduced: 0,
      unverifiableElements: 0,
      beside: 0,
      ...shaped.facts,
    },
    ...(shaped.realElements ? { realElements: shaped.realElements } : {}),
  };
}

const HALL = { id: "hall", name: "Hall", rect: { x: 0, z: 0, width: 4000, depth: 4000 } };

function rulesOf(issues: ReadonlyArray<PlanIssue>): Array<[string, ReadonlyArray<number>]> {
  return issues.map((issue) => [issue.rule, issue.placements.map((key) => key.slot)]);
}

function seamMoves(plan: PlanRegion, placement: PlanPlacement): ReadonlyArray<string | undefined> {
  return checkPlan(plan, [placement], null, ON_KERNEL)
    .issues.filter((issue) => issue.rule === "seam")
    .map((issue) => /placements\. (.*?\.) (?:Between|If these)/u.exec(issue.message)?.[1]);
}

describe("seams between two tables pushed together", () => {
  const sideBySide = region([table("A", 0, 0, 1000, 1000), table("B", 1000, 0, 1000, 1000)]);

  it("reports a placement whose footing stands on both tables, naming the pair", () => {
    const issues = checkPlan(sideBySide, [placed(0, 1000, 500)], null, ON_KERNEL).issues;
    expect(issues.map((issue) => issue.message)).toEqual([
      'brick 0 stands across the seam between tables "A" and "B"; a seam must fall between placements. Move it 2 studs toward "A" or 2 toward "B". If these tables are one fixed top, mark them as one top under Tables.',
    ]);
  });

  it("accepts a footing flush against the seam from either side", () => {
    const flush = [placed(0, 984, 500), placed(1, 1016, 500)];
    expect(checkPlan(sideBySide, flush, null, ON_KERNEL).issues).toEqual([]);
  });

  it("lets a footing reach past the seam by no more than the plan's allowed overhang, as it may past a table's free edge", () => {
    const allowing = { ...sideBySide, maxOverhangMm: 8 };
    const within = placed(0, 992, 500);
    const beyond = placed(1, 996, 700);

    const allowed = checkPlan(allowing, [within, beyond], null, ON_KERNEL).issues;
    const strict = checkPlan(sideBySide, [within], null, ON_KERNEL).issues;
    expect(rulesOf(allowed)).toEqual([["seam", [1]]]);
    expect(rulesOf(strict)).toEqual([["seam", [0]]]);
  });

  it("tells a module deeper than its table to move back only until it's within the allowed overhang at both ends, and that move clears the plan", () => {
    const backToBack = region([table("Back", 0, 0, 1800, 750), table("Front", 0, 750, 1800, 750)], {
      maxOverhangMm: 10,
    });
    const deepModule = { footing: [0, 0, 48 * STUD_LDU, 96 * STUD_LDU] };
    const at = (zStuds: number) => placed(0, 0, mmFromLdu(zStuds * STUD_LDU), deepModule);
    const advice = [0, 1, 7, 40].map((zStuds) => seamMoves(backToBack, at(zStuds)));

    expect(advice).toEqual([
      ['Move it 1 stud toward "Back".'],
      ['Move it 2 studs toward "Back".'],
      ['Move it 8 studs toward "Back".'],
      ['Move it 41 studs toward "Back".'],
    ]);
    expect(checkPlan(backToBack, [at(-1)], null, ON_KERNEL).issues).toEqual([]);
  });

  it("says which moves take along what stands flush on the side they go to, and nothing about what stands along the seam", () => {
    const plate = { footing: [0, 0, 32 * STUD_LDU, 32 * STUD_LDU] };
    const [low, high] = [
      [-32 * STUD_LDU, 0],
      [32 * STUD_LDU, 0],
    ] as const;
    const advice = (across: number, ...flush: ReadonlyArray<readonly [number, number]>) => {
      const footing = Float64Array.from(plate.footing);
      const beside = flush.reduce(
        (sides, [x, z]) => sides | meetingStretches(footing, 0, 0, footing, x, z, []),
        0,
      );
      return seamMoves(sideBySide, placed(0, 1000 - across * 8, 200, { ...plate, facts: { beside } }));
    };

    expect({
      alone: advice(1),
      nearest: advice(1, high),
      other: advice(1, low),
      both: advice(1, low, high),
      besideAlongTheSeam: advice(1, [0, 32 * STUD_LDU]),
    }).toEqual({
      alone: ['Move it 1 stud toward "B" or 31 studs toward "A".'],
      nearest: [
        'Move it 1 stud toward "B", along with what\'s beside it there, or 31 studs toward "A".',
      ],
      other: [
        'Move it 1 stud toward "B" or 31 studs toward "A", along with what\'s beside it there.',
      ],
      both: [
        'Move it 1 stud toward "B" or 31 studs toward "A", along with what\'s beside it on that side.',
      ],
      besideAlongTheSeam: ['Move it 1 stud toward "B" or 31 studs toward "A".'],
    });
  });

  it("names the shortest move to either side that clears the plan under the allowed overhang, from anywhere across the seam", () => {
    const allowing = { ...sideBySide, maxOverhangMm: 20 };
    const plate = { footing: [0, 0, 24 * STUD_LDU, 8 * STUD_LDU] };
    const at = (xStuds: number) => placed(0, mmFromLdu(xStuds * STUD_LDU), 400, plate);
    const issuesAt = (xStuds: number) => checkPlan(allowing, [at(xStuds)], null, ON_KERNEL).issues;
    const advisedMoves = (xStuds: number) =>
      [
        ...(seamMoves(allowing, at(xStuds))[0] ?? "").matchAll(/(\d+)(?: studs?)? toward "(.)"/gu),
      ].map(([, studs, side]) => Number(studs) * (side === "A" ? -1 : 1));
    const spots = [104, 105, 113, 121, 122];

    const followed = spots.map((xStuds) =>
      advisedMoves(xStuds).map((move) => ({
        issues: issuesAt(xStuds + move).length,
        issuesAStudShort: issuesAt(xStuds + move - Math.sign(move)).length,
      })),
    );
    const shortestThatClears = { issues: 0, issuesAStudShort: 1 };
    expect(followed).toEqual(spots.map(() => [shortestThatClears, shortestThatClears]));
  });

  it("judges what stands on the table, so an overhang above the seam passes", () => {
    const roof = { footing: BRICK_FOOTING, occupancy: [-80, -20, 80, 20] };
    expect(checkPlan(sideBySide, [placed(0, 976, 500, roof)], null, ON_KERNEL).issues).toEqual([]);
  });

  const aisleRow = region([
    table("Yard", 0, 0, 1600, 768),
    table("Station", 1600, 0, 768, 768),
    table("Town", 2368, 0, 768, 768),
  ]);
  it("sends a model too long for the tables beside it to the table that holds it, a table further on, and says so when no table does", () => {
    const longModule = { footing: [0, 0, 2000, 640] };
    const longest = { footing: [0, 0, 4400, 640] };
    expect({
      now: seamMoves(aisleRow, placed(0, 2000, 0, longModule)),
      moved: checkPlan(aisleRow, [placed(0, 800, 0, longModule)], null, ON_KERNEL).issues,
      longest: seamMoves(aisleRow, placed(0, 1000, 0, longest)),
    }).toEqual({
      now: ['Move it 150 studs toward "Station".'],
      moved: [],
      longest: ['Between "Yard" and "Station", no move keeps it on the tables.'],
    });
  });

  it("only counts the seam where the two tables share an edge", () => {
    const short = region([table("A", 0, 0, 1000, 1000), table("B", 1000, 0, 1000, 500)]);
    expect(rulesOf(checkPlan(short, [placed(0, 1000, 800)], null, ON_KERNEL).issues)).toEqual([
      ["fit", [0]],
    ]);
  });
});

function numbered(number: number, name: string, rect: readonly [number, number, number, number]) {
  const [x, z, width, depth] = rect;
  return { ...table(name, x, z, width, depth), id: name, number };
}

const ONE_TOP_HINT = "If these tables are one fixed top, mark them as one top under Tables.";

describe("tables butted into one top", () => {
  const shelf = [
    numbered(1, "Left arm", [0, 0, 1000, 1000]),
    numbered(2, "Back", [1000, 0, 1000, 2000]),
    numbered(3, "Right arm", [0, 1000, 1000, 1000]),
  ];
  const acrossTheFirstJoint = placed(0, 1000, 500);
  const acrossTheLastJoint = placed(1, 500, 1000);

  it("has no seam where tables are marked one top, and the tops are the connected pairs, so two tables joined only through a third are one top too", () => {
    const oneTop = region(shelf);
    const joined = {
      ...oneTop,
      footprint: {
        ...oneTop.footprint,
        joinedTables: [
          [1, 2],
          [2, 3],
        ] as const,
      },
    };
    expect(
      checkPlan(joined, [acrossTheFirstJoint, acrossTheLastJoint], null, ON_KERNEL).issues,
    ).toEqual([]);
  });

  it("keeps a real seam a seam: a table butted to the joined tables but not joined to them still parts them", () => {
    const partly = region(shelf);
    const joined = {
      ...partly,
      footprint: { ...partly.footprint, joinedTables: [[1, 2]] as const },
    };
    expect(
      checkPlan(joined, [acrossTheFirstJoint, acrossTheLastJoint], null, ON_KERNEL).issues.map(
        (i) => i.message,
      ),
    ).toEqual([
      `brick 1 stands across the seam between tables "Left arm" and "Right arm"; a seam must fall between placements. Move it 1 stud toward "Left arm" or 1 stud toward "Right arm". ${ONE_TOP_HINT}`,
    ]);
  });

  it("keeps the seam between two tables that were one top only through a third, once that one is moved away", () => {
    const apart = region([
      ...shelf.filter((arm) => arm.number !== 2),
      numbered(2, "Back", [1400, 0, 1000, 2000]),
    ]);
    const joined = {
      ...apart,
      footprint: {
        ...apart.footprint,
        joinedTables: [
          [1, 2],
          [2, 3],
        ] as const,
      },
    };
    expect(rulesOf(checkPlan(joined, [acrossTheLastJoint], null, ON_KERNEL).issues)).toEqual([
      ["seam", [1]],
    ]);
  });
});

describe("overhang judged by where a model stands on studs", () => {
  const edge = region([table("A", 0, 0, 1000, 1000)]);
  const pins = { footing: BRICK_FOOTING, occupancy: [-60, -20, 60, 20] };

  it("lets parts that only reach past the table edge, like a module's end pins, hang over it", () => {
    expect(checkPlan(edge, [placed(0, 984, 500, pins)], null, ON_KERNEL).issues).toEqual([]);
  });

  it("reports a footing that really overhangs, naming the plan's Overhang limit, and passes it within that limit", () => {
    const [fit] = checkPlan(edge, [placed(0, 992, 500, pins)], null, ON_KERNEL).issues;
    expect([fit?.rule, fit?.overhangMm, fit?.message]).toEqual([
      "fit",
      8,
      "brick 0 overhangs the tables: where it stands on studs, it reaches 8 mm past the nearest table edge along x or z (Overhang limit 0 mm), with 128 mm² of its footing off the table tops.",
    ]);
    const limited = region([table("A", 0, 0, 1000, 1000)], { maxOverhangMm: 8 });
    expect(checkPlan(limited, [placed(0, 992, 500, pins)], null, ON_KERNEL).issues).toEqual([]);
  });
});

describe("reach from the free table edges", () => {
  const square = region([table("A", 500, 500, 2000, 2000)]);

  it("reports a part farther than the reach from every edge", () => {
    expect(
      checkPlan(square, [placed(0, 1500, 1500)], null, ON_KERNEL).issues.map((i) => i.message),
    ).toEqual([
      "brick 0 is out of reach: part of it is more than 700 mm from every table edge you can stand at.",
    ]);
  });

  it("measures what the placement occupies, not its bounding box", () => {
    const feet = [-2400, -20, -2300, 20, 2300, -20, 2400, 20];
    const across = placed(0, 1500, 1500, { footing: feet, occupancy: feet });
    expect(checkPlan(square, [across], null, ON_KERNEL).issues).toEqual([]);
    expect(
      checkPlan(
        region([table("A", 500, 500, 2000, 2000)], { maxReachMm: 0 }),
        [across],
        null,
        ON_KERNEL,
      ),
    ).toMatchObject({ issues: [{ rule: "reach" }] });
  });

  it("reaches into an inside corner only through the disk at the end of its edges", () => {
    const ell = region([table("A", 0, 0, 2000, 1000), table("B", 0, 1000, 1000, 1000)], {
      maxReachMm: 400,
    });
    const corner = [-40, -40, 0, 0];
    const nearCorner = placed(0, 990, 990, { footing: corner, occupancy: corner });
    expect(checkPlan(ell, [nearCorner], null, ON_KERNEL).issues).toEqual([]);
    const pastDisk = placed(1, 700, 700, { footing: corner, occupancy: corner });
    expect(rulesOf(checkPlan(ell, [pastDisk], null, ON_KERNEL).issues)).toEqual([["reach", [1]]]);
  });

  it("treats an edge an obstacle meets as an edge nobody stands at", () => {
    const wall: PlanObstacle = {
      id: "wall",
      name: "Wall",
      rect: { x: 0, z: 0, width: 500, depth: 3000 },
      kind: "pillar",
    };
    const walled = region([table("A", 500, 500, 2000, 2000)], {}, { obstacles: [wall] });
    const nearWall = placed(0, 1100, 1500);
    expect(checkPlan(square, [nearWall], null, ON_KERNEL).issues).toEqual([]);
    expect(rulesOf(checkPlan(walled, [nearWall], null, ON_KERNEL).issues)).toEqual([
      ["reach", [0]],
    ]);
    const power = region(
      [table("A", 500, 500, 2000, 2000)],
      {},
      {
        obstacles: [{ ...wall, kind: "power" }],
      },
    );
    expect(
      checkPlan(power, [nearWall, placed(1, 400, 1500)], null, ON_KERNEL).issues.map((i) => i.rule),
    ).toEqual(["fit"]);
  });
});

describe("reach from table edges with open floor beyond them", () => {
  const againstWall = [table("A", 500, 0, 2000, 1000)];
  const nearBack = placed(0, 1500, 300);
  const nearFront = placed(1, 1500, 700);

  it("gives no reach from a table edge flush on a room rectangle's wall", () => {
    const walled = region(againstWall, {}, { rooms: [HALL] });
    expect(rulesOf(checkPlan(walled, [nearBack, nearFront], null, ON_KERNEL).issues)).toEqual([
      ["reach", [0]],
    ]);
  });

  it("takes no walls from a plan with no room rectangles, whose bounds only grow to its tables' far edges", () => {
    expect(checkPlan(region(againstWall), [nearBack, nearFront], null, ON_KERNEL).issues).toEqual(
      [],
    );
  });

  it("counts the line between two room rectangles as open floor, since the next room continues past it", () => {
    const front = { id: "front", name: "Front", rect: { x: 0, z: 1000, width: 4000, depth: 3000 } };
    const back = { id: "back", name: "Back", rect: { x: 0, z: 0, width: 4000, depth: 1000 } };
    const between = [table("A", 500, 1000, 2000, 1000)];
    const nearItsBack = placed(0, 1500, 1300);
    expect(
      rulesOf(
        checkPlan(region(between, {}, { rooms: [front] }), [nearItsBack], null, ON_KERNEL).issues,
      ),
    ).toEqual([["reach", [0]]]);
    expect(
      checkPlan(region(between, {}, { rooms: [front, back] }), [nearItsBack], null, ON_KERNEL)
        .issues,
    ).toEqual([]);
  });
});

describe("a hand-laid venue with no crew aisle", () => {
  const tables = [table("A", 500, 0, 2000, 1000)];
  const front = { id: "front", name: "Front", rect: { x: 500, z: 1000, width: 2000, depth: 500 } };
  const pillar: PlanObstacle = {
    id: "pillar",
    name: "Pillar",
    rect: { x: 2500, z: 0, width: 400, depth: 1000 },
    kind: "pillar",
  };
  const byTheEnd = placed(0, 2300, 500);

  it("names the pillar that takes away the one open edge within reach of a placement, between a wall and a public aisle", () => {
    const open = region(tables, {}, { rooms: [HALL], aisles: [{ ...front, side: "public" }] });
    const blocked = region(
      tables,
      {},
      { rooms: [HALL], aisles: [{ ...front, side: "public" }], obstacles: [pillar] },
    );
    expect(checkPlan(open, [byTheEnd], null, ON_KERNEL).issues).toEqual([]);
    expect(checkPlan(blocked, [byTheEnd], null, ON_KERNEL).issues.map((i) => i.message)).toEqual([
      "brick 0 is out of reach: Pillar is in the way.",
    ]);
  });
});

describe("reach from crew aisles", () => {
  const tables = [table("A", 500, 500, 2000, 2000)];
  const backAisle = { id: "back", name: "Back", rect: { x: 500, z: 0, width: 2000, depth: 500 } };
  const nearBack = placed(0, 1500, 900);
  const nearFront = placed(1, 1500, 2300);

  it("measures from crew aisles alone once the plan has one", () => {
    const crew = region(tables, {}, { aisles: [{ ...backAisle, side: "crew" }] });
    expect(
      checkPlan(crew, [nearBack, nearFront], null, ON_KERNEL).issues.map((i) => i.message),
    ).toEqual(["brick 1 is out of reach: part of it is more than 700 mm from every crew aisle."]);
  });

  it("gives no reach from a table edge facing a public aisle in a plan with no crew aisle, and keeps it across open floor of any width", () => {
    const viewing = region(tables, {}, { aisles: [{ ...backAisle, side: "public" }] });
    const setBack = region(
      tables,
      {},
      { aisles: [{ ...backAisle, side: "public", rect: { ...backAisle.rect, depth: 499 } }] },
    );
    expect(
      checkPlan(viewing, [nearBack, nearFront], null, ON_KERNEL).issues.map((i) => i.message),
    ).toEqual([
      "brick 0 is out of reach: part of it is more than 700 mm from every table edge you can stand at.",
    ]);
    expect(checkPlan(setBack, [nearBack, nearFront], null, ON_KERNEL).issues).toEqual([]);
  });

  it("reports each part out of reach on its own, naming the table it stands on most", () => {
    const twoTables = region(
      [
        { ...table("Table 1", 500, 500, 1500, 2000), number: 1 },
        { ...table("Table 2", 2000, 500, 1500, 2000), number: 2 },
      ],
      {},
      { aisles: [{ ...backAisle, side: "crew" }] },
    );
    const parts = [
      placed(0, 1000, 2300),
      placed(1, 1200, 2300),
      placed(2, 2600, 2300),
      placed(3, 1990, 2300),
    ];

    const issues = checkPlan(twoTables, parts, null, ON_KERNEL).issues;

    expect(issues.map((i) => [i.rule, i.placements.map((key) => key.slot), i.group])).toEqual([
      ["reach", [0], { id: "Table 1", label: "Table 1", order: 1 }],
      ["reach", [1], { id: "Table 1", label: "Table 1", order: 1 }],
      ["reach", [2], { id: "Table 2", label: "Table 2", order: 2 }],
      ["seam", [3], undefined],
      ["reach", [3], { id: "Table 1", label: "Table 1", order: 1 }],
    ]);
  });

  it("measures from the aisle's edge, so a gap before the table counts against the reach", () => {
    const setBack = {
      ...backAisle,
      side: "crew" as const,
      rect: { ...backAisle.rect, depth: 200 },
    };
    const crew = region(tables, {}, { aisles: [setBack] });
    expect(
      rulesOf(
        checkPlan(crew, [placed(0, 1500, 880), placed(1, 1500, 900)], null, ON_KERNEL).issues,
      ),
    ).toEqual([["reach", [1]]]);
  });
});

const DIAMOND_SIDE = 400 * OUTLINE_UNITS_PER_LDU;
const DIAMOND = new OutlineEdges([
  [
    [0, 0],
    [DIAMOND_SIDE, 0],
    [DIAMOND_SIDE, DIAMOND_SIDE],
    [0, DIAMOND_SIDE],
  ],
]);
const EIGHTH_TURN = 2;

function diamondTrack(studX: bigint, studZ: bigint): PlanPlacement {
  const origin = zeta16([studX, 0n, 0n, 0n, studZ, 0n, 0n, 0n]);
  const outline = new TrackOutline(DIAMOND, pose16(origin, EIGHTH_TURN), []);
  const { minX, minZ, maxX, maxZ } = outline;
  return {
    key: { chunkKey: 1, slot: 0 },
    ref: "track",
    label: "track",
    box: { minX, minZ, maxX, maxZ },
    outline,
  };
}

function countedAlone(plan: PlanRegion, placement: PlanPlacement): number {
  const { box, anchor, outline = null, shape = null } = placement;
  const delta = new PlanDelta();
  delta.reset();
  const segment = outline === null ? MODEL_SEGMENT : TRACK_SEGMENT;
  const entry = delta.write(WRITE_ADD, segment, 0, 0, placement.ref, 0, placement.label);
  delta.outline[entry] = outline;
  delta.shape[entry] = shape;
  delta.labelA[entry] = anchor?.x ?? 0;
  delta.labelB[entry] = anchor?.z ?? 0;
  delta.box.set([box.minX, 0, box.minZ, box.maxX, 0, box.maxZ], entry * BOX_STRIDE);
  const evaluation = new PlanEvaluation(ON_KERNEL);
  evaluation.addRegion(plan);
  evaluation.apply(delta);
  return evaluation.issueCount(0);
}

function pillarAt(x: number, z: number): PlanObstacle {
  return { id: "pillar", name: "Pillar", rect: { x, z, width: 16, depth: 16 }, kind: "pillar" };
}

function verdict(plan: PlanRegion, placement: PlanPlacement) {
  const issues = checkPlan(plan, [placement], null, ON_KERNEL).issues;
  return {
    listed: issues.filter((issue) => issue.placements.length > 0).map((issue) => issue.rule),
    counted: countedAlone(plan, placement) - checkPlan(plan, [], null, ON_KERNEL).issues.length,
  };
}

describe("pillars and reach judged by what a placement covers, not by its bounding box", () => {
  const top = [table("A", 500, 500, 2000, 2000)];
  const inTheCorner = region(top, { maxReachMm: 2000 }, { obstacles: [pillarAt(1224, 1224)] });
  const ell = [0, 0, 640, 320, 0, 320, 320, 640];
  const ellModel = placed(0, 1000, 1000, { footing: ell, occupancy: ell });

  it("passes track beside a pillar in the corner of its box, and flags track that covers it", () => {
    expect(verdict(inTheCorner, diamondTrack(141n, 127n))).toEqual({ listed: [], counted: 0 });
    expect(verdict(inTheCorner, diamondTrack(148n, 134n))).toEqual({ listed: ["fit"], counted: 1 });
  });

  it("passes an L-shaped model round a pillar in its notch, and flags one that stands over it", () => {
    const inTheNotch = region(top, { maxReachMm: 2000 }, { obstacles: [pillarAt(1200, 1200)] });
    const underIt = region(top, { maxReachMm: 2000 }, { obstacles: [pillarAt(1200, 1100)] });
    expect(verdict(inTheNotch, ellModel)).toEqual({ listed: [], counted: 0 });
    expect(verdict(underIt, ellModel)).toEqual({ listed: ["fit"], counted: 1 });
  });

  it("passes track whose box alone reaches past the reach, and flags track that does", () => {
    const plan = region(top);
    expect(verdict(plan, diamondTrack(141n, 127n))).toEqual({ listed: [], counted: 0 });
    expect(verdict(plan, diamondTrack(151n, 137n))).toEqual({ listed: ["reach"], counted: 1 });
  });
});

describe("measured facts on a placement", () => {
  it("reports the footprint first, then unmapped parts per catalog as warnings, then each placement's support, overlap, road and real-element issues in rule order, listing the pairs it was given, a pair the set's inventory explains as a warning", () => {
    const plan = region([table("A", 0, 0, 1000, 1000)], { maxReachMm: -1 });
    const loose = placed(0, 200, 200, {
      unsupported: true,
      facts: {
        overlapWith: "brick 1",
        roadMismatchedCells: 3,
        unmappedRebrickable: 2,
        neverProduced: 1,
        explainedNeverProduced: 1,
      },
      realElements: {
        neverProduced: ["3001 in Glow In Dark Opaque ×2"],
        explained: [
          "3897 in White ×2 (set 2150-1 lists upn0270 in White ×2, which LDraw has no part for)",
        ],
        unverifiable: [],
        officialSet: null,
      },
    });
    const pending = placed(1, 600, 600, {
      carriedTrackUnsupported: true,
      facts: {
        unmeasured: true,
        unmappedRebrickable: 1,
        unmappedBrickLink: 1,
        neverProduced: 3,
        unverifiableElements: 2,
      },
    });
    expect(
      checkPlan(plan, [loose, pending], null, ON_KERNEL).issues.map((i) => [
        i.rule,
        i.severity,
        i.message,
      ]),
    ).toEqual([
      ["footprint", "error", "The reach limit must be zero or more whole mm."],
      [
        "bomMapping",
        "warning",
        "3 parts in this plan have no Rebrickable part or colour id; the parts list names them.",
      ],
      [
        "bomMapping",
        "warning",
        "1 part in this plan has no BrickLink part or colour id; the parts list names them.",
      ],
      [
        "unsupported",
        "error",
        "brick 0 isn't held: none of its anti-studs sits on a stud, and it doesn't stand on the bare table.",
      ],
      ["overlap", "error", "brick 0 overlaps brick 1."],
      [
        "roadJoin",
        "error",
        "brick 0's road doesn't continue into its neighbour on 3 edge cells: the lanes or curbs differ.",
      ],
      [
        "realElements",
        "error",
        "brick 0 uses 1 part and colour pair that was never produced: 3001 in Glow In Dark Opaque ×2.",
      ],
      [
        "realElements",
        "warning",
        "brick 0 uses 1 part and colour pair that was never produced: 3897 in White ×2 (set 2150-1 lists upn0270 in White ×2, which LDraw has no part for).",
      ],
      [
        "unsupported",
        "error",
        "brick 1 carries track that isn't held: none of that track's anti-studs sits on a stud, and it doesn't stand on the bare table.",
      ],
      ["realElements", "error", "brick 1 uses 3 part and colour pairs that were never produced."],
      [
        "realElementsUnverifiable",
        "warning",
        "brick 1 has 2 part and colour pairs that can't be checked against real elements.",
      ],
    ]);
  });
});

function elementIssues(issues: ReadonlyArray<PlanIssue>) {
  return issues
    .filter((issue) => issue.placements.length > 0)
    .map((issue) => [issue.rule, issue.severity, issue.message]);
}

function editByEdit(plan: PlanRegion, placements: ReadonlyArray<PlanPlacement>) {
  const delta = new PlanDelta();
  delta.reset();
  placements.forEach((placement, source) => {
    const { box, anchor, facts, shape = null } = placement;
    const { slot } = placement.key;
    const entry = delta.write(
      WRITE_ADD,
      MODEL_SEGMENT,
      source,
      slot,
      placement.ref,
      LABEL_NAMED,
      placement.label,
    );
    delta.chunkKey[entry] = placement.key.chunkKey;
    delta.shape[entry] = shape;
    delta.labelA[entry] = anchor?.x ?? 0;
    delta.labelB[entry] = anchor?.z ?? 0;
    delta.box.set([box.minX, 0, box.minZ, box.maxX, 0, box.maxZ], entry * BOX_STRIDE);
    const at = entry * FACT_STRIDE;
    delta.facts[at + FACT_NEVER_PRODUCED] = facts?.neverProduced ?? 0;
    delta.facts[at + FACT_SET_DRAWN_NEVER_PRODUCED] = facts?.setDrawnNeverProduced ?? 0;
    delta.facts[at + FACT_EXPLAINED_NEVER_PRODUCED] = facts?.explainedNeverProduced ?? 0;
    delta.facts[at + FACT_UNVERIFIABLE_ELEMENTS] = facts?.unverifiableElements ?? 0;
    delta.facts[at + FACT_BESIDE] = facts?.beside ?? 0;
  });
  const described = new Map(placements.map(({ ref, realElements }) => [ref, realElements ?? null]));
  const evaluation = new PlanEvaluation(ON_KERNEL);
  evaluation.describeElementsWith((ref) => described.get(ref) ?? null);
  evaluation.addRegion(plan);
  evaluation.apply(delta);
  return { issues: elementIssues(evaluation.issues(0)), counted: evaluation.issueCount(0) };
}

describe("a pinned official set's own file", () => {
  const plan = region([table("A", 0, 0, 1000, 1000)]);
  const parrotAndDog = ["2546 in Blue ×1", "92586 in Reddish Brown ×1"];
  const signStandIn =
    "3897 in White ×2 (set 4554-1 lists upn0270 in White ×2, which LDraw has no part for)";
  const station = {
    ...placed(0, 200, 200, {
      facts: { setDrawnNeverProduced: 2, explainedNeverProduced: 1 },
      realElements: {
        neverProduced: parrotAndDog,
        explained: [signStandIn],
        unverifiable: [],
        officialSet: "4554-1",
      },
    }),
    ref: "omr:4554-1",
    label: "4554-1 Metro Station (1991)",
  };
  const buildersCopy = {
    ...placed(1, 600, 600, {
      facts: { neverProduced: 2, explainedNeverProduced: 1 },
      realElements: {
        neverProduced: parrotAndDog,
        explained: [signStandIn],
        unverifiable: [],
        officialSet: null,
      },
    }),
    ref: "import:my-metro-station",
    label: "my-metro-station.mpd",
  };

  it("warns that it is drawn with pairs that were never produced and says to build it from the set, where the same pairs in a builder's own file stay an error, and a pair a set's inventory explains warns in both", () => {
    expect(elementIssues(checkPlan(plan, [station, buildersCopy], null, ON_KERNEL).issues)).toEqual(
      [
        [
          "realElements",
          "warning",
          "4554-1 Metro Station (1991) is drawn with 2 part and colour pairs that were never produced: 2546 in Blue ×1; 92586 in Reddish Brown ×1. Set 4554-1 is sold with its own parts, so build it from the set.",
        ],
        [
          "realElements",
          "warning",
          "4554-1 Metro Station (1991) uses 1 part and colour pair that was never produced: 3897 in White ×2 (set 4554-1 lists upn0270 in White ×2, which LDraw has no part for).",
        ],
        [
          "realElements",
          "error",
          "my-metro-station.mpd uses 2 part and colour pairs that were never produced: 2546 in Blue ×1; 92586 in Reddish Brown ×1.",
        ],
        [
          "realElements",
          "warning",
          "my-metro-station.mpd uses 1 part and colour pair that was never produced: 3897 in White ×2 (set 4554-1 lists upn0270 in White ×2, which LDraw has no part for).",
        ],
      ],
    );
  });

  it("lists the same rows, and counts as many, when the plan is kept edit by edit as when it is checked whole", () => {
    const whole = checkPlan(plan, [station, buildersCopy], null, ON_KERNEL).issues;
    expect(editByEdit(plan, [station, buildersCopy])).toEqual({
      issues: elementIssues(whole),
      counted: whole.length,
    });
  });

  it("still warns, without the set's number or its pairs, before the plan is told which they are", () => {
    const undescribed = placed(0, 200, 200, { facts: { setDrawnNeverProduced: 1 } });
    expect(elementIssues(checkPlan(plan, [undescribed], null, ON_KERNEL).issues)).toEqual([
      [
        "realElements",
        "warning",
        "brick 0 is drawn with 1 part and colour pair that was never produced. Its set is sold with its own parts, so build it from the set.",
      ],
    ]);
  });
});

describe("trains clear the models", () => {
  it("lists a model a train sweeps into as an error naming the train and the track, one that couldn't be proved clear as a warning, and a clearance check that couldn't run or is still running before them", () => {
    const plan = region([table("A", 0, 0, 1000, 1000)]);
    const platform = {
      ...placed(0, 200, 200),
      trainBlock: { train: "10133-1 Locomotive", piece: "a curve", proved: true },
    };
    const signal = {
      ...placed(1, 600, 600),
      trainBlock: { train: "my-log-train.ldr", piece: null, proved: false },
    };
    const clear = placed(2, 400, 400);
    const listed = (gap: TrainClearanceGap) =>
      checkPlan(plan, [platform, signal, clear], gap, ON_KERNEL).issues.map((i) => [
        i.rule,
        i.severity,
        i.placements.map((key) => key.slot),
        i.message,
      ]);
    expect(listed({ kind: "checking" })[0]).toEqual([
      "trainClearance",
      "warning",
      [],
      "Checking the trains against the models…",
    ]);
    expect(
      listed({ kind: "unchecked", reason: "the layout engine didn't load in this browser" }),
    ).toEqual([
      [
        "trainClearance",
        "warning",
        [],
        "Trains weren't checked against the models: the layout engine didn't load in this browser",
      ],
      [
        "trainClearance",
        "error",
        [0],
        "brick 0 is in the way of 10133-1 Locomotive: the train sweeps into it as it runs past on a curve.",
      ],
      [
        "trainClearance",
        "warning",
        [1],
        "brick 1 couldn't be proved clear of where my-log-train.ldr runs: a part only touches the space the train sweeps.",
      ],
    ]);
  });
});

describe("verdicts still pending on a model that carries its own track", () => {
  it("count against the plan the model stands in, not against the other plans", () => {
    const evaluation = new PlanEvaluation(ON_KERNEL);
    evaluation.addRegion(region([table("A", 0, 0, 1000, 1000)]));
    evaluation.addRegion(
      region([table("B", 0, 0, 1000, 1000)], { id: "other", originChunkX: 100 }),
    );
    const delta = new PlanDelta();
    delta.reset();
    const entry = delta.write(WRITE_ADD, MODEL_SEGMENT, 0, 0, "own-track", 0, "own track");
    delta.box.set([400, 0, 400, 800, 24, 800], entry * BOX_STRIDE);
    delta.carried[entry] = {
      outlines: [],
      bodyBox: null,
      runs: carriedRuns({ frame: new Float64Array(12), runs: new Float64Array(0) }),
    };
    evaluation.apply(delta);

    expect([evaluation.pendingRuns(0), evaluation.pendingRuns(1)]).toEqual([1, 0]);
  });
});
