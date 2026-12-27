import type { PlanRegion, PlanTable, TableType } from "@brr/domain";
import { expect, it } from "vitest";
import { tablesBroughtBy } from "./brought-tables.ts";

const ANA = 0;
const BO = 1;

const FOLDING: TableType = {
  id: 3,
  name: "Folding",
  widthMm: 1800,
  depthMm: 750,
  heightMm: 740,
  color: "#aa8855",
  owned: 4,
};

function table(number: number, width: number, depth: number, more: Partial<PlanTable>): PlanTable {
  return {
    id: `table-${number}`,
    number,
    name: `Table ${number}`,
    rect: { x: 0, z: 0, width, depth },
    heightMm: 740,
    ...more,
  };
}

function hall(name: string, tables: ReadonlyArray<PlanTable>): PlanRegion {
  return {
    id: name,
    name,
    originChunkX: 0,
    originChunkZ: 0,
    maxOverhangMm: 0,
    maxReachMm: 750,
    footprint: {
      roomWidthMm: 4000,
      roomDepthMm: 3000,
      rooms: [],
      tables,
      obstacles: [],
      aisles: [],
    },
  };
}

it("lists the tables a builder brings by type and size, a turned one with its straight ones", () => {
  const plan = hall("Hall", [
    table(1, 1800, 750, { typeId: FOLDING.id, owner: ANA }),
    table(2, 750, 1800, { typeId: FOLDING.id, owner: ANA }),
    table(3, 1200, 600, { owner: ANA }),
    table(4, 1200, 600, { owner: BO }),
    table(5, 1200, 600, {}),
  ]);

  expect(tablesBroughtBy([plan], [FOLDING], ANA)).toEqual([
    { what: "Folding, 180 × 75 cm, 74 cm high", names: ["Table 1", "Table 2"] },
    { what: "120 × 60 cm, 74 cm high", names: ["Table 3"] },
  ]);
  expect(tablesBroughtBy([plan], [FOLDING], null)).toEqual([
    { what: "120 × 60 cm, 74 cm high", names: ["Table 5"] },
  ]);
});

it("says which plan a table is in once the world has more than one", () => {
  const plans = [hall("Hall", [table(1, 1200, 600, { owner: BO })]), hall("Annex", [])];

  expect(tablesBroughtBy(plans, [], BO)[0]?.names).toEqual(["Table 1 in Hall"]);
});
