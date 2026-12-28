import {
  emptyFacts,
  FACT_NEVER_PRODUCED,
  FACT_UNVERIFIABLE_ELEMENTS,
  LABEL_AT,
  NO_MEETINGS,
  OutlineEdges,
  PlanDelta,
  TRACK_MIXED_POWER,
  TRACK_REVERSING,
  TRACK_OPEN_END,
  TrackOutline,
  type LduRect,
  type MmRect,
  type OutlineRing,
  type TrainClearanceGap,
} from "@brr/domain";
import { lduFromMm, pose16, STUD_LDU, zeta16 } from "@brr/math";
import type { RpcPort } from "@brr/rpc";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { Container } from "inversify";
import { expect, it } from "vitest";
import type { BillOfMaterials } from "../bom/bom-service.ts";
import { mainThreadModules } from "../client.module.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import { bindTestLayoutLoader, loopbackLayout } from "../layout/layout-module.test-support.ts";
import { EACH_TABLE_AREA, ROOM_AREA, type SheetArea } from "../sheets/sheet-areas.ts";
import type { SheetContent } from "../sheets/sheet-document.ts";
import { MAIN_PLAN_LAYERS } from "../sheets/sheet-sets.ts";
import {
  BOM_SERVICE,
  LAYOUT_DRIVE,
  LAYOUT_LINK,
  LAYOUT_WORKER,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
} from "../tokens.ts";
import { writeFullRebuild, type PlanModelSource } from "./plan-producer.ts";
import { interleavedRows, type ISheetDownloadSource } from "./plan-sheet-service.ts";
import type { SheetNote } from "./plan-sheet.ts";

function countedNothing(planId: string): Partial<BillOfMaterials> {
  return {
    scope: { kind: "plan", planId },
    placements: 0,
    vehicles: 0,
    listed: { parts: 0, lines: 0 },
    notCounted: [],
  };
}

const useTestEngine = await preloadedLayoutEngine();

interface HeldWorker {
  holding: boolean;
  readonly queued: Array<() => void>;
}

function hall(widthMm: number, depthMm: number, worker?: HeldWorker) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  if (worker) {
    bindTestLayoutLoader(container);
    const loopback = loopbackLayout();
    container.rebind(LAYOUT_WORKER).toConstantValue((): RpcPort => {
      const port = loopback.start();
      return {
        postMessage: (message, transfer) => port.postMessage(message, transfer),
        addEventListener: (type, listener) =>
          port.addEventListener(type, (event) => {
            const held = { data: structuredClone(event.data) };
            worker.queued.push(() => listener(held));
            if (!worker.holding)
              setImmediate(() => {
                if (!worker.holding) for (const deliver of worker.queued.splice(0)) deliver();
              });
          }),
        onFailure: () => undefined,
      };
    });
    container.rebind(LAYOUT_DRIVE).toConstantValue(loopback.drive);
  } else useTestEngine(container);
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: widthMm,
    roomDepthMm: depthMm,
    originChunkX: 0,
    originChunkZ: 0,
  });
  container.rebind(BOM_SERVICE).toConstantValue({
    billOfMaterials: async () => countedNothing(planId) as BillOfMaterials,
    ownVsBuy: async () => {
      throw new Error("a sheet compares no parts list");
    },
    libraryBudget: () => {
      throw new Error("a sheet keeps no library budget");
    },
  });
  return {
    plans,
    planId,
    sheets: container.get(PLAN_SHEET_SERVICE),
    layout: container.get(LAYOUT_LINK),
  };
}

type Hall = ReturnType<typeof hall>;

function sourceWith(notes: ReadonlyArray<SheetNote> = []): ISheetDownloadSource {
  return {
    bomInput: () => {
      throw new Error("a sheet counts no parts here");
    },
    bomRevision: () => "0",
    bomWorld: () => 0,
    itemParts: async () => null,
    placedPartsRevision: () => 0,
    placedParts: () => {
      throw new Error("a sheet counts no placed parts");
    },
    worldName: () => "Show",
    exportName: () => "Show",
    planSheetNotes: () => notes,
    settlePlanChecks: () => undefined,
    inOpenWorld: (read) => read(),
    planSheetShapes: () => ({
      partsOf: () => 1,
      roadwayOf: () => [],
      coloursOf: () => [],
      trackOutlineOf: () => [],
      trackNameOf: () => "",
      trackRuns: (pieces) => Int32Array.from(pieces),
      crossingRamps: [],
    }),
  };
}

async function printed(
  { sheets, planId }: Hall,
  area: SheetArea,
  notes: ReadonlyArray<SheetNote> = [],
  content: SheetContent = "placements",
): Promise<string> {
  const outcome = await sheets.download(sourceWith(notes), planId, {
    selection: { name: "Main plan", content, area, layers: MAIN_PLAN_LAYERS },
    layout: { kind: "fit", paper: "a3", orientation: "auto" },
    format: "svg",
  });
  if (!outcome.ok) throw new Error(outcome.refused.join(" "));
  return new TextDecoder().decode(outcome.file.bytes);
}

function wallsIn(svg: string): OutlineRing[] {
  const [, drawn = ""] = /<path class="room" d="([^"]*)"/u.exec(svg) ?? [];
  return drawn
    .split("M")
    .filter((ring) => ring !== "")
    .map((ring) =>
      ring.split("L").map((corner): readonly [number, number] => {
        const [x = Number.NaN, z = Number.NaN] = corner.split(" ").map(Number);
        return [x, z];
      }),
    );
}

function between(a: number, at: number, b: number): boolean {
  return at >= Math.min(a, b) - 1e-3 && at <= Math.max(a, b) + 1e-3;
}

function hasWallAt(walls: ReadonlyArray<OutlineRing>, xMm: number, zMm: number): boolean {
  const x = lduFromMm(xMm);
  const z = lduFromMm(zMm);
  return walls.some(([from, to]) =>
    from && to ? between(from[0], x, to[0]) && between(from[1], z, to[1]) : false,
  );
}

it("draws the walls round a venue's overlapping room rectangles taken together: none where one room opens into another, none across the corner outside them", async () => {
  const venue = hall(10_000, 8000);
  const rooms: ReadonlyArray<readonly [string, MmRect]> = [
    ["Main hall", { x: 0, z: 0, width: 10_000, depth: 4000 }],
    ["Annex", { x: 6000, z: 3000, width: 4000, depth: 5000 }],
  ];
  for (const [name, rect] of rooms) venue.plans.addVenueItem(venue.planId, "rooms", { name, rect });

  const walls = wallsIn(await printed(venue, ROOM_AREA));

  expect({
    mainHallFront: hasWallAt(walls, 3000, 4000),
    annexSide: hasWallAt(walls, 6000, 6000),
    sharedOuterWall: hasWallAt(walls, 10_000, 3500),
    openingBetweenRooms: hasWallAt(walls, 8000, 4000) || hasWallAt(walls, 8000, 3000),
    cornerOutside: hasWallAt(walls, 3000, 8000) || hasWallAt(walls, 0, 6000),
  }).toEqual({
    mainHallFront: true,
    annexSide: true,
    sharedOuterWall: true,
    openingBetweenRooms: false,
    cornerOutside: false,
  });
});

const SEAM_X_LDU = lduFromMm(2600);
const ON_TABLES_Z_LDU = lduFromMm(1200);

const MODELS = ["my-bridge", "my-canopy", "my-yard", "my-spur"];
const STRAIGHT_STUDS = 16;
const HALF_WIDTH_UNITS = 80 * OUTLINE_UNITS_PER_LDU;
const LEFT_TAB_UNITS = -9 * OUTLINE_UNITS_PER_LDU;
const RIGHT_TAB_UNITS = (STRAIGHT_STUDS * STUD_LDU + 9) * OUTLINE_UNITS_PER_LDU;
const EAST = 0;
const WEST = 8;

function studsAt(xStuds: number, zStuds: number) {
  return zeta16([BigInt(xStuds), 0n, 0n, 0n, BigInt(zStuds), 0n, 0n, 0n]);
}

function straightWithTabs(xLdu: number, zLdu: number): TrackOutline {
  return new TrackOutline(
    new OutlineEdges([
      [
        [LEFT_TAB_UNITS, -HALF_WIDTH_UNITS],
        [RIGHT_TAB_UNITS, -HALF_WIDTH_UNITS],
        [RIGHT_TAB_UNITS, HALF_WIDTH_UNITS],
        [LEFT_TAB_UNITS, HALF_WIDTH_UNITS],
      ],
    ]),
    pose16(studsAt(xLdu / STUD_LDU, zLdu / STUD_LDU), EAST),
    [pose16(studsAt(0, 0), WEST), pose16(studsAt(STRAIGHT_STUDS, 0), EAST)],
  );
}

function standingAcross(
  order: number,
  id: string,
  depth: number,
  footing: readonly [number, number],
  body: readonly [number, number],
  trackFrom: number | null = null,
): PlanModelSource {
  const z = ON_TABLES_Z_LDU + depth;
  return {
    id: order,
    order,
    handle: { chunkKey: 5, slot: order, x: SEAM_X_LDU, z, name: null },
    placeable: { id, label: id },
    box: {
      minX: SEAM_X_LDU + body[0],
      minY: 0,
      minZ: z - 100,
      maxX: SEAM_X_LDU + body[1],
      maxY: 100,
      maxZ: z + 100,
    },
    shape: {
      footing: Float64Array.of(footing[0], -100, footing[1], 100),
      occupancy: Float64Array.of(body[0], -100, body[1], 100),
    },
    carried:
      trackFrom === null
        ? null
        : { outlines: [straightWithTabs(SEAM_X_LDU + trackFrom, z)], bodyBox: null },
    facts: emptyFacts(),
    meetings: NO_MEETINGS,
  };
}

it("lists a user's model standing across two tables on both tables' setup sheets, whether or not the two are marked one top, and one that only overhangs its neighbour, or joins track at the seam, on its own table's alone", async () => {
  const listed: string[][] = [];
  for (const oneTop of [false, true]) {
    const venue = hall(10_000, 8000);
    const { plans, planId } = venue;
    const table = { z: 1000, width: 1600, depth: 800 };
    plans.addTable(planId, { name: "Table 1", rect: { ...table, x: 1000 }, heightMm: 730 });
    plans.addTable(planId, { name: "Table 2", rect: { ...table, x: 2600 }, heightMm: 730 });
    if (oneTop) plans.joinTables(planId, 1, 2, true);
    const delta = new PlanDelta();
    writeFullRebuild(
      delta,
      [
        standingAcross(1, "my-bridge.ldr", 0, [-400, 380], [-400, 380]),
        standingAcross(2, "my-canopy.ldr", 200, [-400, 0], [-400, 200]),
        standingAcross(3, "my-yard.ldr", 400, [-400, 0], [-400, 9], -320),
        standingAcross(4, "my-spur.ldr", 600, [-400, 0], [-400, 169], -160),
      ],
      null,
    );
    plans.apply(delta);
    const pages = (await printed(venue, EACH_TABLE_AREA)).split("<title>").slice(1);
    listed.push(
      ["Table 1", "Table 2"].map((name) => {
        const page = pages.filter((text) => text.split("<", 1)[0]?.includes(name)).join("");
        return MODELS.filter((model) => page.includes(model)).join(", ");
      }),
    );
  }

  expect(listed).toEqual([
    ["my-bridge, my-canopy, my-yard, my-spur", "my-bridge, my-spur"],
    ["my-bridge, my-canopy, my-yard, my-spur", "my-bridge, my-spur"],
  ]);
});

function placeAcrossTwoTables({ plans, planId }: Hall): void {
  const table = { z: 1000, width: 1600, depth: 800 };
  plans.addTable(planId, { name: "Table 1", rect: { ...table, x: 1000 }, heightMm: 730 });
  plans.addTable(planId, { name: "Table 2", rect: { ...table, x: 2600 }, heightMm: 730 });
  const delta = new PlanDelta();
  writeFullRebuild(
    delta,
    [
      standingAcross(1, "my-bridge.ldr", 0, [-400, 380], [-400, 380]),
      standingAcross(4, "my-spur.ldr", 600, [-400, 0], [-400, 169], -160),
    ],
    null,
  );
  plans.apply(delta);
}

it("prints every model and carried track across a table seam when the layout worker answers after the download starts", async () => {
  const worker: HeldWorker = { holding: false, queued: [] };
  const delayed = hall(10_000, 8000, worker);
  await delayed.layout.start();
  worker.holding = true;
  placeAcrossTwoTables(delayed);

  const downloading = printed(delayed, ROOM_AREA);
  const state = { finished: false };
  void downloading.finally(() => {
    state.finished = true;
  });
  for (let round = 0; round < 20; round++) await new Promise((resolve) => setImmediate(resolve));
  const finishedWhileHeld = state.finished;
  worker.holding = false;
  for (let round = 0; round < 200 && !state.finished; round++) {
    for (const deliver of worker.queued.splice(0)) deliver();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const actual = textsIn(await downloading);
  const text = actual.join(" ").replaceAll(/\s+/gu, " ");

  expect({
    finishedWhileHeld,
    model: text.includes("my-bridge.ldr stands across the seam"),
    track: text.includes("Track carried by 2 · my-spur.ldr stands across the seam"),
    actual,
  }).toEqual({
    finishedWhileHeld: false,
    model: true,
    track: true,
    actual: textsIn(await printed(delayed, ROOM_AREA)),
  });
});

function textsIn(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map((match) => match[1] ?? "");
}

function standingAt(
  order: number,
  id: string,
  xMm: number,
  zMm: number,
  fact: readonly [number, number] | null = null,
): PlanModelSource {
  const facts = emptyFacts();
  if (fact !== null) facts[fact[0]] = fact[1];
  const x = lduFromMm(xMm);
  const z = lduFromMm(zMm);
  return {
    id: order,
    order,
    handle: { chunkKey: 5, slot: order, x, z, name: null },
    placeable: { id, label: id },
    box: { minX: x, minY: 0, minZ: z, maxX: x + 320, maxY: 100, maxZ: z + 320 },
    shape: null,
    carried: null,
    facts,
    meetings: NO_MEETINGS,
  };
}

function printedMatches(svg: string, pattern: RegExp): RegExpMatchArray | null {
  return textsIn(svg).join(" ").replaceAll(/\s+/gu, " ").match(pattern);
}

function movedOnBothAxes(rect: LduRect, byLdu: number): LduRect {
  return {
    minX: rect.minX + byLdu,
    minZ: rect.minZ + byLdu,
    maxX: rect.maxX + byLdu,
    maxZ: rect.maxZ + byLdu,
  };
}

it("prints a table's distances from the left and back walls, a track end's place on its table and the room's size, by the walls it draws: an L of two rooms away from the plan's corner prints them unchanged once a table dropped past its walls is put back", async () => {
  const venue = hall(10_000, 8000);
  const { plans, planId } = venue;
  const rooms: ReadonlyArray<readonly [string, MmRect]> = [
    ["Annex", { x: 5000, z: 3500, width: 3000, depth: 3000 }],
    ["Main hall", { x: 1000, z: 500, width: 7000, depth: 3000 }],
  ];
  for (const [name, rect] of rooms) plans.addVenueItem(planId, "rooms", { name, rect });
  const tableId = plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 1400, z: 1300, width: 2400, depth: 1200 },
    heightMm: 730,
  });
  const delta = new PlanDelta();
  writeFullRebuild(delta, [], null);
  const track = delta.writeTrackIssues();
  const openEnd = track.add(TRACK_OPEN_END, "", "");
  track.x[openEnd] = lduFromMm(2000);
  track.z[openEnd] = lduFromMm(1700);
  const owner = track.addOwner(openEnd, LABEL_AT, "my-siding.ldr", 0);
  track.setOwnerBox(owner, Float64Array.of(4000, 0, 4090, 5000, 56, 4410), 0);
  plans.apply(delta);
  const byTheWalls = async () => {
    const mainPlan = await printed(venue, ROOM_AREA);
    const tablePlan = await printed(venue, ROOM_AREA, [], "tables");
    const tableSheet = await printed(venue, EACH_TABLE_AREA);
    return {
      room: printedMatches(mainPlan, /Room [^·]+ · [\d.]+ × [\d.]+ cm/gu),
      trackEnd: printedMatches(
        mainPlan,
        /on Table 1, [\d.]+ studs from the left and [\d.]+ studs from the back/gu,
      ),
      schedule: printedMatches(tablePlan, /[\d.]+, [\d.]+ cm/gu),
      titleAndLabel: printedMatches(
        tableSheet,
        /from the left wall [^,]+, from the back wall [^c]+ cm/gu,
      ),
    };
  };

  const before = await byTheWalls();
  const [table] = plans.regionView(planId).tables;
  if (!table) throw new Error("the plan has no table");
  plans.placeTable(planId, tableId, movedOnBothAxes(table.surface, -lduFromMm(2560)));
  plans.placeTable(planId, tableId, table.surface);
  const putBack = await byTheWalls();

  const fromWalls = "from the left wall 50 studs · 40 cm, from the back wall 100 studs · 80 cm";
  const byTheDrawnWalls = {
    room: ["Room 875 × 750 studs · 700 × 600 cm"],
    trackEnd: ["on Table 1, 75 studs from the left and 50 studs from the back"],
    schedule: ["40, 80 cm"],
    titleAndLabel: [fromWalls, fromWalls],
  };
  expect({ before, putBack }).toEqual({ before: byTheDrawnWalls, putBack: byTheDrawnWalls });
});

function printedWithRailVehicles(railVehicles: number): string[] {
  const { plans, planId, sheets } = hall(4000, 3000);
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 400, z: 400, width: 2400, depth: 1200 },
    heightMm: 730,
  });
  const delta = new PlanDelta();
  writeFullRebuild(
    delta,
    [
      standingAt(1, "my-station.ldr", 600, 600),
      standingAt(2, "my-signal-box.ldr", 1200, 600),
      standingAt(3, "my-goods-shed.ldr", 1800, 600),
    ],
    null,
  );
  plans.apply(delta);
  const partsList: Partial<BillOfMaterials> = {
    scope: { kind: "plan", planId },
    placements: 3 + railVehicles,
    vehicles: railVehicles,
    listed: { parts: 40 + 300 * railVehicles, lines: 6 },
    notCounted: [],
  };
  return textsIn(sheets.printable(sourceWith(), planId, partsList as BillOfMaterials)).filter(
    (text) => /^Parts list:|^Total:|rail vehicle/u.test(text),
  );
}

it("counts the rail vehicles in a plan's parts list apart from its placements on a printed sheet, so the key's total agrees with the parts list line, and says under the key that they aren't drawn on the plan", () => {
  expect({
    withATrain: printedWithRailVehicles(2),
    without: printedWithRailVehicles(0),
  }).toEqual({
    withATrain: [
      "Parts list: 640 parts in 6 part and colour lines, from 3 placements and 2 rail vehicles",
      "Total: 3 placements",
      "Not drawn on the plan: 2 rail vehicles, counted in the parts list",
    ],
    without: [
      "Parts list: 40 parts in 6 part and colour lines, from 3 placements",
      "Total: 3 placements",
    ],
  });
});

function printedWithTrainCheck(gap: TrainClearanceGap | null) {
  const { plans, planId, sheets } = hall(4000, 3000);
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 400, z: 400, width: 2400, depth: 1200 },
    heightMm: 730,
  });
  const delta = new PlanDelta();
  writeFullRebuild(delta, [standingAt(1, "my-station.ldr", 600, 600)], null);
  plans.apply(delta);
  plans.setTrains(1);
  plans.setTrainClearance(new Map(), gap);
  const texts = textsIn(
    sheets.printable(sourceWith(), planId, countedNothing(planId) as BillOfMaterials),
  );
  const all = texts.join(" ").replaceAll(/\s+/gu, " ");
  return {
    verdict: texts.find((text) => /not made yet|Buildable/u.test(text)),
    saysChecking: all.includes("Checking the trains"),
    listsTheCheck: all.includes("Trains past the models (not checked for 1 model)"),
    saysWhy: all.includes("Trains weren't checked against the models: the track has an open end."),
  };
}

it('prints a train check that is still running as a check not made yet, not as a warning that reads "Checking…" on paper, and still prints why trains couldn\'t be checked', () => {
  expect({
    running: printedWithTrainCheck({ kind: "checking" }),
    couldNot: printedWithTrainCheck({ kind: "unchecked", reason: "the track has an open end." }),
    done: printedWithTrainCheck(null),
  }).toEqual({
    running: {
      verdict: "1 check not made yet",
      saysChecking: false,
      listsTheCheck: true,
      saysWhy: false,
    },
    couldNot: {
      verdict: "1 warning · 1 check not made yet",
      saysChecking: false,
      listsTheCheck: true,
      saysWhy: true,
    },
    done: {
      verdict: "Buildable as planned",
      saysChecking: false,
      listsTheCheck: false,
      saysWhy: false,
    },
  });
});

it("says in a printed key how many part and colour pairs of a model were never produced or can't be checked, as the plan's rows do, not that the model was never made in a colour", () => {
  const { plans, planId, sheets } = hall(4000, 3000);
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 400, z: 400, width: 2400, depth: 1200 },
    heightMm: 730,
  });
  const delta = new PlanDelta();
  writeFullRebuild(
    delta,
    [
      standingAt(1, "my-corner-garage.ldr", 600, 600, [FACT_NEVER_PRODUCED, 4]),
      standingAt(2, "my-kiosk.ldr", 1200, 600, [FACT_NEVER_PRODUCED, 1]),
      standingAt(3, "my-goods-shed.ldr", 1800, 600, [FACT_UNVERIFIABLE_ELEMENTS, 3]),
    ],
    null,
  );
  plans.apply(delta);

  const key = textsIn(
    sheets.printable(sourceWith(), planId, countedNothing(planId) as BillOfMaterials),
  ).filter((text) => text.startsWith("my-"));

  expect(key).toEqual([
    "my-corner-garage.ldr · error: 4 part and colour pairs never produced",
    "my-kiosk.ldr · error: 1 part and colour pair never produced",
    "my-goods-shed.ldr · warning: 3 part and colour pairs can't be checked",
  ]);
});

it.each([
  ["reversing", "inside", TRACK_REVERSING, 2000, "Reversing loop through 1 · my-inside-loop.ldr ("],
  [
    "reversing",
    "outside",
    TRACK_REVERSING,
    20000,
    "Reversing loop through 1 · my-inside-loop.ldr (",
  ],
  [
    "mixed-power",
    "outside",
    TRACK_MIXED_POWER,
    20000,
    "Powered and unpowered rails in one loop through 1 · my-inside-loop.ldr and my-outside-loop.ldr",
  ],
])(
  "prints the numbered name of a %s loop that continues through another model %s the plan",
  async (_, __, kind, secondX, expected) => {
    const venue = hall(4000, 3000);
    const { plans } = venue;
    const inside = standingAt(1, "my-inside-loop.ldr", 600, 600);
    const outside = standingAt(2, "my-outside-loop.ldr", secondX, 600);
    const delta = new PlanDelta();
    writeFullRebuild(delta, [inside, outside], null);
    const track = delta.writeTrackIssues();
    const loop = track.add(kind, "", "");
    track.x[loop] = lduFromMm(650);
    track.z[loop] = lduFromMm(650);
    for (const model of [inside, outside]) {
      const owner = track.addOwner(loop, LABEL_AT, model.placeable.label, model.handle.slot);
      track.ownerChunkKey[owner] = model.handle.chunkKey;
      const { minX, minY, minZ, maxX, maxY, maxZ } = model.box;
      track.setOwnerBox(owner, Float64Array.of(minX, minY, minZ, maxX, maxY, maxZ), 0);
    }
    plans.apply(delta);

    const text = textsIn(await printed(venue, ROOM_AREA))
      .join(" ")
      .replaceAll(/\s+/gu, " ");
    expect(text).toContain(expected);
  },
);

it("models are interleaved when they reach into each other's box, seen from above and from the side, not a house on a baseplate or neighbours side by side", () => {
  const boxes = [
    { minX: 0, minY: 0, minZ: 0, maxX: 960, maxY: 240, maxZ: 960 },
    { minX: 400, minY: 8, minZ: 400, maxX: 480, maxY: 48, maxZ: 440 },
    { minX: 960, minY: 0, minZ: 0, maxX: 1600, maxY: 4, maxZ: 640 },
    { minX: 1000, minY: 4, minZ: 40, maxX: 1200, maxY: 300, maxZ: 200 },
  ];
  const side =
    (name: keyof (typeof boxes)[number]) =>
    (row: number): number =>
      boxes[row]?.[name] ?? 0;
  const rows = {
    minX: side("minX"),
    minY: side("minY"),
    minZ: side("minZ"),
    maxX: side("maxX"),
    maxY: side("maxY"),
    maxZ: side("maxZ"),
  };
  expect([...interleavedRows(rows, [3, 2, 1, 0])].toSorted((a, b) => a - b)).toEqual([0, 1]);
});
