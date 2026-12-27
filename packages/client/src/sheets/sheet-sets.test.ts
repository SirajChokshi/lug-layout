import { Container } from "inversify";
import { expect, it } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { planEditOutcome } from "../outcomes/plan-outcome.ts";
import { decode } from "@brr/schema/decode";
import { BASE_LAYER, SheetSetRecordV2 } from "@brr/schema/world";
import { NO_PLANS, planStateOf, tableIdOf, withPlanState } from "../plan/plan-document.ts";
import { PLAN_SERVICE, SHEET_SETS } from "../tokens.ts";
import type { PlanChange } from "@brr/domain";
import { DEFAULT_OVERLAP_MM } from "./sheet-document.ts";
import type { StoredSheetSets } from "./sheet-sets.ts";

const useTestEngine = await preloadedLayoutEngine();

function container(): Container {
  const services = new Container();
  services.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(services);
  return services;
}

function sheetSets() {
  return container().get(SHEET_SETS);
}

const NEW_PLAN = { roomWidthMm: 1000, roomDepthMm: 1000, originChunkX: 0, originChunkZ: 0 };

const A3_AUTO = {
  paper: "a3",
  orientation: "auto",
  denominator: 1,
  overlapMm: DEFAULT_OVERLAP_MM,
  pixelsPerStud: "auto",
};

it("starts every plan with a main plan of its tables on one A3 page, a setup sheet per table on A4, and a table plan of the room on A3, as named layer sets", () => {
  const sets = sheetSets();
  expect(sets.sets("plan-1")).toEqual([
    {
      id: expect.any(String),
      name: "Main plan",
      content: "placements",
      area: { kind: "tables" },
      layers: [
        "room",
        "aisles",
        "tables",
        "obstacles",
        "roadway",
        "models",
        "track",
        "ramps",
        "notes",
        "dimensions",
        "numbers",
      ],
      layout: { kind: "fit", paper: "a3", orientation: "auto" },
      choices: A3_AUTO,
      format: "pdf",
    },
    {
      id: expect.any(String),
      name: "Table setup sheets",
      content: "placements",
      area: { kind: "each-table" },
      layers: [
        "room",
        "aisles",
        "tables",
        "obstacles",
        "roadway",
        "models",
        "track",
        "ramps",
        "notes",
        "dimensions",
        "numbers",
      ],
      layout: { kind: "fit", paper: "a4", orientation: "auto" },
      choices: { ...A3_AUTO, paper: "a4" },
      format: "pdf",
    },
    {
      id: expect.any(String),
      name: "Table plan",
      content: "tables",
      area: { kind: "room" },
      layers: ["room", "aisles", "tables", "obstacles", "dimensions", "table-numbers"],
      layout: { kind: "fit", paper: "a3", orientation: "auto" },
      choices: A3_AUTO,
      format: "pdf",
    },
  ]);
});

it("adds, renames, re-layers and removes a plan's sheets without touching another plan's, telling subscribers each time", () => {
  const sets = sheetSets();
  const other = sets.sets("plan-2");
  let told = 0;
  const unsubscribe = sets.subscribe(() => told++);
  const yard = sets.add("plan-1");
  sets.update("plan-1", yard.id, {
    name: "Yard plan",
    layers: ["numbers", "track", "room", "track"],
    layout: { kind: "fit", paper: "letter", orientation: "landscape" },
  });
  const [main, perTable, tables] = sets.sets("plan-1");
  if (!main || !perTable || !tables) throw new Error("the defaults are there");
  sets.remove("plan-1", perTable.id);
  sets.remove("plan-1", tables.id);
  unsubscribe();
  sets.update("plan-1", main.id, { format: "svg" });

  expect(
    sets
      .sets("plan-1")
      .map(({ name, layers, layout, format }) => ({ name, layers, layout, format })),
  ).toEqual([
    { name: "Main plan", layers: main.layers, layout: main.layout, format: "svg" },
    {
      name: "Yard plan",
      layers: ["room", "track", "numbers"],
      layout: { kind: "fit", paper: "letter", orientation: "landscape" },
      format: "pdf",
    },
  ]);
  expect(yard.name).toBe("Sheet 4");
  expect(sets.sets("plan-2")).toEqual(other);
  expect({ told, version: sets.version() }).toEqual({ told: 4, version: 5 });
  expect(() => sets.update("plan-1", "no-such-sheet", { name: "x" })).toThrow(
    "no sheet set no-such-sheet",
  );
});

it("brings a world's stored sheet sets back with the area each one prints, and gives a set stored before sheets had areas the area its kind of sheet starts with", async () => {
  const saved: StoredSheetSets[] = [];
  const first = sheetSets();
  first.showWorld({
    load: () => Promise.resolve(null),
    save: (record) => saved.push(record),
    refused: () => undefined,
  });
  await expectWhenNotified(first, () => expect(first.loading()).toBe(false));
  const [, perTable] = first.sets("plan-0");
  if (!perTable) throw new Error("the defaults are there");
  first.update("plan-0", perTable.id, { name: "Crew sheets" });
  const yard = first.add("plan-0");
  first.update("plan-0", yard.id, {
    name: "Yard table",
    area: { kind: "table", tableId: tableIdOf("plan-0", 2) },
  });
  const stored = saved.at(-1);
  if (!stored) throw new Error("the edits were stored");
  const storedBeforeAreas = (stored.plans["plan-0"] ?? [])
    .filter((set) => set.name === "Main plan" || set.name === "Table plan")
    .map(({ area: _area, ...set }) => set);
  const second = sheetSets();
  second.showWorld({
    load: () =>
      Promise.resolve({ ...stored, plans: { ...stored.plans, "plan-1": storedBeforeAreas } }),
    save: () => undefined,
    refused: () => undefined,
  });
  await expectWhenNotified(second, () => expect(second.loading()).toBe(false));
  const areas = (planId: string) => second.sets(planId).map(({ name, area }) => ({ name, area }));

  expect({ "plan-0": areas("plan-0"), "plan-1": areas("plan-1") }).toEqual({
    "plan-0": [
      { name: "Main plan", area: { kind: "tables" } },
      { name: "Crew sheets", area: { kind: "each-table" } },
      { name: "Table plan", area: { kind: "room" } },
      { name: "Yard table", area: { kind: "table", tableId: "plan-0-table-2" } },
    ],
    "plan-1": [
      { name: "Main plan", area: { kind: "tables" } },
      { name: "Table plan", area: { kind: "room" } },
    ],
  });
});

it("opens a plan whose sheets were all deleted with no sheets, and one whose stored sheets can't be read with the three it starts with", async () => {
  const saved: StoredSheetSets[] = [];
  const first = sheetSets();
  first.showWorld({
    load: () => Promise.resolve(null),
    save: (record) => saved.push(record),
    refused: () => undefined,
  });
  await expectWhenNotified(first, () => expect(first.loading()).toBe(false));
  for (const set of first.sets("plan-0")) first.remove("plan-0", set.id);
  const stored = saved.at(-1);
  if (!stored) throw new Error("the deletes were stored");
  const second = sheetSets();
  second.showWorld({
    load: () =>
      Promise.resolve({ ...stored, plans: { ...stored.plans, "plan-1": [{ name: "Torn" }] } }),
    save: () => undefined,
    refused: () => undefined,
  });
  await expectWhenNotified(second, () => expect(second.loading()).toBe(false));
  const names = (planId: string) => second.sets(planId).map((set) => set.name);

  expect({ allDeleted: names("plan-0"), unreadable: names("plan-1") }).toEqual({
    allDeleted: [],
    unreadable: ["Main plan", "Table setup sheets", "Table plan"],
  });
});

it("keeps a world's sheets in view, each with its own id, while another tab's save reloads that world, and then shows the sheets it saved", async () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const sets = services.get(SHEET_SETS);
  const planId = plans.createPlan({ name: "Hall", ...NEW_PLAN });
  const saved: StoredSheetSets[] = [];
  sets.showWorld({
    load: () => Promise.resolve(null),
    save: (record) => saved.push(record),
    refused: () => undefined,
  });
  await expectWhenNotified(sets, () => expect(sets.loading()).toBe(false));
  sets.update(planId, sets.add(planId).id, { name: "Yard sheet" });
  const stored = saved.at(-1);
  const yard = stored?.plans[planId]?.at(-1);
  if (!stored || !yard) throw new Error("the yard sheet was stored");
  const shown = () => sets.sets(planId).map(({ id, name }) => ({ id, name }));
  const before = shown();
  const reloaded = Promise.withResolvers<StoredSheetSets>();

  plans.reload({ regions: plans.plans(), activePlanId: planId, tableTypes: [] });
  const reopened = { loading: sets.loading(), reloading: sets.reloading(), shown: shown() };
  sets.showWorld({ load: () => reloaded.promise, save: () => undefined, refused: () => undefined });
  const loadingSaved = { loading: sets.loading(), reloading: sets.reloading(), shown: shown() };
  reloaded.resolve({
    ...stored,
    plans: { [planId]: [...(stored.plans[planId] ?? []), { ...yard, name: "Crew sheet" }] },
  });
  await expectWhenNotified(sets, () => expect(sets.sets(planId)).toHaveLength(before.length + 1));

  const landed = { reloading: sets.reloading(), shown: shown() };

  expect({ reopened, loadingSaved, landed }).toEqual({
    reopened: { loading: false, reloading: true, shown: before },
    loadingSaved: { loading: false, reloading: true, shown: before },
    landed: {
      reloading: false,
      shown: [...before, { id: expect.any(String), name: "Crew sheet" }],
    },
  });
  expect({
    names: before.map(({ name }) => name),
    distinctIds: new Set(landed.shown.map(({ id }) => id)).size,
  }).toEqual({
    names: ["Main plan", "Table setup sheets", "Table plan", "Yard sheet"],
    distinctIds: landed.shown.length,
  });
});

it("keeps each plan's sheets with it when an earlier plan is deleted, the delete undone and redone, and opens a world's plans with fresh sheets", () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const sets = services.get(SHEET_SETS);
  const changes: Array<PlanChange> = [];
  plans.onEdit((change) => changes.push(change));
  const ids = ["Yard", "Station", "Harbour"].map((name) => plans.createPlan({ name, ...NEW_PLAN }));
  const station = sets.add(ids[1] ?? "").id;
  const harbour = sets.add(ids[2] ?? "").id;
  const shown = () =>
    plans.plans().map((plan) => ({
      name: plan.name,
      id: plan.id,
      own: sets
        .sets(plan.id)
        .map((set) => set.id)
        .filter((id) => id === station || id === harbour),
    }));

  plans.removePlan(ids[1] ?? "");
  const deleted = changes.at(-1);
  const afterDelete = shown();
  if (deleted) plans.restore(deleted.before);
  const afterUndo = shown();
  if (deleted) plans.restore(deleted.after);
  const afterRedo = shown();
  plans.open({ regions: plans.plans(), activePlanId: null, tableTypes: [] });

  const yard = { name: "Yard", id: "plan-0", own: [] };
  expect(ids).toEqual(["plan-0", "plan-1", "plan-2"]);
  expect({ afterDelete, afterUndo, afterRedo }).toEqual({
    afterDelete: [yard, { name: "Harbour", id: "plan-1", own: [harbour] }],
    afterUndo: [
      yard,
      { name: "Station", id: "plan-1", own: [station] },
      { name: "Harbour", id: "plan-2", own: [harbour] },
    ],
    afterRedo: [yard, { name: "Harbour", id: "plan-1", own: [harbour] }],
  });
  expect(shown().flatMap((plan) => plan.own)).toEqual([]);
});

it("saves a plan's changed sheets with it when an earlier plan is deleted, when it is deleted itself, and when each delete is undone, and saves none once a world's plans are opened", () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const sets = services.get(SHEET_SETS);
  const changes: Array<PlanChange> = [];
  plans.onEdit((change) => changes.push(change));
  const ids = ["Yard", "Station", "Harbour"].map((name) => plans.createPlan({ name, ...NEW_PLAN }));
  sets.add(ids[2] ?? "");
  const saved = () =>
    plans.plans().map((plan) => [plan.name, sets.records(plan.id)?.length ?? 0] as const);
  const undoLast = () => {
    const last = changes.at(-1);
    if (last) plans.restore(last.before);
  };

  plans.removePlan(ids[1] ?? "");
  const earlierDeleted = saved();
  undoLast();
  const earlierBack = saved();
  plans.removePlan(ids[2] ?? "");
  const itselfDeleted = saved();
  undoLast();
  const itselfBack = saved();
  plans.open({ regions: plans.plans(), activePlanId: null, tableTypes: [] });

  expect({ earlierDeleted, earlierBack, itselfDeleted, itselfBack, opened: saved() }).toEqual({
    earlierDeleted: [
      ["Yard", 0],
      ["Harbour", 4],
    ],
    earlierBack: [
      ["Yard", 0],
      ["Station", 0],
      ["Harbour", 4],
    ],
    itselfDeleted: [
      ["Yard", 0],
      ["Station", 0],
    ],
    itselfBack: [
      ["Yard", 0],
      ["Station", 0],
      ["Harbour", 4],
    ],
    opened: [
      ["Yard", 0],
      ["Station", 0],
      ["Harbour", 0],
    ],
  });
});

it("writes each sheet's area into its plan's record, the room left out and one table by its place in the plan's list, and gives a plan restored from the record the same areas on its own tables", () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const sets = services.get(SHEET_SETS);
  const threeTables = (name: string) => {
    const planId = plans.createPlan({ name, ...NEW_PLAN });
    const tables = [0, 1, 2].map((i) =>
      plans.addTable(planId, {
        name: `Table ${i + 1}`,
        rect: { x: i * 300, z: 0, width: 300, depth: 300 },
        heightMm: 750,
      }),
    );
    return { planId, tables };
  };
  const hall = threeTables("Hall");
  const reopened = threeTables("Reopened hall");
  const [room, tables, each, second] = [0, 1, 2, 3].map(() => sets.add(hall.planId));
  if (!room || !tables || !each || !second) throw new Error("the sheets were added");
  sets.update(hall.planId, room.id, { name: "Room", area: { kind: "room" } });
  sets.update(hall.planId, tables.id, { name: "Tables", area: { kind: "tables" } });
  sets.update(hall.planId, each.id, { name: "Each table", area: { kind: "each-table" } });
  sets.update(hall.planId, second.id, {
    name: "Second table",
    area: { kind: "table", tableId: hall.tables[1] ?? "" },
  });

  const records = (sets.records(hall.planId) ?? []).slice(-4);
  sets.restore(reopened.planId, records);

  expect({
    written: records.map((record) => [record.name, record.area]),
    restored: sets
      .sets(reopened.planId)
      .map(({ name, area }) => [name, area])
      .slice(-4),
  }).toEqual({
    written: [
      ["Room", undefined],
      ["Tables", { kind: "tables" }],
      ["Each table", { kind: "each-table" }],
      ["Second table", { kind: "table", table: 2 }],
    ],
    restored: [
      ["Room", { kind: "room" }],
      ["Tables", { kind: "tables" }],
      ["Each table", { kind: "each-table" }],
      ["Second table", { kind: "table", tableId: reopened.tables[1] }],
    ],
  });
});

it("saves no sheet sets over the stored ones when reading them failed, and says why at each change", async () => {
  const services = container();
  const planId = services.get(PLAN_SERVICE).createPlan({ name: "Hall", ...NEW_PLAN });
  const sets = services.get(SHEET_SETS);
  const saved: StoredSheetSets[] = [];
  const failure = new Error("the disk failed");
  const refusals: unknown[] = [];
  sets.showWorld({
    load: () => Promise.reject(failure),
    save: (record) => saved.push(record),
    refused: (unreadable) => refusals.push(unreadable),
  });
  await expectWhenNotified(sets, () => expect(sets.loading()).toBe(false));

  sets.add(planId);

  expect({ saved, refusals }).toEqual({
    saved: [],
    refusals: [{ error: failure }, { error: failure }],
  });
});

it("a table's own sheet set still names that table after it is renamed, saved and reopened", async () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const sets = services.get(SHEET_SETS);
  const planId = plans.createPlan({ name: "Hall", ...NEW_PLAN });
  const first = plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 320 }).tableId;
  plans.drawTable({ minX: 1280, minZ: 0, maxX: 1920, maxZ: 320 });
  const saved: StoredSheetSets[] = [];
  sets.showWorld({
    load: () => Promise.resolve(null),
    save: (record) => saved.push(record),
    refused: () => undefined,
  });
  await expectWhenNotified(sets, () => expect(sets.loading()).toBe(false));
  sets.update(planId, sets.add(planId).id, {
    name: "First table",
    area: { kind: "table", tableId: first },
  });

  plans.updateTable(planId, first, { name: "Table 5" });
  plans.drawTable({ minX: 2560, minZ: 0, maxX: 3200, maxZ: 320 });
  const records = sets.records(planId);
  const stored = saved.at(-1);
  const document = withPlanState(
    { layers: [BASE_LAYER] },
    { ...NO_PLANS, regions: [...plans.plans()], activePlanId: planId },
  );
  const state = planStateOf(document);
  if (!records || !stored || !state.ok) throw new Error("the plan and its sheets were saved");

  const fresh = container();
  const freshPlans = fresh.get(PLAN_SERVICE);
  const freshSets = fresh.get(SHEET_SETS);
  freshPlans.open(state.value);
  freshSets.restore(planId, records);
  const named = (tableId: string): string =>
    freshPlans
      .plans()
      .find((plan) => plan.id === planId)
      ?.footprint.tables.find((table) => table.id === tableId)?.name ?? "no table";
  const areaOf = (sheets: typeof freshSets): string => {
    const area = sheets.sets(planId).find((set) => set.name === "First table")?.area;
    return area?.kind === "table" ? named(area.tableId) : (area?.kind ?? "none");
  };
  const fromWorld = areaOf(freshSets);

  const reopened = container();
  const reopenedSets = reopened.get(SHEET_SETS);
  reopened.get(PLAN_SERVICE).open(state.value);
  reopenedSets.showWorld({
    load: () => Promise.resolve(stored),
    save: () => undefined,
    refused: () => undefined,
  });
  await expectWhenNotified(reopenedSets, () => expect(reopenedSets.loading()).toBe(false));
  const storedArea = reopenedSets.sets(planId).find((set) => set.name === "First table")?.area;
  const fromBrowser = storedArea?.kind === "table" ? named(storedArea.tableId) : storedArea?.kind;

  expect({ fromWorld, fromBrowser }).toEqual({ fromWorld: "Table 5", fromBrowser: "Table 5" });
});

it("a sheet set stored beside a world by table number before tables took their names' numbers still names the same table when that world opens", async () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const planId = plans.createPlan({ name: "Hall", ...NEW_PLAN });
  plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 320 });
  plans.drawTable({ minX: 1280, minZ: 0, maxX: 1920, maxZ: 320 });
  const region = plans.plans()[0];
  if (!region) throw new Error("the plan is there");
  const numbered = withPlanState(
    { layers: [BASE_LAYER] },
    { ...NO_PLANS, regions: [region], activePlanId: planId },
  );
  const older = {
    ...numbered,
    plans: (numbered.plans ?? []).map((plan) => ({
      ...plan,
      footprint: {
        ...plan.footprint,
        tables: plan.footprint.tables.map((table, at) => ({
          ...table,
          number: at + 1,
          name: `Table ${2 - at}`,
        })),
      },
    })),
  };
  const state = planStateOf(older);
  if (!state.ok) throw new Error("the older world reads");
  const legacy = {
    version: 2,
    plans: {
      [planId]: [
        {
          ...services.get(SHEET_SETS).add(planId),
          name: "Hall table",
          area: { kind: "table", tableId: tableIdOf(planId, 1) },
        },
      ],
    },
  };

  const opened = container();
  const openedPlans = opened.get(PLAN_SERVICE);
  const sets = opened.get(SHEET_SETS);
  openedPlans.open(state.value);
  sets.showWorld({
    load: () => Promise.resolve(legacy),
    save: () => undefined,
    refused: () => undefined,
  });
  await expectWhenNotified(sets, () => expect(sets.loading()).toBe(false));
  const area = sets.sets(planId)[0]?.area;
  const table =
    area?.kind === "table"
      ? openedPlans.plans()[0]?.footprint.tables.find((candidate) => candidate.id === area.tableId)
      : undefined;

  expect([table?.name, table?.number]).toEqual(["Table 2", 2]);
});

it("a table's sheet set stays on that table when removing or adding another table renumbers it, and when its plan is removed and brought back", () => {
  const services = container();
  const plans = services.get(PLAN_SERVICE);
  const sets = services.get(SHEET_SETS);
  const changes: Array<PlanChange> = [];
  plans.onEdit((change) => changes.push(change));
  const hall = plans.createPlan({ name: "Hall", ...NEW_PLAN });
  const named = (planId: string, setId: string): string => {
    const area = sets.sets(planId).find((set) => set.id === setId)?.area;
    if (area?.kind !== "table") return area?.kind ?? "none";
    const table = plans
      .plans()
      .find((plan) => plan.id === planId)
      ?.footprint.tables.find((candidate) => candidate.id === area.tableId);
    return table ? `${table.name}@${table.rect.x}` : "no table";
  };
  const onTable = (planId: string, tableId: string): string => {
    const set = sets.add(planId);
    sets.update(planId, set.id, { area: { kind: "table", tableId } });
    return set.id;
  };
  const tables = (planId: string) =>
    plans.plans().find((plan) => plan.id === planId)?.footprint.tables ?? [];

  plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 320 });
  plans.drawTable({ minX: 1280, minZ: 0, maxX: 1920, maxZ: 320 });
  const [one, two] = tables(hall);
  if (!one || !two) throw new Error("two tables were drawn");
  plans.updateTable(hall, two.id, { name: "Table 1" });
  const survivor = tables(hall)[1];
  if (!survivor) throw new Error("the second table is there");
  const kept = onTable(hall, survivor.id);
  plans.removeTable(hall, tables(hall)[0]?.id ?? "");
  const removal = changes.at(-1);
  const afterRemoval = named(hall, kept);
  const removalAction = removal ? planEditOutcome(removal, [])?.action.name : undefined;

  const yardPlan = plans.createPlan({ name: "Yard hall", ...NEW_PLAN });
  plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 320 });
  plans.drawTable({ minX: 1280, minZ: 0, maxX: 1920, maxZ: 320 });
  const [yardOne, yardTwo] = tables(yardPlan);
  if (!yardOne || !yardTwo) throw new Error("two tables were drawn");
  plans.updateTable(yardPlan, yardOne.id, { name: "Yard" });
  plans.updateTable(yardPlan, yardTwo.id, { name: "Table 2" });
  const yardTable = tables(yardPlan)[0];
  if (!yardTable) throw new Error("Yard is there");
  const yardSet = onTable(yardPlan, yardTable.id);
  plans.removeTable(yardPlan, tables(yardPlan)[1]?.id ?? "");
  plans.addTable(yardPlan, {
    name: "Table 1",
    rect: { x: 1024, z: 0, width: 256, depth: 128 },
    heightMm: 760,
  });
  const added = changes.at(-1);
  const afterAddition = named(yardPlan, yardSet);
  const additionAction = added ? planEditOutcome(added, [])?.action.name : undefined;
  if (added) plans.restore(added.before);
  if (added) plans.restore(added.after);
  const afterRedo = named(yardPlan, yardSet);

  const stack = plans.createPlan({ name: "Stack", ...NEW_PLAN });
  plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 320 });
  plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 320 });
  const stacked = tables(stack);
  plans.updateTable(stack, stacked[1]?.id ?? "", { name: "Table 1" });
  const [lower, upper] = tables(stack);
  if (!lower || !upper) throw new Error("two stacked tables were drawn");
  const upperSet = onTable(stack, upper.id);
  plans.removeTable(stack, lower.id);
  const afterStackedRemoval = named(stack, upperSet);

  plans.removePlan(hall);
  const removedHall = changes.at(-1);
  if (removedHall) plans.restore(removedHall.before);
  const hallAgain = plans.plans().find((plan) => plan.name === "Hall")?.id ?? "";
  const afterPlanUndo = named(hallAgain, kept);

  expect({
    afterRemoval,
    removalAction,
    afterAddition,
    additionAction,
    afterRedo,
    afterStackedRemoval,
    afterPlanUndo,
  }).toEqual({
    afterStackedRemoval: "Table 1@0",
    afterRemoval: "Table 1@512",
    removalAction: "Remove",
    additionAction: "Add",
    afterAddition: "Yard@0",
    afterRedo: "Yard@0",
    afterPlanUndo: "Table 1@512",
  });
});

it("keeps a sheet left with a half-typed overlap or pixel size through a reload, and exports it as a world file can hold it", async () => {
  const services = container();
  const planId = services.get(PLAN_SERVICE).createPlan({ name: "Hall", ...NEW_PLAN });
  const sets = services.get(SHEET_SETS);
  const saved: StoredSheetSets[] = [];
  const world = (stored: StoredSheetSets | null) => ({
    load: () => Promise.resolve(stored),
    save: (record: StoredSheetSets) => saved.push(record),
    refused: () => undefined,
  });
  sets.showWorld(world(null));
  await expectWhenNotified(sets, () => expect(sets.loading()).toBe(false));
  const [tiled, image] = sets.sets(planId);
  if (!tiled || !image) throw new Error("the defaults are there");
  sets.update(planId, tiled.id, {
    name: `  ${"Yard ".repeat(60)}`,
    layout: { kind: "tiled", paper: "a4", orientation: "auto", denominator: 1, overlapMm: -5 },
  });
  sets.update(planId, image.id, {
    name: "Poster",
    layout: { kind: "image", pixelsPerStud: 2.5 },
  });

  const exported = sets.records(planId)?.map((record) => decode(SheetSetRecordV2, record).ok);
  sets.showWorld(world(saved.at(-1) ?? null));
  await expectWhenNotified(sets, () => expect(sets.loading()).toBe(false));
  const reopened = sets.sets(planId).map(({ name, layout }) => ({ name: name.trim(), layout }));

  expect(exported).toEqual([true, true, true]);
  expect(reopened.slice(0, 2)).toEqual([
    {
      name: "Yard ".repeat(60).trim(),
      layout: {
        kind: "tiled",
        paper: "a4",
        orientation: "auto",
        denominator: 1,
        overlapMm: DEFAULT_OVERLAP_MM,
      },
    },
    { name: "Poster", layout: { kind: "image", pixelsPerStud: "auto" } },
  ]);
});
