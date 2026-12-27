import { layoutKernelForTests, testLayoutVolumes } from "../layout/layout-module.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows, measureSteady, type HeapAllocation } from "@brr/config/allocation";
import { coverageKernelOf, type PlanRegionContext } from "@brr/domain";
import { SCENE_BACKEND, type BackendInfo, type ISceneBackend } from "@brr/render";
import { Container } from "inversify";
import { STUD_LDU } from "@brr/math";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { NO_LOOK } from "./aimed-backend.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { HeldPlanCheck } from "./held-plan-check.ts";
import type { HeldPlanHint } from "./held-plan-hint.ts";
import type { Placeable } from "./placeable.ts";
import { NO_INSTANCES } from "./placed-chunks.ts";
import { PlanShapes } from "./plan-shapes.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";

const planTestKernel = testLayoutVolumes(await layoutKernelForTests());

const WINDOW_MOVES = 10_000;
const OWN_TRACK_WINDOW_MOVES = 1_000;
const JOINT_ON_THE_SEAM = 0;
const ACROSS_THE_SEAM = 40;
const END_ON_THE_EDGE = 960;
const OVER_THE_EDGE = 1000;
const WARM_WINDOWS = 20;
const WINDOWS = 5;
const MAX_WINDOWS = 60;
const MEASURING_BUDGET_MS = 120_000;
const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));
const NOTHING_PER_MOVE = { young: 0, old: 0 };
const MY_COTTAGE = [
  "0 Custom cottage built from official parts",
  "0 Name: my-cottage.ldr",
  "0 Author: lug-layout tests, after the experience audit's custom cottage",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -60 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 15 60 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const MY_SIDING = [
  "0 my-siding.ldr, a user's own siding module of official parts",
  "0 Name: my-siding.ldr",
  "0 Author: lug-layout tests, after screening's siding module",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 15 -200 -24 -200 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "",
].join("\n");
const MY_OWN_STRAIGHTS = [
  "0 FILE my-own-straights.mpd",
  "0 my-own-straights.mpd, two of a user's own 9V straights, end to end",
  "0 Name: my-own-straights.mpd",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat",
  "0 FILE my-straight.dat",
  "0 my-straight.dat, the user's own part",
  "0 Name: my-straight.dat",
  "0 Author: lug-layout tests",
  "0 !LDRAW_ORG Unofficial_Part",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2865a.dat",
  "1 494 0 0 -50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
  "1 494 0 0 50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
  "",
].join("\n");
const STRAIGHTS_IN_A_YARD = 12;
const EVERY_STRAIGHT = Array.from(
  { length: STRAIGHTS_IN_A_YARD },
  (_, k) => k - (STRAIGHTS_IN_A_YARD - 1) / 2,
);
function straightsFile(name: string, at: (k: number) => readonly [number, number]): string {
  return [
    `0 ${name}, a user's own model of official 9V straights`,
    `0 Name: ${name}`,
    "0 Author: lug-layout tests",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...EVERY_STRAIGHT.map((k) => {
      const [x, z] = at(k);
      return `1 16 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 74746.dat`;
    }),
    "",
  ].join("\n");
}
const MY_LONG_LINE = straightsFile("my-long-line.ldr", (k) => [320 * k, 0]);
const MY_YARD = straightsFile("my-yard.ldr", (k) => [0, 160 * k]);
const STARTED: BackendInfo = {
  requestedApi: "webgl2",
  activeApi: "webgl2",
  adapter: "none",
  backgroundSrgb: 0,
  look: NO_LOOK,
  shadows: false,
};

function startingBackend(): ISceneBackend {
  return new Proxy(new RecordingBackend(), {
    get: (target, key) =>
      key === "init" ? () => Promise.resolve(STARTED) : Reflect.get(target, key, target),
  });
}

const NO_REGIONS: ReadonlyArray<PlanRegionContext> = [];
const IN_THE_MIDDLE = [0, 40] as const;
const ACROSS_THE_EDGE = [0, 500] as const;
const ROOM_WIDTH_MM = 4000;
const ROOM_DEPTH_MM = 3000;
const TABLE_HEIGHT_MM = 750;
const NO_REACH_LIMIT_MM = 100_000;
const RECT_FLOATS = 4;

const MY_TWO_FEET = [
  "0 my-two-feet.ldr, a user's own table of official parts standing on two 2 x 2 feet",
  "0 Name: my-two-feet.ldr",
  "0 Author: lug-layout tests, after screening's two-feet model",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3958.dat",
  "",
].join("\n");
const MY_NARROW_FOOT = [
  "0 my-narrow-foot.ldr, a user's own 6 x 6 plate of official parts on one offset 2 x 2 foot",
  "0 Name: my-narrow-foot.ldr",
  "0 Author: lug-layout tests, after screening's narrow-foot model",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 40 0 20 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3958.dat",
  "",
].join("\n");
interface Started {
  readonly check: HeldPlanCheck;
  readonly plans: IPlanService;
  readonly models: ReadonlyMap<string, Placeable>;
}

async function started(): Promise<Started> {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(startingBackend());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const models = new Map<string, Placeable>();
  for (const [name, text] of [
    ["my-cottage.ldr", MY_COTTAGE],
    ["my-siding.ldr", MY_SIDING],
    ["my-own-straights.mpd", MY_OWN_STRAIGHTS],
    ["my-long-line.ldr", MY_LONG_LINE],
    ["my-yard.ldr", MY_YARD],
    ["my-two-feet.ldr", MY_TWO_FEET],
    ["my-narrow-foot.ldr", MY_NARROW_FOOT],
  ] as const) {
    const imported = await editor.importModelFile({ name, bytes: new TextEncoder().encode(text) });
    expect(imported).toBe(true);
    const item = editor.snapshot().modelImport?.item;
    const placeable = container
      .get(PLACEABLE_CATALOG)
      .placeables()
      .find((candidate) => candidate?.id === item);
    if (!placeable) throw new Error(`${name} didn't import`);
    models.set(name, placeable);
  }
  const trackWorld = container.get(TRACK_WORLD);
  const check = new HeldPlanCheck(
    (held, at) => trackWorld.carriedTrackAt(held, at),
    (held) => trackWorld.carriedInstances(held),
    planTestKernel,
  );
  return { check, plans: container.get(PLAN_SERVICE), models };
}

interface Spot {
  readonly x: number;
  readonly z: number;
}

function allocationPerMove(
  check: HeldPlanCheck,
  placeable: Placeable,
  spots: readonly [Spot, Spot],
  regions: ReadonlyArray<PlanRegionContext>,
) {
  let move = 0;
  const moving = (planned: ReadonlyArray<PlanRegionContext>) => () => {
    move++;
    const spot = spots[move & 1] ?? spots[0];
    check.hintsFor(placeable, spot.x, spot.z, 0, 0, planned);
  };
  return {
    withoutAPlan: measureSteady(moving(NO_REGIONS), {
      windowCalls: WINDOW_MOVES,
      warmWindows: WARM_WINDOWS,
      maxWindows: MAX_WINDOWS,
      budgetMs: MEASURING_BUDGET_MS,
    }),
    withThePlan: allocationWindows(moving(regions), {
      windowCalls: WINDOW_MOVES,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    }),
  };
}

function along(xs: readonly [number, number]): readonly [Spot, Spot] {
  return [
    { x: xs[0], z: 0 },
    { x: xs[1], z: 0 },
  ];
}

function model(models: ReadonlyMap<string, Placeable>, name: string): Placeable {
  const placeable = models.get(name);
  if (!placeable) throw new Error(`${name} isn't imported`);
  return placeable;
}

it("checks a user's own cottage held across a table's edge and in its middle, move after move, allocating nothing in any window, as the same moves allocate nothing with no plan to check, with inlining off", async () => {
  const { check, plans, models } = await started();
  const cottage = model(models, "my-cottage.ldr");
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048 });
  const regions = plans.tableRegions();
  const hintsAt = (x: number) => check.hintsFor(cottage, x, 0, 0, 0, regions);

  const middle = allocationPerMove(check, cottage, along(IN_THE_MIDDLE), regions);
  const edge = allocationPerMove(check, cottage, along(ACROSS_THE_EDGE), regions);

  expect({
    withoutAPlan: { middle: middle.withoutAPlan, edge: edge.withoutAPlan },
    withThePlan: { middle: middle.withThePlan, edge: edge.withThePlan },
    overTheEdge: hintsAt(500),
    inTheMiddle: hintsAt(40),
  }).toEqual({
    withoutAPlan: { middle: NOTHING_PER_MOVE, edge: NOTHING_PER_MOVE },
    withThePlan: { middle: ALLOCATES_NOTHING, edge: ALLOCATES_NOTHING },
    overTheEdge: [{ kind: "overhang", mm: 8 }],
    inTheMiddle: [],
  });
}, 240_000);

it("checks a model of a user's own straights held on and 2 studs across a table seam, and on and 2 studs over a table's edge, move after move, allocating nothing in any window, and says the same of it moved with a cottage, with inlining off", async () => {
  const { check, plans, models } = await started();
  const straights = model(models, "my-own-straights.mpd");
  const group = [{ placeable: straights }, { placeable: model(models, "my-cottage.ldr") }];
  plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });
  plans.drawTable({ minX: 0, minZ: -640, maxX: 1280, maxZ: 640 });
  const regions = plans.tableRegions();
  const alone = (x: number) => check.hintsFor(straights, x, 0, 0, 0, regions);
  const both = (x: number) => ({
    alone: alone(x),
    together: check.hintsForGroup(group, [heldAt(x), heldAt(640)], regions),
  });
  const windowsBetween = (from: number, to: number) => {
    let move = 0;
    return allocationWindows(() => void alone((move++ & 1) === 0 ? from : to), {
      windowCalls: OWN_TRACK_WINDOW_MOVES,
      warmWindows: WARM_WINDOWS,
      windows: WINDOWS,
    });
  };

  expect({
    windowsAtTheSeam: windowsBetween(JOINT_ON_THE_SEAM, ACROSS_THE_SEAM),
    windowsAtTheEdge: windowsBetween(END_ON_THE_EDGE, OVER_THE_EDGE),
    jointOnTheSeam: both(JOINT_ON_THE_SEAM),
    acrossTheSeam: both(ACROSS_THE_SEAM),
    endOnTheEdge: both(END_ON_THE_EDGE),
    overTheEdge: both(OVER_THE_EDGE),
  }).toEqual({
    windowsAtTheSeam: ALLOCATES_NOTHING,
    windowsAtTheEdge: ALLOCATES_NOTHING,
    jointOnTheSeam: { alone: [], together: [] },
    acrossTheSeam: { alone: [{ kind: "seam" }], together: [{ kind: "seam" }] },
    endOnTheEdge: { alone: [], together: [] },
    overTheEdge: { alone: [{ kind: "trackOverhang" }], together: [{ kind: "trackOverhang" }] },
  });
}, 240_000);

function heldAt(x: number) {
  return { x, z: 0, yPlates: 0, rot: 0 };
}

it("says a model of a user's own straights would overhang the tables or stand off them, held alone and moved with a cottage", async () => {
  const { check, plans, models } = await started();
  const straights = model(models, "my-own-straights.mpd");
  const group = [{ placeable: straights }, { placeable: model(models, "my-cottage.ldr") }];
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048 });
  const regions = plans.tableRegions();
  const hintsAt = (x: number) => ({
    alone: check.hintsFor(straights, x, 0, 0, 0, regions),
    together: check.hintsForGroup(group, [heldAt(x), heldAt(0)], regions),
  });

  expect({
    joinedToTheEdge: hintsAt(320),
    overTheEdge: hintsAt(480),
    offTheTable: hintsAt(1120),
  }).toEqual({
    joinedToTheEdge: { alone: [], together: [] },
    overTheEdge: { alone: [{ kind: "trackOverhang" }], together: [{ kind: "trackOverhang" }] },
    offTheTable: { alone: [{ kind: "offTables" }], together: [{ kind: "offTables" }] },
  });
}, 240_000);

it("asks the layout engine at most three questions per move about a model of twelve straights held over a table's edge", async () => {
  const { check, plans, models } = await started();
  const { planId } = plans.drawTable({ minX: -640, minZ: -1280, maxX: 640, maxZ: 1280 });
  plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048 });
  const regions = plans.tableRegions();
  const engine = regions[0] && coverageKernelOf(regions[0].coverage).remote;
  if (!engine) throw new Error("the plan has no layout engine");
  const asked = [vi.spyOn(engine, "trackPlan"), vi.spyOn(engine, "cover")];
  const held = (name: string, x: number) => {
    for (const spy of asked) spy.mockClear();
    const hints = check.hintsFor(model(models, name), x, 0, 0, 0, regions);
    return { hints, questions: asked.reduce((count, spy) => count + spy.mock.calls.length, 0) };
  };

  expect({
    lineOverBothEdges: held("my-long-line.ldr", 0),
    yardOverOneEdge: held("my-yard.ldr", 520),
    yardOffTheTable: held("my-yard.ldr", 840),
    yardOnTheTable: held("my-yard.ldr", 0),
  }).toEqual({
    lineOverBothEdges: { hints: [{ kind: "trackOverhang" }], questions: 1 },
    yardOverOneEdge: { hints: [{ kind: "trackOverhang" }], questions: 3 },
    yardOffTheTable: { hints: [{ kind: "offTables" }], questions: 1 },
    yardOnTheTable: { hints: [], questions: 1 },
  });
}, 240_000);

interface TableMm {
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
}

interface Layout {
  readonly layout: string;
  readonly model: string;
  readonly tables: ReadonlyArray<TableMm>;
  readonly maxReachMm: number;
  readonly hints: ReadonlyArray<ReadonlyArray<HeldPlanHint>>;
}

function overhangs(first: number, second: number): ReadonlyArray<ReadonlyArray<HeldPlanHint>> {
  return [[{ kind: "overhang", mm: first }], [{ kind: "overhang", mm: second }]];
}

const ODD_MM_TABLE: ReadonlyArray<TableMm> = [{ x: 1001, z: 1001, width: 1003, depth: 753 }];
const TABLES_7_MM_APART: ReadonlyArray<TableMm> = [
  { x: 1000, z: 1000, width: 1001, depth: 750 },
  { x: 2008, z: 1000, width: 999, depth: 751 },
];
const ABUTTING_TABLES: ReadonlyArray<TableMm> = [
  { x: 1000, z: 1000, width: 1000, depth: 750 },
  { x: 2000, z: 1000, width: 1000, depth: 750 },
];
const LAYOUTS: ReadonlyArray<Layout> = [
  {
    layout: "one table with odd-millimetre edges",
    model: "my-cottage.ldr",
    tables: ODD_MM_TABLE,
    maxReachMm: NO_REACH_LIMIT_MM,
    hints: overhangs(62, 62),
  },
  {
    layout: "two tables 7 mm apart",
    model: "my-cottage.ldr",
    tables: TABLES_7_MM_APART,
    maxReachMm: NO_REACH_LIMIT_MM,
    hints: overhangs(66, 65),
  },
  {
    layout: "two abutting tables, across their seam",
    model: "my-cottage.ldr",
    tables: ABUTTING_TABLES,
    maxReachMm: NO_REACH_LIMIT_MM,
    hints: [
      [{ kind: "overhang", mm: 66 }, { kind: "seam" }],
      [{ kind: "overhang", mm: 66 }, { kind: "seam" }],
    ],
  },
  {
    layout: "one table with a 400 mm reach limit",
    model: "my-cottage.ldr",
    tables: [{ x: 1000, z: 1000, width: 2001, depth: 1503 }],
    maxReachMm: 400,
    hints: overhangs(65, 65),
  },
  {
    layout: "one table with odd-millimetre edges",
    model: "my-siding.ldr",
    tables: ODD_MM_TABLE,
    maxReachMm: NO_REACH_LIMIT_MM,
    hints: overhangs(126, 126),
  },
  {
    layout: "two abutting tables, across their seam",
    model: "my-siding.ldr",
    tables: ABUTTING_TABLES,
    maxReachMm: NO_REACH_LIMIT_MM,
    hints: [
      [{ kind: "overhang", mm: 130 }, { kind: "seam" }],
      [{ kind: "overhang", mm: 130 }, { kind: "seam" }],
    ],
  },
  {
    layout: "two tables 7 mm apart",
    model: "my-siding.ldr",
    tables: TABLES_7_MM_APART,
    maxReachMm: NO_REACH_LIMIT_MM,
    hints: overhangs(130, 129),
  },
];

function onStud(ldu: number): number {
  return Math.round(ldu / STUD_LDU) * STUD_LDU;
}

function frontEdgeOf({ coverage }: PlanRegionContext): Spot {
  const edges = coverage.surfaceEdges;
  const minX = edges[0] ?? 0;
  const maxX = edges[2] ?? 0;
  const x = onStud(edges.length > RECT_FLOATS ? maxX : (minX + maxX) / 2);
  return { x, z: edges[3] ?? 0 };
}

function spotsAcrossTheFrontEdge(region: PlanRegionContext): readonly [Spot, Spot] {
  const { x, z: frontZ } = frontEdgeOf(region);
  const z = onStud(frontZ);
  return [
    { x, z },
    { x: x + STUD_LDU, z },
  ];
}

async function heldHints(
  { model: name, tables, maxReachMm }: Layout,
  spotsOf: (region: PlanRegionContext, placeable: Placeable) => readonly [Spot, Spot],
) {
  const { check, plans, models } = await started();
  const placeable = model(models, name);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: ROOM_WIDTH_MM,
    roomDepthMm: ROOM_DEPTH_MM,
    originChunkX: 0,
    originChunkZ: 0,
  });
  tables.forEach((rect, index) =>
    plans.addTable(planId, { name: `Table ${index + 1}`, rect, heightMm: TABLE_HEIGHT_MM }),
  );
  plans.updatePlan(planId, { maxReachMm });
  const regions = plans.tableRegions();
  const region = regions[0];
  if (region === undefined) throw new Error("the plan has no table region");
  const spots = spotsOf(region, placeable);

  const measured = allocationPerMove(check, placeable, spots, regions);

  return {
    ...measured,
    hints: spots.map((spot) => check.hintsFor(placeable, spot.x, spot.z, 0, 0, regions)),
  };
}

it.each(LAYOUTS)(
  "checks $model held across the front edge of $layout, move after move, allocating nothing in any window, as the same moves allocate nothing with no plan to check, with inlining off",
  async (layout) => {
    expect(await heldHints(layout, spotsAcrossTheFrontEdge)).toEqual({
      withoutAPlan: NOTHING_PER_MOVE,
      withThePlan: ALLOCATES_NOTHING,
      hints: layout.hints,
    });
  },
  240_000,
);

function footingFront(placeable: Placeable): number {
  const shape = new PlanShapes(planTestKernel).of(placeable, 0, NO_INSTANCES);
  if (shape === null) throw new Error(`${placeable.id} has no plan shape`);
  const { footing } = shape;
  let front = Number.NEGATIVE_INFINITY;
  for (let at = 0; at < footing.length; at += RECT_FLOATS)
    front = Math.max(front, footing[at + 3] ?? front);
  return front;
}

const FRONT_TABLE: ReadonlyArray<TableMm> = [{ x: 1000, z: 1000, width: 1000, depth: 750 }];
const FRACTION_PAST_THE_EDGE_LDU = 6;

interface FractionalLayout extends Layout {
  readonly spots: (x: number, flushZ: number) => readonly [Spot, Spot];
}

const flushThenPast = (x: number, flushZ: number): readonly [Spot, Spot] => [
  { x, z: flushZ },
  { x, z: flushZ + FRACTION_PAST_THE_EDGE_LDU },
];

const pastAtTwoStuds = (x: number, flushZ: number): readonly [Spot, Spot] => [
  { x, z: flushZ + FRACTION_PAST_THE_EDGE_LDU },
  { x: x + STUD_LDU, z: flushZ + FRACTION_PAST_THE_EDGE_LDU },
];

const FRACTIONAL_LAYOUTS: ReadonlyArray<FractionalLayout> = [
  {
    layout: "two abutting tables, on their seam, flush with the front edge and then 6 LDU past it",
    model: "my-cottage.ldr",
    tables: ABUTTING_TABLES,
    maxReachMm: NO_REACH_LIMIT_MM,
    spots: flushThenPast,
    hints: [[{ kind: "seam" }], [{ kind: "overhang", mm: 2.4 }, { kind: "seam" }]],
  },
  {
    layout: "one table, its feet flush with the front edge and then 6 LDU past it",
    model: "my-two-feet.ldr",
    tables: FRONT_TABLE,
    maxReachMm: NO_REACH_LIMIT_MM,
    spots: flushThenPast,
    hints: [[], [{ kind: "overhang", mm: 2.4 }]],
  },
  {
    layout: "one table, its foot 6 LDU past the front edge at two spots a stud apart",
    model: "my-narrow-foot.ldr",
    tables: FRONT_TABLE,
    maxReachMm: NO_REACH_LIMIT_MM,
    spots: pastAtTwoStuds,
    hints: [[{ kind: "overhang", mm: 2.4 }], [{ kind: "overhang", mm: 2.4 }]],
  },
];

it.each(FRACTIONAL_LAYOUTS)(
  "checks $model held across $layout, a fraction of a millimetre over, move after move, allocating nothing in any window, as the same moves allocate nothing with no plan to check, with inlining off",
  async (layout) => {
    const held = await heldHints(layout, (region, placeable) => {
      const { x, z } = frontEdgeOf(region);
      return layout.spots(x, z - footingFront(placeable));
    });
    expect(held).toEqual({
      withoutAPlan: NOTHING_PER_MOVE,
      withThePlan: ALLOCATES_NOTHING,
      hints: layout.hints,
    });
  },
  240_000,
);
