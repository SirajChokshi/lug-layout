import {
  BASE_LAYER,
  decodeWorldManifest,
  worldDocument,
  type PlanRecordV2,
  type WorldDocument,
} from "@brr/schema/world";
import { describe, expect, it } from "vitest";
import goldenManifest from "../../../test-fixtures/world-schema/v2/manifest.json" with { type: "json" };
import {
  NO_PLANS,
  PLAN_LAYER_NAME,
  planRecord,
  planStateOf,
  withPlanState,
} from "./plan-document.ts";

function goldenDocument(): WorldDocument {
  const manifest = decodeWorldManifest(goldenManifest, "manifest");
  if (!manifest.ok) throw new Error("the golden v2 manifest doesn't decode");
  return worldDocument(manifest.value);
}

const NOTES_LAYER = {
  id: 1,
  name: "Labels",
  kind: "notes",
  visible: true,
  locked: false,
  opacity: 80,
} as const;

const SHOW_FLOOR = {
  id: "plan-1",
  name: "Show floor",
  originChunkX: -2,
  originChunkZ: 0,
  maxOverhangMm: 0,
  maxReachMm: 700,
  footprint: {
    roomWidthMm: 4800,
    roomDepthMm: 3000,
    rooms: [],
    tables: [
      {
        id: "table-2",
        number: 1,
        name: "Table 1",
        rect: { x: 0, z: 0, width: 1524, depth: 762 },
        heightMm: 750,
      },
    ],
    obstacles: [],
    aisles: [],
  },
};

function table(id: string, number: number, x: number) {
  return {
    id,
    number,
    name: `Table ${number}`,
    rect: { x, z: 0, width: 768, depth: 768 },
    heightMm: 750,
  };
}

function venueLists({ rooms, obstacles, aisles }: PlanRecordV2["footprint"]) {
  return { rooms, obstacles, aisles };
}

describe("plan document", () => {
  it("writes the golden v2 world's plans, plan layer and active plan back exactly as it read them", () => {
    const document = goldenDocument();
    const state = planStateOf(document);
    if (!state.ok) throw new Error("the golden world's plans don't read");

    expect(withPlanState(document, state.value)).toEqual(document);
  });

  it("saves plans onto a plan layer still listed when the plan layer the world opened with was removed, whether or not its id now names another layer", () => {
    const opened = withPlanState(
      { layers: [BASE_LAYER, NOTES_LAYER] },
      { ...NO_PLANS, regions: [SHOW_FLOOR] },
    );
    const gone = opened.plans?.[0]?.layer ?? -1;
    const kept = opened.layers.filter((layer) => layer.id !== gone);
    const reused = [{ ...NOTES_LAYER, id: gone, name: "Scenery", kind: "parts" as const }, ...kept];
    const later = { ...NOTES_LAYER, id: gone + 1, name: "More tables", kind: "plan" as const };
    const state = { ...NO_PLANS, regions: [SHOW_FLOOR] };
    const saved = [kept, reused, [...reused, later]].map((layers) => {
      const document = withPlanState({ ...opened, layers }, state);
      const layer = document.plans?.[0]?.layer;
      return document.layers.find((row) => row.id === layer)?.kind;
    });

    expect(saved).toEqual(["plan", "plan", "plan"]);
    expect(withPlanState({ ...opened, layers: [...reused, later] }, state).plans?.[0]?.layer).toBe(
      later.id,
    );
  });

  it("puts a world's first plan on a new Tables layer under the others with the lowest free id, and keeps that layer once its plans are gone", () => {
    const document: WorldDocument = { layers: [BASE_LAYER, NOTES_LAYER] };

    const planned = withPlanState(document, {
      regions: [SHOW_FLOOR],
      activePlanId: null,
      tableTypes: [],
    });
    const cleared = withPlanState(planned, NO_PLANS);

    expect({ planned, cleared }).toEqual({
      planned: {
        layers: [
          {
            id: 2,
            name: PLAN_LAYER_NAME,
            kind: "plan",
            visible: true,
            locked: false,
            opacity: 100,
          },
          BASE_LAYER,
          NOTES_LAYER,
        ],
        plans: [
          {
            name: "Show floor",
            originChunkX: -2,
            originChunkZ: 0,
            maxOverhangMm: 0,
            maxReachMm: 700,
            footprint: {
              roomWidthMm: 4800,
              roomDepthMm: 3000,
              tables: [
                {
                  name: "Table 1",
                  number: 1,
                  rect: { x: 0, z: 0, width: 1524, depth: 762 },
                  heightMm: 750,
                },
              ],
              obstacles: [],
            },
            layer: 2,
          },
        ],
      },
      cleared: { layers: planned.layers },
    });
  });

  it("keeps who brings a table and who minds an aisle in the world, and leaves both out of a plan file, which has no builders", () => {
    const document = goldenDocument();
    const owned = {
      ...SHOW_FLOOR,
      footprint: {
        ...SHOW_FLOOR.footprint,
        tables: SHOW_FLOOR.footprint.tables.map((known) => ({ ...known, owner: 1 })),
        aisles: [
          {
            id: "aisle-1",
            name: "Crew",
            side: "crew" as const,
            rect: { x: 0, z: 800, width: 1524, depth: 600 },
            owner: 0,
          },
        ],
      },
    };
    const saved = withPlanState(document, {
      regions: [owned],
      activePlanId: null,
      tableTypes: [],
    });
    const reopened = planStateOf(saved);
    if (!reopened.ok) throw new Error("the saved plan doesn't reopen");
    const [region] = reopened.value.regions;

    expect(region?.footprint.tables[0]?.owner).toBe(1);
    expect(region?.footprint.aisles[0]?.owner).toBe(0);
    expect(JSON.stringify(planRecord(owned))).not.toContain("owner");
  });

  it("keeps a table library in a world with no plans, and leaves it out once the library is empty", () => {
    const document: WorldDocument = { layers: [BASE_LAYER] };
    const club = {
      id: 3,
      name: "Club 6ft",
      widthMm: 1830,
      depthMm: 760,
      heightMm: 750,
      color: "#c8a165",
      owned: 4,
    };

    const kept = withPlanState(document, { ...NO_PLANS, tableTypes: [club] });

    expect(kept).toEqual({ layers: [BASE_LAYER], tableTypes: [club] });
    expect(planStateOf(kept)).toEqual({ ok: true, value: { ...NO_PLANS, tableTypes: [club] } });
    expect(withPlanState(kept, NO_PLANS)).toEqual(document);
  });

  it("reads an obstacle with no kind as a pillar, and gives a plan file the same rooms, aisles and obstacle kinds the world holds", () => {
    const document = goldenDocument();
    const state = planStateOf(document);
    const region = state.ok ? state.value.regions[0] : undefined;
    const stored = document.plans?.[0]?.footprint;
    if (!region || !stored) throw new Error("the golden world's plan doesn't read");

    expect(region.footprint.obstacles.map((obstacle) => obstacle.kind)).toEqual([
      "pillar",
      "door",
      "power",
    ]);
    expect(venueLists(planRecord(region).footprint)).toEqual(venueLists(stored));
  });

  it("keeps a world's joined tables by number, its marked ends and its isolated loops, and gives a plan file, whose tables carry no number, the same pairs by each table's place in its list", () => {
    const isolatedLoops = [
      {
        pieces: [
          [-1279.9517464892579, 0, -160, -480.0482535107422, 56, 640],
          [-480, 0, -160, 320, 56, 640],
        ] as const,
      },
    ];
    const markedEnds = [
      { x: -1280, z: 1920.2843137254902, kind: "continues" as const },
      { x: -640, z: 1920, kind: "dead-end" as const },
    ];
    const corner = {
      ...SHOW_FLOOR,
      footprint: {
        ...SHOW_FLOOR.footprint,
        tables: [table("a", 1, 0), table("b", 4, 768), table("c", 2, 1536)],
        joinedTables: [
          [1, 4],
          [2, 4],
        ] as const,
        markedEnds,
        isolatedLoops,
      },
    };

    const world = withPlanState({ layers: [BASE_LAYER] }, { ...NO_PLANS, regions: [corner] });
    const reopened = planStateOf(world);
    const file = planRecord(corner).footprint;

    expect({
      world: world.plans?.[0]?.footprint.joinedTables,
      reopened: reopened.ok && reopened.value.regions[0]?.footprint,
      file: [file.joinedTables, file.markedEnds, file.isolatedLoops],
    }).toEqual({
      world: [
        [1, 4],
        [2, 4],
      ],
      reopened: expect.objectContaining({
        joinedTables: corner.footprint.joinedTables,
        markedEnds,
        isolatedLoops,
      }),
      file: [
        [
          [1, 2],
          [2, 3],
        ],
        markedEnds,
        isolatedLoops,
      ],
    });
  });

  it("reopens a world whose stored table numbers disagree with its table names with each table numbered by its name", () => {
    const mismatched = {
      ...SHOW_FLOOR,
      footprint: {
        ...SHOW_FLOOR.footprint,
        tables: [
          { ...table("a", 1, 0), name: "Table 3" },
          { ...table("b", 2, 768), name: "Yard" },
          { ...table("c", 3, 1536), name: "Table 1" },
        ],
        joinedTables: [[1, 2]] as const,
      },
    };
    const world = withPlanState({ layers: [BASE_LAYER] }, { ...NO_PLANS, regions: [mismatched] });
    const reopened = planStateOf(world);
    const footprint = reopened.ok ? reopened.value.regions[0]?.footprint : undefined;

    expect({
      tables: footprint?.tables.map(({ number, name }) => [number, name]),
      joined: footprint?.joinedTables,
    }).toEqual({
      tables: [
        [3, "Table 3"],
        [2, "Yard"],
        [1, "Table 1"],
      ],
      joined: [[2, 3]],
    });
  });

  it("refuses plans that lie on more than one plan layer, which the editor would merge on its next save", () => {
    const document = goldenDocument();
    const [plan] = document.plans ?? [];
    if (!plan) throw new Error("the golden world has no plan");
    const split: WorldDocument = {
      ...document,
      layers: [...document.layers, { ...NOTES_LAYER, id: 7, kind: "plan" }],
      plans: [plan, { ...plan, name: "Yard", layer: 7 }],
    };

    expect(planStateOf(split)).toEqual({
      ok: false,
      issues: [
        {
          path: "plans.1.layer",
          message:
            "lies on another plan layer than the first plan, which this editor can't keep yet",
        },
      ],
    });
  });
});
