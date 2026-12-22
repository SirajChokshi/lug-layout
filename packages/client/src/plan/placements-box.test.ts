import { NO_ROW, type LduRect, type TableTop } from "@brr/domain";
import { describe, expect, it } from "vitest";
import { tablesAroundTheirModels } from "./placements-box.ts";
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

describe("tablesAroundTheirModels", () => {
  it.each(CASES)("$name", ({ tables, models, fitted }) => {
    const [first] = tables;
    if (!first) throw new Error("a case needs a table");
    expect(tablesAroundTheirModels(placements(models), tables).get(first.id)).toEqual(fitted);
  });
});
