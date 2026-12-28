import { NO_ROW, type LduRect, type TableTop } from "@brr/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { runJudge } from "../edit/run-frame-judge.ts";
import { serveRunFramesInTests } from "../edit/run-frame-judge.test-support.ts";
import { decodeTableFits, encodeTableFits, type FitPlan } from "./placements-box.ts";
import type { PlanPlacementsView } from "./plan-service.ts";

function rect(minX: number, minZ: number, maxX: number, maxZ: number): LduRect {
  return { minX, minZ, maxX, maxZ };
}

function table(number: number, surface: LduRect, typeId?: number): TableTop {
  return {
    id: `plan-0-table-${number}`,
    number,
    name: `Table ${number}`,
    heightMm: 750,
    ...(typeId === undefined ? {} : { typeId }),
    surface,
    studs: { rect: surface, studsWide: 0, studsDeep: 0 },
  };
}

function placements(boxes: ReadonlyArray<LduRect>): PlanPlacementsView {
  const at = (row: number, side: keyof LduRect): number => boxes[row]?.[side] ?? Number.NaN;
  return {
    first: () => (boxes.length > 0 ? 0 : NO_ROW),
    next: (row) => (row + 1 < boxes.length ? row + 1 : NO_ROW),
    segmentOf: () => "model",
    sourceOf: (row) => row,
    refOf: () => "model",
    nameOf: () => "model",
    labelOf: () => "model",
    plainLabelOf: () => "model",
    keyOf: () => {
      throw new Error("fitting a table reads no key");
    },
    minX: (row) => at(row, "minX"),
    minY: () => 0,
    minZ: (row) => at(row, "minZ"),
    maxX: (row) => at(row, "maxX"),
    maxY: () => 0,
    maxZ: (row) => at(row, "maxZ"),
  };
}

interface FitCase {
  readonly name: string;
  readonly tables: ReadonlyArray<TableTop>;
  readonly models: ReadonlyArray<LduRect>;
  readonly obstacles?: ReadonlyArray<LduRect>;
  readonly rooms?: ReadonlyArray<LduRect>;
  readonly otherPlan?: {
    readonly tables: ReadonlyArray<TableTop>;
    readonly rooms: ReadonlyArray<LduRect>;
  };
  readonly fitted: LduRect | null;
}

const LEFT = table(1, rect(0, 0, 480, 320));
const RIGHT = table(2, rect(480, 0, 960, 320));
const WIDE = table(1, rect(0, 0, 1280, 960));

const CASES: ReadonlyArray<FitCase> = [
  {
    name: "a model mostly on the neighbour is not counted",
    tables: [WIDE, table(2, rect(960, 0, 1920, 960))],
    models: [rect(100, 100, 300, 300), rect(1100, 100, 1500, 300)],
    fitted: rect(0, 0, 320, 320),
  },
  {
    name: "a model beside the table is not counted",
    tables: [WIDE],
    models: [rect(100, 100, 300, 300), rect(1300, 100, 1500, 300)],
    fitted: rect(0, 0, 320, 320),
  },
  {
    name: "the table rounds out to the 8-stud grid",
    tables: [WIDE],
    models: [rect(170, 30, 330, 200), rect(200, 150, 500, 470)],
    fitted: rect(160, 0, 640, 480),
  },
  {
    name: "an edge stops flush at the neighbour beside it",
    tables: [table(1, rect(0, 0, 400, 320)), RIGHT],
    models: [rect(100, 40, 500, 300)],
    fitted: rect(0, 0, 480, 320),
  },
  {
    name: "the table stays on its own side of a neighbour under a model across both",
    tables: [table(1, rect(-640, -160, -160, 160)), table(2, rect(-160, -80, 0, 80))],
    models: [rect(-320, -320, 320, 320)],
    fitted: rect(-320, -320, -160, 320),
  },
  {
    name: "neighbours on the same side stop the table the same way in either order",
    tables: [
      table(1, rect(0, 0, 480, 480)),
      table(2, rect(480, -160, 640, 160)),
      table(3, rect(480, 320, 640, 640)),
    ],
    models: [rect(60, 20, 660, 500)],
    fitted: rect(0, 0, 480, 640),
  },
  {
    name: "a table already overlapping its neighbour keeps the cut on its own surface",
    tables: [table(1, rect(0, 0, 400, 320)), table(2, rect(300, 0, 500, 320))],
    models: [rect(100, 40, 900, 280)],
    fitted: rect(0, 0, 300, 320),
  },
  {
    name: "a room that leaves none of the table's own surface gives none",
    tables: [table(1, rect(0, 0, 640, 320))],
    models: [rect(0, 40, 100, 280)],
    rooms: [rect(480, 0, 1000, 320)],
    fitted: null,
  },
  {
    name: "an edge stops flush at an obstacle or aisle",
    tables: [table(1, rect(0, 0, 320, 320))],
    models: [rect(0, 0, 400, 320)],
    obstacles: [rect(400, -160, 480, 480)],
    fitted: rect(0, 0, 400, 320),
  },
  {
    name: "an edge stops at the wall of the room",
    tables: [table(1, rect(0, 0, 320, 320))],
    models: [rect(0, 0, 400, 320)],
    rooms: [rect(-160, -160, 400, 480)],
    fitted: rect(0, 0, 400, 320),
  },
  {
    name: "the table reaches into an adjoining room as far as the rooms' union goes",
    tables: [table(1, rect(-320, -320, 0, 320))],
    models: [rect(-320, -320, 320, 320)],
    rooms: [rect(-640, -320, 0, 320), rect(0, -320, 640, 200)],
    fitted: rect(-320, -320, 320, 200),
  },
  {
    name: "a neighbour at the corner stops only one edge",
    tables: [table(1, rect(-640, -640, 160, 160)), table(2, rect(160, 160, 640, 640))],
    models: [rect(-320, -320, 320, 320)],
    fitted: rect(-320, -320, 160, 320),
  },
  {
    name: "another plan's room walls don't hold this table",
    tables: [table(1, rect(0, 0, 320, 320))],
    models: [rect(0, 0, 400, 320)],
    otherPlan: { tables: [table(2, rect(2000, 2000, 2480, 2320))], rooms: [rect(0, 0, 320, 320)] },
    fitted: rect(0, 0, 480, 320),
  },
  {
    name: "a library table gives none",
    tables: [table(1, rect(0, 0, 1280, 960), 1)],
    models: [rect(100, 100, 300, 300)],
    fitted: null,
  },
  {
    name: "a table that already fits gives none",
    tables: [LEFT, RIGHT],
    models: [rect(0, 0, 480, 320)],
    fitted: null,
  },
  {
    name: "a fit that would lie inside an overlapping table gives none",
    tables: [table(1, rect(0, 0, 400, 400)), table(2, rect(100, 100, 500, 500))],
    models: [rect(200, 200, 260, 260)],
    fitted: null,
  },
];

async function fit(models: ReadonlyArray<LduRect>, plans: ReadonlyArray<FitPlan>) {
  const output = await runJudge.fitSurfaces(encodeTableFits(placements(models), plans));
  if (output === null) throw new Error("the layout worker returned no table fit");
  return decodeTableFits(
    plans.flatMap((plan) => plan.tables),
    output,
  );
}

describe("fitting tables to models", () => {
  beforeAll(() => serveRunFramesInTests());

  it.each(CASES)("$name", async ({ tables, models, obstacles, rooms, otherPlan, fitted }) => {
    const [first] = tables;
    if (!first) throw new Error("a case needs a table");
    const others = otherPlan ? [{ ...otherPlan, obstacles: [] }] : [];
    const plan = { tables, obstacles: obstacles ?? [], rooms: rooms ?? [] };
    expect((await fit(models, [plan, ...others])).get(first.id) ?? null).toEqual(fitted);
    expect(
      (await fit(models, [{ ...plan, tables: tables.toReversed() }, ...others])).get(first.id) ??
        null,
    ).toEqual(fitted);
  });
});
