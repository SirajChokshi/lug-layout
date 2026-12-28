import { CHUNK_LDU, mmFromLdu } from "@brr/math";
import type { LduRect, PlanChange, PlanState, PlanTable } from "@brr/domain";
import { expect, it } from "vitest";
import { REASON, SUBJECT } from "./outcome-codes.ts";
import { planEditOutcome, type PlanBox } from "./plan-outcome.ts";

const MANY_MODELS = 1_000;
const ORIGIN_X = 2 * CHUNK_LDU;
const ORIGIN_Z = -CHUNK_LDU;

const OLD_PLACE: LduRect = { minX: 0, minZ: 0, maxX: 1280, maxZ: 640 };
const NEW_PLACE: LduRect = { minX: 2560, minZ: 0, maxX: 3840, maxZ: 640 };
const NEIGHBOUR: LduRect = { minX: 1280, minZ: 0, maxX: 2560, maxZ: 640 };

function tableAt(number: number, { minX, minZ, maxX, maxZ }: LduRect): PlanTable {
  return {
    id: `plan-table-${number}`,
    number,
    name: `Table ${number}`,
    rect: {
      x: mmFromLdu(minX),
      z: mmFromLdu(minZ),
      width: mmFromLdu(maxX - minX),
      depth: mmFromLdu(maxZ - minZ),
    },
    heightMm: 750,
  };
}

function hall(tables: ReadonlyArray<PlanTable>): PlanState {
  return {
    regions: [
      {
        id: "plan",
        name: "Hall",
        originChunkX: 2,
        originChunkZ: -1,
        footprint: {
          roomWidthMm: 4000,
          roomDepthMm: 4000,
          rooms: [],
          tables,
          obstacles: [],
          aisles: [],
        },
        maxOverhangMm: 0,
        maxReachMm: 700,
      },
    ],
    activePlanId: "plan",
    tableTypes: [],
  };
}

function movedAside(watched: (table: PlanTable) => PlanTable = (table) => table): PlanChange {
  const neighbour = watched(tableAt(2, NEIGHBOUR));
  return {
    before: hall([watched(tableAt(1, OLD_PLACE)), neighbour]),
    after: hall([watched(tableAt(1, NEW_PLACE)), neighbour]),
  };
}

function modelAt(id: string, x: number): PlanBox {
  const minX = ORIGIN_X + x;
  return {
    subject: { kind: SUBJECT.placement, id },
    minX,
    minZ: ORIGIN_Z + 160,
    maxX: minX + 320,
    maxZ: ORIGIN_Z + 480,
  };
}

it("names the models a moved table leaves on no table: not one still standing on its neighbour, nor one that only touched its edge", () => {
  const onMoved = modelAt("on the moved table", 320);
  const insideEdge = modelAt("inside the moved table's edge", 0);
  const models = [
    onMoved,
    modelAt("across both tables", 1120),
    modelAt("flush against the moved table", -320),
    modelAt("on the neighbour", 1600),
    insideEdge,
  ];

  expect(planEditOutcome(movedAside(), models)).toEqual({
    action: { name: "Move", done: "Moved" },
    changes: [
      { kind: "moved", subject: { kind: SUBJECT.table, id: "plan-table-1", name: "Table 1" } },
    ],
    reasons: [{ code: REASON.leftOffTables, subjects: [onMoved.subject, insideEdge.subject] }],
  });
});

function sizesReadFor(count: number): number {
  let read = 0;
  const change = movedAside((table) => ({
    ...table,
    get rect() {
      read++;
      return table.rect;
    },
  }));
  const models = Array.from({ length: count }, (_, n) => modelAt(`model ${n}`, 320));
  expect(planEditOutcome(change, models)?.reasons[0]?.subjects).toHaveLength(count);
  return read;
}

it("reads the tables' sizes as often for a thousand models as for one", () => {
  expect(sizesReadFor(MANY_MODELS)).toBe(sizesReadFor(1));
});
