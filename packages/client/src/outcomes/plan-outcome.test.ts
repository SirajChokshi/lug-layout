import { mmFromLdu } from "@brr/math";
import type { LduRect, PlanChange, PlanState, PlanTable } from "@brr/domain";
import { expect, it } from "vitest";
import { REASON, SUBJECT } from "./outcome-codes.ts";
import { planEditOutcome, type PlanBox } from "./plan-outcome.ts";

const MANY_MODELS = 1_000;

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
        originChunkX: 0,
        originChunkZ: 0,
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

function movedAside(): { readonly change: PlanChange; readonly sizesRead: () => number } {
  let read = 0;
  const watched = (table: PlanTable): PlanTable => ({
    ...table,
    get rect() {
      read++;
      return table.rect;
    },
  });
  const neighbour = watched(tableAt(2, NEIGHBOUR));
  const change = {
    before: hall([watched(tableAt(1, OLD_PLACE)), neighbour]),
    after: hall([watched(tableAt(1, NEW_PLACE)), neighbour]),
  };
  return { change, sizesRead: () => read };
}

function modelAt(id: string, minX: number): PlanBox {
  return { subject: { kind: SUBJECT.placement, id }, minX, minZ: 160, maxX: minX + 320, maxZ: 480 };
}

it("names the models a moved table leaves on no table: not one still standing on its neighbour, nor one that only touched its edge", () => {
  const { change } = movedAside();
  const models = [
    modelAt("on the moved table", 320),
    modelAt("across both tables", 1120),
    modelAt("flush against the moved table", -320),
    modelAt("on the neighbour", 1600),
    modelAt("inside the moved table's edge", 0),
  ];

  expect(planEditOutcome(change, models)).toEqual({
    action: { name: "Move", done: "Moved" },
    changes: [
      { kind: "moved", subject: { kind: SUBJECT.table, id: "plan-table-1", name: "Table 1" } },
    ],
    reasons: [
      {
        code: REASON.leftOffTables,
        subjects: [models[0]?.subject, models[4]?.subject],
      },
    ],
  });
});

function sizesReadFor(count: number): number {
  const { change, sizesRead } = movedAside();
  const models = Array.from({ length: count }, (_, n) => modelAt(`model ${n}`, 320));
  const left = planEditOutcome(change, models)?.reasons[0]?.subjects;
  expect(left).toHaveLength(count);
  return sizesRead();
}

it("reads the tables' sizes as often for a thousand models as for one", () => {
  expect(sizesReadFor(MANY_MODELS)).toBe(sizesReadFor(1));
});
