import { mmRectInWorld, tableTypeRect, type LduRect } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { EDITOR_CAMERA, PLAN_SERVICE } from "../tokens.ts";
import { lengthText } from "./size-labels.ts";
import { TableTool, tableCursor, type TablePress } from "./table-tool.ts";

const useTestEngine = await preloadedLayoutEngine();

const WIDE = 48 * STUD_LDU;
const DEEP = 32 * STUD_LDU;
const CLEAR = 3 * STUD_LDU;

function table(left: number, top: number): LduRect {
  return { minX: left, minZ: top, maxX: left + WIDE, maxZ: top + DEEP };
}

function planTool(rects: ReadonlyArray<LduRect>) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  const plans = container.get(PLAN_SERVICE);
  for (const rect of rects) plans.drawTable(rect);
  const tool = new TableTool(plans, 0);
  const surfaces = () =>
    plans.regionView(plans.activePlanId() ?? "").tables.map(({ surface }) => surface);
  const drag = (from: readonly [number, number], to: readonly [number, number]) => {
    tool.hoverAt(...from, CLEAR);
    tool.begin(...from, CLEAR);
    tool.move(...to);
    const stoppedAt = tool.stoppedAt;
    tool.release()();
    return { stoppedAt, tables: surfaces() };
  };
  return { plans, tool, surfaces, drag };
}

function labelled(rects: ReadonlyArray<LduRect>) {
  const labels = planTool(rects).tool.labels();
  const dimensions = labels.filter((label) => !label.id.endsWith("-number"));
  return {
    numbers: labels.filter((label) => label.id.endsWith("-number")).map((label) => label.text),
    dimensions: dimensions.map(({ text, x, z }) => [text, x, z]).toSorted(),
    insideATable: dimensions.filter(({ x, z }) =>
      rects.some((rect) => x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ),
    ),
  };
}

it("labels each width two touching tables share once above their column and each depth they share once right of their row, outside every table, and keeps every table's number", () => {
  const backRow = [table(0, 0), table(WIDE, 0), table(2 * WIDE, 0)];
  const aligned = labelled([...backRow, table(0, DEEP), table(WIDE, DEEP), table(2 * WIDE, DEEP)]);
  const staggered = labelled([...backRow, table(WIDE / 2, DEEP), table(1.5 * WIDE, DEEP)]);
  const width = lengthText(WIDE);
  const depth = lengthText(DEEP);

  expect({ aligned, staggered }).toEqual({
    aligned: {
      numbers: ["1", "2", "3", "4", "5", "6"],
      dimensions: [
        [width, WIDE / 2, -CLEAR],
        [width, 1.5 * WIDE, -CLEAR],
        [width, 2.5 * WIDE, -CLEAR],
        [depth, 3 * WIDE + CLEAR, DEEP / 2],
        [depth, 3 * WIDE + CLEAR, 1.5 * DEEP],
      ].toSorted(),
      insideATable: [],
    },
    staggered: {
      numbers: ["1", "2", "3", "4", "5"],
      dimensions: [
        [width, WIDE / 2, -CLEAR],
        [width, 1.5 * WIDE, -CLEAR],
        [width, 2.5 * WIDE, -CLEAR],
        [width, WIDE, 2 * DEEP + CLEAR],
        [width, 2 * WIDE, 2 * DEEP + CLEAR],
        [depth, 3 * WIDE + CLEAR, DEEP / 2],
        [depth, 2.5 * WIDE + CLEAR, 1.5 * DEEP],
      ].toSorted(),
      insideATable: [],
    },
  });
});

const CLUB_TABLE = {
  name: "Club table",
  widthMm: 1800,
  depthMm: 750,
  heightMm: 750,
  owned: 8,
  color: "#b58b5a",
};
const FIRST_STAMP_CURSOR = { x: 6000, z: 4680 };
const SIXTY_MM_INSIDE_ITS_FRONT_Z = 6342.5;

it("stamps a club table flush against the front of the one already placed, never over it, when the pointer is 60 mm short of flush and so out of reach of the edge snap", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  const plans = container.get(PLAN_SERVICE);
  const added = plans.addTableType(CLUB_TABLE);
  if (!added.ok) throw new Error("the club table type was refused");
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 9000,
    roomDepthMm: 7000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const tool = new TableTool(plans, 0);
  tool.planChanged();
  tool.arm(added.value);
  const stampAt = (x: number, z: number): void => {
    tool.hoverAt(x, z, 0);
    tool.begin(x, z, 0);
    tool.release()();
  };
  stampAt(FIRST_STAMP_CURSOR.x, FIRST_STAMP_CURSOR.z);
  stampAt(FIRST_STAMP_CURSOR.x, SIXTY_MM_INSIDE_ITS_FRONT_Z);

  const tables = plans.plans().find((plan) => plan.id === planId)?.footprint.tables ?? [];
  const back = tables[0]?.rect;
  const front = tables[1]?.rect;
  expect({
    count: tables.length,
    frontStartsAtBackEdgeMm: front && back ? front.z - (back.z + back.depth) : null,
    sameLeftEdge: front?.x === back?.x,
  }).toEqual({ count: 2, frontStartsAtBackEdgeMm: 0, sameLeftEdge: true });
});

const BACK_ROW_CURSORS_X = [6000, 10500, 15000];
const BACK_ROW_CURSOR_Z = 4680;
const LEG_CURSOR_X = 16337.5;
const LEG_CURSOR_Z = 7890;

it("stamps a club table turned under the end of a row flush with the row's outer edge and against its front, when the pointer leaves both edges just past half a guide cell but the grid lands within one", () => {
  const { plans, tool } = planTool([]);
  const added = plans.addTableType(CLUB_TABLE);
  if (!added.ok) throw new Error("the club table type was refused");
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 9000,
    roomDepthMm: 7000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  tool.planChanged();
  tool.arm(added.value);
  const stampAt = (x: number, z: number): void => {
    tool.hoverAt(x, z, 0);
    tool.begin(x, z, 0);
    tool.release()();
  };
  for (const x of BACK_ROW_CURSORS_X) stampAt(x, BACK_ROW_CURSOR_Z);
  tool.turn();
  stampAt(LEG_CURSOR_X, LEG_CURSOR_Z);

  const tables = plans.plans().find((plan) => plan.id === planId)?.footprint.tables ?? [];
  const rowEnd = tables[2]?.rect;
  const leg = tables[3]?.rect;
  expect({
    rowEnd: rowEnd && { right: rowEnd.x + rowEnd.width, front: rowEnd.z + rowEnd.depth },
    leg,
  }).toEqual({
    rowEnd: { right: 6872, front: 2222 },
    leg: { x: 6122, z: 2222, width: 750, depth: 1800 },
  });
});

it("resizes a table only from an edge or corner on or inside it, says which a press would do, draws a second table from just outside the first one's corner flush beside it, and flips a table whose edge is dragged past the opposite edge", () => {
  const { tool, surfaces, drag } = planTool([table(0, 0)]);
  const pressAt = (x: number, z: number, tolerance = CLEAR) => {
    tool.hoverAt(x, z, tolerance);
    return tool.press;
  };
  const presses = {
    middle: pressAt(WIDE / 2, DEEP / 2),
    middleAtFarZoom: pressAt(WIDE / 2, DEEP / 2, WIDE),
    nearTheEdgeAtFarZoom: pressAt(WIDE - CLEAR, DEEP / 2, WIDE),
    rightEdge: pressAt(WIDE - 1, DEEP / 2),
    backEdge: pressAt(WIDE / 2, 1),
    backRightCorner: pressAt(WIDE, 0),
    frontRightCorner: pressAt(WIDE, DEEP),
    justOutsideTheCorner: pressAt(WIDE + 1, 0),
    openFloor: pressAt(2 * WIDE, 2 * DEEP),
  };

  drag([WIDE + STUD_LDU, 0], [2 * WIDE, DEEP]);
  const beside = surfaces();
  drag([WIDE - 1, DEEP / 2], [-16 * STUD_LDU - 1, DEEP / 2]);
  const flipped = surfaces();

  expect({ presses, beside, flipped }).toEqual({
    presses: {
      middle: "move",
      middleAtFarZoom: "move",
      nearTheEdgeAtFarZoom: "resize-x",
      rightEdge: "resize-x",
      backEdge: "resize-z",
      backRightCorner: "resize-zx",
      frontRightCorner: "resize-xz",
      justOutsideTheCorner: "draw",
      openFloor: "draw",
    },
    beside: [table(0, 0), table(WIDE, 0)],
    flipped: [{ minX: -16 * STUD_LDU, minZ: 0, maxX: 0, maxZ: DEEP }, table(WIDE, 0)],
  });
});

it("draws aisles while armed: one behind the tables flush to their back edge, a second at its own place in front, a press inside an aisle moves it and a drag on its edge resizes it with no aisle added, and the tables underneath neither move nor resize", () => {
  const { plans, tool, surfaces, drag } = planTool([table(0, 0), table(WIDE, 0)]);
  tool.armAisles(true);
  const aisles = () => {
    const plan = plans.plans().find((region) => region.id === plans.activePlanId());
    if (!plan) throw new Error("no active plan");
    return plan.footprint.aisles.map((aisle) => [aisle.name, mmRectInWorld(plan, aisle.rect)]);
  };
  const pressAt = (x: number, z: number) => {
    tool.hoverAt(x, z, CLEAR);
    return tool.press;
  };
  const BEHIND = -16 * STUD_LDU;
  const IN_FRONT = DEEP + 16 * STUD_LDU;
  const STEP = 8 * STUD_LDU;

  drag([0, BEHIND], [2 * WIDE, -CLEAR]);
  drag([0, DEEP + CLEAR], [2 * WIDE, IN_FRONT]);
  const drawn = aisles();
  const presses = {
    insideTheFirstAisle: pressAt(WIDE, BEHIND / 2),
    onItsBackEdge: pressAt(WIDE, BEHIND + 1),
    onATable: pressAt(WIDE / 2, DEEP / 2),
    onATableEdge: pressAt(WIDE - 1, DEEP / 2),
  };
  drag([WIDE, BEHIND / 2], [WIDE + STEP, BEHIND / 2 - STEP]);
  const moved = aisles();
  drag([WIDE, BEHIND - STEP + 1], [WIDE, BEHIND - 2 * STEP]);

  expect({ drawn, presses, moved, resized: aisles(), tables: surfaces() }).toEqual({
    drawn: [
      ["Aisle 1", { minX: 0, minZ: BEHIND, maxX: 2 * WIDE, maxZ: 0 }],
      ["Aisle 2", { minX: 0, minZ: DEEP, maxX: 2 * WIDE, maxZ: IN_FRONT }],
    ],
    presses: {
      insideTheFirstAisle: "move",
      onItsBackEdge: "resize-z",
      onATable: "draw",
      onATableEdge: "draw",
    },
    moved: [
      ["Aisle 1", { minX: STEP, minZ: BEHIND - STEP, maxX: 2 * WIDE + STEP, maxZ: -STEP }],
      ["Aisle 2", { minX: 0, minZ: DEEP, maxX: 2 * WIDE, maxZ: IN_FRONT }],
    ],
    resized: [
      ["Aisle 1", { minX: STEP, minZ: BEHIND - 2 * STEP, maxX: 2 * WIDE + STEP, maxZ: -STEP }],
      ["Aisle 2", { minX: 0, minZ: DEEP, maxX: 2 * WIDE, maxZ: IN_FRONT }],
    ],
    tables: [table(0, 0), table(WIDE, 0)],
  });
});

it("at the corner two tables share, moves both tables' edges there together from either side so they stay flush, and stops a table drawn across them flush at their edge", () => {
  const { tool, drag } = planTool([table(0, 0), table(0, DEEP)]);
  const pressAt = (x: number, z: number) => {
    tool.hoverAt(x, z, CLEAR);
    return [tool.press, tool.pressedTable];
  };
  const GROW = 16 * STUD_LDU;

  const presses = {
    justInsideTheUpper: pressAt(WIDE - 1, DEEP - 1),
    justInsideTheLower: pressAt(WIDE - 1, DEEP + 1),
    onTheSharedCorner: pressAt(WIDE, DEEP),
  };
  const upperCorner = drag([WIDE - 1, DEEP - 1], [WIDE + GROW, DEEP + GROW]);
  const lowerCorner = drag([WIDE + GROW - 1, DEEP + GROW + 1], [WIDE + GROW - 1, DEEP + 1]);
  const drawnAcross = drag([-2 * GROW, DEEP / 2], [WIDE / 2, DEEP]);

  expect({ presses, upperCorner, lowerCorner, drawnAcross }).toEqual({
    presses: {
      justInsideTheUpper: ["resize-xz", 1],
      justInsideTheLower: ["resize-zx", 2],
      onTheSharedCorner: ["resize-xz", 1],
    },
    upperCorner: {
      stoppedAt: null,
      tables: [
        { minX: 0, minZ: 0, maxX: WIDE + GROW, maxZ: DEEP + GROW },
        { minX: 0, minZ: DEEP + GROW, maxX: WIDE + GROW, maxZ: 2 * DEEP },
      ],
    },
    lowerCorner: {
      stoppedAt: null,
      tables: [
        { minX: 0, minZ: 0, maxX: WIDE + GROW, maxZ: DEEP },
        { minX: 0, minZ: DEEP, maxX: WIDE + GROW, maxZ: 2 * DEEP },
      ],
    },
    drawnAcross: {
      stoppedAt: 1,
      tables: [
        { minX: 0, minZ: 0, maxX: WIDE + GROW, maxZ: DEEP },
        { minX: 0, minZ: DEEP, maxX: WIDE + GROW, maxZ: 2 * DEEP },
        { minX: -2 * GROW, minZ: DEEP / 2, maxX: 0, maxZ: DEEP },
      ],
    },
  });
});

it("shows a dropped table where it was dropped until the drop lands, takes a press there or where it is still drawn as a press on it, snaps others to it, and lets go of it once the drop is settled", () => {
  const { plans } = planTool([table(0, 0), table(3 * WIDE, 0)]);
  const drops: Array<() => void> = [];
  const tool = new TableTool(plans, 0, (plan, tableId, to, _takesLayout, settled) => {
    drops.push(() => {
      plans.placeTable(plan.id ?? "", plan.item(tableId), to);
      plan.release();
      settled();
    });
  });
  tool.planChanged();
  const drag = (from: readonly [number, number], to: readonly [number, number]) => {
    tool.hoverAt(...from, CLEAR);
    tool.begin(...from, CLEAR);
    tool.move(...to);
    tool.release()();
  };
  const seen = () => ({
    numbers: tool.labels().flatMap(({ id, x, z }) => (id.endsWith("-number") ? [[x, z]] : [])),
    outlined: tool.guides().filter(({ kind }) => kind === "draft").length,
  });
  const pressAt = (x: number, z: number) => {
    tool.hoverAt(x, z, CLEAR);
    return [tool.press, tool.pressedTable];
  };
  const FORWARD = 2 * DEEP;
  const middle = [WIDE / 2, DEEP / 2] as const;

  drag(middle, [WIDE / 2, DEEP / 2 + FORWARD]);
  const waiting = {
    pressedWhereItWasDropped: pressAt(WIDE / 2, DEEP / 2 + FORWARD),
    pressedWhereItIsStillDrawn: pressAt(...middle),
    pressedOnTheFloor: pressAt(WIDE / 2, 1.5 * DEEP),
    ...seen(),
  };
  drag([3.5 * WIDE, DEEP / 2], [1.5 * WIDE + STUD_LDU, DEEP / 2 + FORWARD]);
  tool.hoverAt(WIDE / 2, DEEP / 2 + FORWARD, CLEAR);
  tool.begin(WIDE / 2, DEEP / 2 + FORWARD, CLEAR);
  tool.move(WIDE / 2, DEEP / 2 + 2 * FORWARD);
  for (const drop of drops.splice(0)) {
    drop();
    tool.planChanged();
  }
  const held = tool.press;
  tool.release()();
  for (const drop of drops.splice(0)) {
    drop();
    tool.planChanged();
  }
  const surfaces = plans.regionView(plans.activePlanId() ?? "").tables.map((top) => top.surface);

  expect({ waiting, held, settled: { ...seen(), surfaces } }).toEqual({
    waiting: {
      pressedWhereItWasDropped: ["move", 1],
      pressedWhereItIsStillDrawn: ["move", 1],
      pressedOnTheFloor: ["draw", null],
      numbers: [
        [WIDE / 2, DEEP / 2 + FORWARD],
        [3.5 * WIDE, DEEP / 2],
      ],
      outlined: 4,
    },
    held: "move",
    settled: {
      numbers: [
        [WIDE / 2, DEEP / 2 + 2 * FORWARD],
        [1.5 * WIDE, DEEP / 2 + FORWARD],
      ],
      outlined: 0,
      surfaces: [table(0, 2 * FORWARD), table(WIDE, FORWARD)],
    },
  });
});

it("draws a table back where it stands once its drop is refused, and forgets a drop whose plan is deleted before it lands, so undo brings the table back where it stood", () => {
  const { plans } = planTool([table(0, 0)]);
  const planId = plans.activePlanId() ?? "";
  const drops: Array<() => void> = [];
  const redrawn: unknown[] = [];
  const tool = new TableTool(
    plans,
    0,
    (_plan, _tableId, _to, _takesLayout, settled) => drops.push(settled),
    () => redrawn.push(seen()),
  );
  const seen = () => ({
    numbers: tool.labels().flatMap(({ id, x, z }) => (id.endsWith("-number") ? [[x, z]] : [])),
    outlined: tool.guides().filter(({ kind }) => kind === "draft").length,
  });
  const drag = () => {
    tool.hoverAt(WIDE / 2, DEEP / 2, CLEAR);
    tool.begin(WIDE / 2, DEEP / 2, CLEAR);
    tool.move(WIDE / 2, 2.5 * DEEP);
    tool.release()();
    return seen();
  };
  tool.planChanged();
  const waiting = drag();
  drops.shift()?.();
  drag();
  const before = {
    regions: plans.plans(),
    activePlanId: planId,
    tableTypes: plans.tableTypes(),
  };
  plans.removePlan(planId);
  tool.planChanged();
  const deleted = seen();
  plans.restore(before);
  tool.planChanged();

  const standing = { numbers: [[WIDE / 2, DEEP / 2]], outlined: 0 };
  expect({ waiting, redrawn, deleted, undone: seen() }).toEqual({
    waiting: { numbers: [[WIDE / 2, 2.5 * DEEP]], outlined: 4 },
    redrawn: [standing],
    deleted: { numbers: [], outlined: 0 },
    undone: standing,
  });
});

it("lands a held resize on its own plan after an earlier plan is deleted, and drops one whose own plan is deleted", () => {
  const { plans } = planTool([table(0, 0)]);
  const first = plans.activePlanId() ?? "";
  const another = (name: string): void => {
    plans.createPlan({
      name,
      roomWidthMm: 4096,
      roomDepthMm: 4096,
      originChunkX: 0,
      originChunkZ: 0,
    });
    plans.drawTable(table(0, 0));
  };
  const surfaces = () =>
    plans.regionView(plans.activePlanId() ?? "").tables.map(({ surface }) => surface);
  another("Second");
  const tool = new TableTool(plans, 0);
  tool.planChanged();
  const resize = () => {
    tool.hoverAt(WIDE, DEEP / 2, CLEAR);
    tool.begin(WIDE, DEEP / 2, CLEAR);
    tool.move(2 * WIDE, DEEP / 2);
    return tool.release();
  };
  const followed = resize();
  plans.removePlan(first);
  tool.planChanged();
  followed();
  const after = surfaces();
  tool.planChanged();
  const orphan = resize();
  plans.removePlan(plans.activePlanId() ?? "");
  another("Third");
  orphan();

  expect({ after, third: surfaces() }).toEqual({
    after: [{ ...table(0, 0), maxX: 2 * WIDE }],
    third: [table(0, 0)],
  });
});

it("never lets a resize deepen an overlap a whole-table move left: the edges growing into the overlapped table hold and name it, and an edge growing away from it still moves", () => {
  const { surfaces, drag: dragged } = planTool([table(0, 0), table(WIDE, DEEP)]);
  const overlap = () => {
    const [first, second] = surfaces();
    if (!first || !second) throw new Error("two tables expected");
    const width = Math.min(first.maxX, second.maxX) - Math.max(first.minX, second.minX);
    const depth = Math.min(first.maxZ, second.maxZ) - Math.max(first.minZ, second.minZ);
    return Math.max(0, width) * Math.max(0, depth);
  };
  const drag = (from: readonly [number, number], to: readonly [number, number]) => {
    const { stoppedAt } = dragged(from, to);
    return { stoppedAt, overlap: overlap(), first: surfaces()[0] };
  };
  const STEP = 8 * STUD_LDU;

  drag([1.5 * WIDE, 1.5 * DEEP], [1.5 * WIDE - STEP, 1.5 * DEEP - STEP]);
  const movedInto = overlap();
  const rightEdge = drag([WIDE - 1, DEEP / 4], [WIDE + 2 * STEP, DEEP / 4]);
  const frontEdge = drag([WIDE / 4, DEEP - 1], [WIDE / 4, DEEP + 2 * STEP]);
  const leftEdge = drag([1, DEEP / 4], [-2 * STEP, DEEP / 4]);

  expect({ movedInto, rightEdge, frontEdge, leftEdge }).toEqual({
    movedInto: STEP * STEP,
    rightEdge: { stoppedAt: 2, overlap: STEP * STEP, first: table(0, 0) },
    frontEdge: { stoppedAt: 2, overlap: STEP * STEP, first: table(0, 0) },
    leftEdge: {
      stoppedAt: null,
      overlap: STEP * STEP,
      first: { minX: -2 * STEP, minZ: 0, maxX: WIDE, maxZ: DEEP },
    },
  });
});

it("holds a corner drag's edge that would push deeper into a table it already overlaps even when the other edge gives back the same overlap area, and still moves the other edge", () => {
  const SIDE = 48 * STUD_LDU;
  const DEPTH = 8 * STUD_LDU;
  const { drag } = planTool([
    { minX: 0, minZ: 0, maxX: SIDE, maxZ: SIDE },
    { minX: SIDE - DEPTH, minZ: 0, maxX: 2 * SIDE, maxZ: SIDE },
  ]);
  const { stoppedAt, tables } = drag([SIDE - 1, SIDE - 1], [SIDE + DEPTH, SIDE / 2]);

  expect({
    stoppedAt,
    first: tables[0],
  }).toEqual({
    stoppedAt: 2,
    first: { minX: 0, minZ: 0, maxX: SIDE, maxZ: SIDE / 2 },
  });
});

function layoutOf(rects: ReadonlyArray<LduRect>) {
  return planTool(rects).drag;
}

it("moves the seams of a block of tables together from any corner they share, also where a corner ends on a long table's edge, along the whole row or column that seam runs, stops a seam one guide step short of a table's far edge, keeps a table from growing into an outsider, and leaves a library table's seam where it is", () => {
  const { plans, surfaces, drag } = planTool([]);
  const STEP = 8 * STUD_LDU;
  for (let row = 0; row < 2; row++) {
    for (let column = 0; column < 3; column++) plans.drawTable(table(column * WIDE, row * DEEP));
  }
  const edits: number[] = [];
  plans.onEdit(() => edits.push(edits.length));

  const inside = drag([WIDE - 1, DEEP - 1], [WIDE + STEP - 1, DEEP + STEP - 1]);
  const editsAfterInside = edits.length;
  const seamZ = DEEP + STEP;
  const block = [
    { minX: 0, minZ: 0, maxX: WIDE + STEP, maxZ: seamZ },
    { minX: WIDE + STEP, minZ: 0, maxX: 2 * WIDE, maxZ: seamZ },
    { minX: 2 * WIDE, minZ: 0, maxX: 3 * WIDE, maxZ: seamZ },
    { minX: 0, minZ: seamZ, maxX: WIDE + STEP, maxZ: 2 * DEEP },
    { minX: WIDE + STEP, minZ: seamZ, maxX: 2 * WIDE, maxZ: 2 * DEEP },
    { minX: 2 * WIDE, minZ: seamZ, maxX: 3 * WIDE, maxZ: 2 * DEEP },
  ];

  const outsider = {
    minX: 3 * WIDE + STEP / 2,
    minZ: seamZ + STEP,
    maxX: 4 * WIDE,
    maxZ: 2 * DEEP,
  };
  plans.drawTable(outsider);
  const outerCorner = drag([3 * WIDE - 1, seamZ - 1], [3 * WIDE + 2 * STEP - 1, seamZ - 1]);

  const added = plans.addTableType(CLUB_TABLE);
  if (!added.ok) throw new Error("the club table type was refused");
  plans.drawTable(tableTypeRect({ ...CLUB_TABLE, id: added.value }, 0, 0, 2 * DEEP), added.value);
  const withLibrary = surfaces();
  const atLibrary = drag([1, 2 * DEEP - 1], [1, 2 * DEEP + STEP - 1]);

  const pastFarEdge = layoutOf([table(0, 0), table(WIDE, 0), table(0, DEEP), table(WIDE, DEEP)])(
    [WIDE - 1, DEEP - 1],
    [3 * WIDE - 1, DEEP - 1],
  );
  const junction = layoutOf([
    { minX: 0, minZ: 0, maxX: WIDE, maxZ: 2 * DEEP },
    table(WIDE, 0),
    table(WIDE, DEEP),
  ])([WIDE - 1, DEEP - 1], [WIDE - 1 + STEP, DEEP - 1 + STEP]);

  const OFF = 2 * STUD_LDU;
  const snappedBeside = layoutOf([
    { minX: 0, minZ: 0, maxX: WIDE + STEP + OFF, maxZ: DEEP },
    table(0, DEEP),
    { minX: WIDE, minZ: DEEP, maxX: WIDE + 3 * STEP, maxZ: 2 * DEEP },
  ])([WIDE - 1, DEEP + 1], [WIDE - 1 + STEP, DEEP + 1]);
  const released = layoutOf([
    table(0, 0),
    table(WIDE, 0),
    { minX: 0, minZ: DEEP, maxX: 2 * WIDE, maxZ: 2 * DEEP },
    {
      minX: WIDE + STUD_LDU,
      minZ: DEEP + 3 * STUD_LDU,
      maxX: 2 * WIDE,
      maxZ: DEEP + 6 * STUD_LDU,
    },
    { minX: WIDE / 4, minZ: DEEP + STUD_LDU, maxX: WIDE / 2, maxZ: DEEP + 4 * STUD_LDU },
  ])([WIDE - 1, DEEP - 1], [WIDE - 1 + STEP, DEEP - 1 + STEP]);

  const NARROW = 5 * STUD_LDU;
  const narrowPair = [
    table(0, 0),
    { minX: WIDE, minZ: 0, maxX: WIDE + NARROW, maxZ: DEEP },
    table(0, DEEP),
    { minX: WIDE, minZ: DEEP, maxX: WIDE + NARROW, maxZ: 2 * DEEP },
  ];
  const narrowAlong = layoutOf(narrowPair)([WIDE - 1, DEEP - 1], [WIDE - 1, DEEP - 1 + STEP]);
  const farBeside = layoutOf([
    table(0, 0),
    table(WIDE, 0),
    { minX: 0, minZ: DEEP, maxX: 2 * WIDE, maxZ: 4 * DEEP },
    {
      minX: WIDE + STEP + OFF,
      minZ: 3 * DEEP,
      maxX: 2 * WIDE,
      maxZ: 4 * DEEP,
    },
  ])([WIDE - 1, DEEP - 1], [WIDE - 1 + STEP, DEEP - 1]);
  const overlapping = [
    table(0, 0),
    table(WIDE, 0),
    { minX: WIDE, minZ: 16 * STUD_LDU, maxX: 80 * STUD_LDU, maxZ: 40 * STUD_LDU },
  ];
  const heldOverlap = layoutOf(overlapping)([WIDE - 1, DEEP - 1], [WIDE - 1 - STEP, DEEP - 1]);
  const besideOwnCorner = { minX: WIDE / 2, minZ: DEEP, maxX: WIDE - OFF, maxZ: 2 * DEEP };
  const ownCorner = layoutOf([table(0, 0), besideOwnCorner])(
    [WIDE - 1, DEEP - 1],
    [WIDE - 1 + STEP, DEEP - 1],
  );

  expect({
    inside,
    editsAfterInside,
    outerCorner,
    atLibrary,
    pastFarEdge,
    junction,
    snappedBeside,
    released: {
      x: released.tables[0]?.maxX,
      z: released.tables[0]?.maxZ,
    },
    narrowAlong: {
      x: narrowAlong.tables[0]?.maxX,
      z: narrowAlong.tables[0]?.maxZ,
    },
    farBeside: farBeside.tables[0]?.maxX,
    heldOverlap,
    ownCorner,
  }).toEqual({
    inside: { stoppedAt: null, tables: block },
    editsAfterInside: 1,
    outerCorner: {
      stoppedAt: 7,
      tables: [
        ...block.map((rect, index) => (index % 3 === 2 ? { ...rect, maxX: outsider.minX } : rect)),
        outsider,
      ],
    },
    atLibrary: { stoppedAt: 8, tables: withLibrary },
    pastFarEdge: {
      stoppedAt: 2,
      tables: [
        { minX: 0, minZ: 0, maxX: 2 * WIDE - STEP, maxZ: DEEP },
        { minX: 2 * WIDE - STEP, minZ: 0, maxX: 2 * WIDE, maxZ: DEEP },
        { minX: 0, minZ: DEEP, maxX: 2 * WIDE - STEP, maxZ: 2 * DEEP },
        { minX: 2 * WIDE - STEP, minZ: DEEP, maxX: 2 * WIDE, maxZ: 2 * DEEP },
      ],
    },
    junction: {
      stoppedAt: null,
      tables: [
        { minX: 0, minZ: 0, maxX: WIDE + STEP, maxZ: 2 * DEEP },
        { minX: WIDE + STEP, minZ: 0, maxX: 2 * WIDE, maxZ: DEEP + STEP },
        { minX: WIDE + STEP, minZ: DEEP + STEP, maxX: 2 * WIDE, maxZ: 2 * DEEP },
      ],
    },
    snappedBeside: {
      stoppedAt: null,
      tables: [
        { minX: 0, minZ: 0, maxX: WIDE + STEP + OFF, maxZ: DEEP },
        { minX: 0, minZ: DEEP, maxX: WIDE + STEP + OFF, maxZ: 2 * DEEP },
        { minX: WIDE + STEP + OFF, minZ: DEEP, maxX: WIDE + 3 * STEP, maxZ: 2 * DEEP },
      ],
    },
    released: { x: WIDE + STEP, z: DEEP + STUD_LDU },
    narrowAlong: { x: WIDE, z: DEEP + STEP },
    farBeside: WIDE + STEP,
    heldOverlap: { stoppedAt: 3, tables: overlapping },
    ownCorner: {
      stoppedAt: null,
      tables: [{ ...table(0, 0), maxX: WIDE + STEP }, besideOwnCorner],
    },
  });
});

const PRESSES: ReadonlyArray<TablePress> = [
  "resize-x",
  "resize-z",
  "resize-xz",
  "resize-zx",
  "move",
  "draw",
];

it("picks each table handle's cursor from the direction its drag takes on screen, so a camera turned a quarter turn swaps the edge cursors and the corner cursors", () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  const camera = container.get(EDITOR_CAMERA);
  const cursors = () => PRESSES.map((press) => tableCursor(press, camera));
  const northUp = cursors();
  const yaw = camera.savedView().yaw;
  camera.orbit(1, 0);
  const radiansPerPx = camera.savedView().yaw - yaw;
  camera.orbit(Math.PI / 2 / radiansPerPx - 1, 0);
  const turned = cursors();

  expect({ northUp, turned }).toEqual({
    northUp: ["ew-resize", "ns-resize", "nwse-resize", "nesw-resize", "move", "crosshair"],
    turned: ["ns-resize", "ew-resize", "nesw-resize", "nwse-resize", "move", "crosshair"],
  });
});
