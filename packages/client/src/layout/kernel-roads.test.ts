import {
  KernelRoadWorld,
  LIVE_ROAD_VIEW,
  NO_STUD,
  RoadFit,
  RoadSnaps,
  type RoadFitCounts,
  type RoadHeight,
  type RoadPlacement,
  type RoadSurface,
} from "@brr/domain";
import { describe, expect, it } from "vitest";
import measured from "../../../../docs/verified-facts/geometry.json" with { type: "json" };
import { ANY_TURN, PlacedRoads } from "./kernel-roads.ts";
import { layoutKernelForTests } from "./layout-module.test-support.ts";

const kernel = await layoutKernelForTests();

const STUD = 20;
const PLATE_SPAN = 640;
const QUARTER_TURNS = [0, 1, 2, 3];
const ON_THE_TABLE: RoadHeight = { fixedYLdu: 0, tablePlates: 0 };
const RESTING: RoadHeight = { fixedYLdu: null, tablePlates: 0 };
const TOP_BOX_FLOATS = 5;

interface CellExtent {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

function cellExtent(placement: RoadPlacement): CellExtent {
  const { surface, rot } = placement;
  const cos = [1, 0, -1, 0][rot] ?? 1;
  const sin = [0, 1, 0, -1][rot] ?? 0;
  const half = STUD / 2;
  const corners = [
    [0, 0],
    [surface.columns - 1, 0],
    [0, surface.rows - 1],
    [surface.columns - 1, surface.rows - 1],
  ].map(([column = 0, row = 0]) => {
    const localX = surface.minX + column * STUD + half;
    const localZ = surface.minZ + row * STUD + half;
    return [placement.x + cos * localX + sin * localZ, placement.z - sin * localX + cos * localZ];
  });
  return {
    minX: Math.min(...corners.map(([x = 0]) => x)) - half,
    maxX: Math.max(...corners.map(([x = 0]) => x)) + half,
    minZ: Math.min(...corners.map(([, z = 0]) => z)) - half,
    maxZ: Math.max(...corners.map(([, z = 0]) => z)) + half,
  };
}

function roadBaseplate(part: string): RoadSurface {
  const zones = measured.roadStudZones.find((entry) => entry.part === part);
  if (!zones) throw new Error(`${part} is not measured`);
  const rows = zones.map.length;
  const columns = zones.map[0]?.length ?? 0;
  const top = new Int32Array(rows * columns);
  const stud = new Int32Array(rows * columns).fill(NO_STUD);
  const road = new Uint8Array(rows * columns).fill(1);
  zones.map.forEach((line, row) => {
    for (let column = 0; column < columns; column++) {
      if (line[column] !== "o") continue;
      stud[row * columns + column] = 0;
      road[row * columns + column] = 0;
    }
  });
  return {
    minX: (-columns * STUD) / 2,
    minZ: (-rows * STUD) / 2,
    columns,
    rows,
    topSixteenths: top,
    studSixteenths: stud,
    road,
    occupied: new Uint8Array(top.length).fill(1),
  };
}

function allRoad(columns: number, rows: number): RoadSurface {
  return {
    minX: (-columns * STUD) / 2,
    minZ: (-rows * STUD) / 2,
    columns,
    rows,
    topSixteenths: new Int32Array(rows * columns),
    studSixteenths: new Int32Array(rows * columns).fill(NO_STUD),
    road: new Uint8Array(rows * columns).fill(1),
    occupied: new Uint8Array(rows * columns).fill(1),
  };
}

function rowsOf(surface: RoadSurface, from: number, count: number): RoadSurface {
  const start = from * surface.columns;
  const end = start + count * surface.columns;
  return {
    minX: surface.minX,
    minZ: (-count * STUD) / 2,
    columns: surface.columns,
    rows: count,
    topSixteenths: surface.topSixteenths.slice(start, end),
    studSixteenths: surface.studSixteenths.slice(start, end),
    occupied: surface.occupied.slice(start, end),
    road: surface.road.slice(start, end),
  };
}

function roadWorld(placements: ReadonlyArray<RoadPlacement>): KernelRoadWorld {
  const roads = new KernelRoadWorld(kernel);
  for (const placement of placements) roads.add(placement);
  return roads;
}

function world(placements: ReadonlyArray<RoadPlacement>): PlacedRoads {
  const roads = roadWorld(placements);
  return PlacedRoads.live(() => roads);
}

const snapped = new RoadSnaps();

function snapOf(
  roads: PlacedRoads,
  surface: RoadSurface,
  preferredRot: number,
  direction: 1 | -1,
  height: RoadHeight,
  cursorX: number,
  cursorZ: number,
  turns: number,
) {
  if (
    !roads.snapToEdge(surface, preferredRot, direction, height, cursorX, cursorZ, turns, snapped)
  ) {
    return null;
  }
  return {
    x: snapped.x[0] ?? 0,
    z: snapped.z[0] ?? 0,
    rot: snapped.rot[0] ?? 0,
    metCells: snapped.metCells[0] ?? 0,
    joinedCells: snapped.joinedCells[0] ?? 0,
    joinedRoadCells: snapped.joinedRoadCells[0] ?? 0,
  };
}

function counted(pieces: ReadonlyArray<RoadPlacement>, at: RoadPlacement): number {
  return world(pieces).overlapCells(at);
}

describe("road overlap at the pose's own height", () => {
  const surface = allRoad(32, 32);
  const held = (x: number, z: number, yLdu = 0): RoadPlacement => ({
    id: -1,
    x,
    z,
    yLdu,
    rot: 0,
    surface,
  });
  const piece = (x: number, z: number, yLdu = 0): RoadPlacement => ({
    id: 1,
    x,
    z,
    yLdu,
    rot: 0,
    surface,
  });
  const half = PLATE_SPAN / 2;

  it("counts the held piece's exact cells on placed road once each, on every side, down to a 1 LDU sliver and at any whole-LDU offset, and none flush beside it", () => {
    expect(counted([piece(half, 0)], held(0, 0))).toBe(16 * 32);
    expect(counted([piece(PLATE_SPAN, 0)], held(0, 0))).toBe(0);
    expect(counted([piece(PLATE_SPAN - 7, 0)], held(0, 0))).toBe(32);
    expect(counted([piece(PLATE_SPAN + 7, 0)], held(0, 0))).toBe(0);
    expect(counted([piece(PLATE_SPAN - 1, 0)], held(0, 0))).toBe(32);
    expect(counted([piece(-(PLATE_SPAN - 1), 0)], held(0, 0))).toBe(32);
    expect(counted([piece(0, PLATE_SPAN - 1)], held(0, 0))).toBe(32);
    expect(counted([piece(0, -(PLATE_SPAN - 1))], held(0, 0))).toBe(32);
    expect(counted([piece(PLATE_SPAN - 1, PLATE_SPAN - 1)], held(0, 0))).toBe(1);
    expect(counted([piece(PLATE_SPAN + 1, 0)], held(0, 0))).toBe(0);
    expect(counted([piece(PLATE_SPAN, 0)], held(7, 0))).toBe(32);
    expect(counted([piece(-(PLATE_SPAN - 7), 0)], held(0, 0))).toBe(32);
    expect(counted([piece(-PLATE_SPAN, 0)], held(-7, 0))).toBe(32);
    expect(counted([piece(-PLATE_SPAN, 0)], held(0, 0))).toBe(0);
    expect(counted([piece(0, PLATE_SPAN - 7)], held(0, 0))).toBe(32);
    expect(counted([piece(0, -(PLATE_SPAN - 7))], held(0, 0))).toBe(32);
    expect(counted([piece(PLATE_SPAN, PLATE_SPAN)], held(0, 0))).toBe(0);
    expect(counted([piece(-2 * PLATE_SPAN, -2 * PLATE_SPAN)], held(0, 0))).toBe(0);
    expect(
      counted([piece(half, 0), { ...piece(-2 * PLATE_SPAN, 2 * PLATE_SPAN), id: 2 }], held(0, 0)),
    ).toBe(16 * 32);
    expect(counted([piece(7 - half, 0), { ...piece(7 + half, 0), id: 2 }], held(0, 0))).toBe(
      32 * 32,
    );
  });

  it("counts a turned non-square surface on its own turned cells", () => {
    const strip = rowsOf(surface, 0, 4);
    const at = (id: number, x: number, z: number, rot: number): RoadPlacement => ({
      id,
      x,
      z,
      yLdu: 0,
      rot,
      surface: strip,
    });
    const across = [at(1, 0, 0, 0)];
    expect(counted(across, at(-1, 0, 0, 1))).toBe(4 * 4);
    expect(counted(across, at(-1, 0, 50, 3))).toBe(4 * 5);
    expect(counted(across, at(-1, half + 20, 0, 1))).toBe(4);
    expect(counted(across, at(-1, half + 30, 0, 1))).toBe(4);
    expect(counted(across, at(-1, half + 40, 0, 1))).toBe(0);
    expect(counted([at(1, 0, 0, 1)], at(-1, 0, 0, 1))).toBe(4 * 32);
  });

  it("counts only cells at the same top, so a plate raised over the held piece is no overlap until the piece rests at its height", () => {
    expect(counted([piece(half, 0, 8)], held(0, 0))).toBe(0);
    expect(counted([piece(half, 0, 8)], held(0, 0, 8))).toBe(16 * 32);
  });

  it("counts road cells over road cells only: sidewalk over sidewalk, or road over sidewalk, is no road overlap", () => {
    const straight = roadBaseplate("44336");
    const at = (id: number, x: number): RoadPlacement => ({
      id,
      x,
      z: 0,
      yLdu: 0,
      rot: 0,
      surface: straight,
    });
    expect(counted([at(1, PLATE_SPAN - 6 * STUD)], at(-1, 0))).toBe(0);
    expect(counted([at(1, PLATE_SPAN - 7 * STUD)], at(-1, 0))).toBe(0);
    expect(counted([at(1, PLATE_SPAN - 13 * STUD)], at(-1, 0))).toBe(32);
  });

  it("finds placed road across bucket edges of the index, from pieces on either side of them", () => {
    const pieces = [-3, -1, 0, 1, 2, 5].map((tile) => piece(tile * PLATE_SPAN + 3, 0, 0));
    const placed = pieces.map((placement, id) => ({ ...placement, id }));
    for (const x of [-2 * PLATE_SPAN, -PLATE_SPAN + 10, 3, PLATE_SPAN - 17, 4 * PLATE_SPAN]) {
      const brute = placed.reduce((sum, one) => sum + Math.min(1, counted([one], held(x, 0))), 0);
      expect(counted(placed, held(x, 0)) > 0, `${x}`).toBe(brute > 0);
    }
    expect(counted(placed, held(3, 0))).toBe(32 * 32);
    expect(counted(placed, held(PLATE_SPAN + 3 - half, 0))).toBe(32 * 32);
    expect(counted(placed, held(4 * PLATE_SPAN + 3, 0))).toBe(0);
  });
});

describe("road-edge snap", () => {
  const straight: RoadPlacement = {
    id: 0,
    x: 0,
    z: 0,
    yLdu: 0,
    rot: 0,
    surface: roadBaseplate("44336"),
  };
  const roads = world([straight]);
  const curve = roadBaseplate("44342");
  const openEnd = cellExtent(straight).maxZ;

  it("turns a curve to whichever quarter turn joins its lanes to an open straight end, from any starting rotation", () => {
    for (const preferred of QUARTER_TURNS) {
      const snap = snapOf(roads, curve, preferred, 1, ON_THE_TABLE, 0, openEnd + 200, ANY_TURN);
      expect(snap).not.toBeNull();
      if (!snap) continue;
      const fit = roads.fit(
        { id: 1, x: snap.x, z: snap.z, yLdu: 0, rot: snap.rot, surface: curve },
        new RoadFit(),
      );
      expect(fit.mismatchedCells).toBe(0);
      expect(fit.joinedRoadCells).toBeGreaterThan(0);
      expect(snap.joinedRoadCells).toBe(fit.joinedRoadCells);
      expect(snap.z - PLATE_SPAN / 2).toBe(openEnd);
    }
  });

  it.each([
    ["next", 1],
    ["previous", -1],
  ] as const)(
    "offers the curve's other lane-joining turn when the user asks for the %s rotation",
    (_, direction) => {
      for (const preferred of QUARTER_TURNS) {
        const first = snapOf(roads, curve, preferred, 1, ON_THE_TABLE, 0, openEnd + 200, ANY_TURN);
        if (!first) throw new Error("the curve does not snap to the open end");
        const turned = (first.rot + direction + 4) % 4;
        const next = snapOf(
          roads,
          curve,
          turned,
          direction,
          ON_THE_TABLE,
          0,
          openEnd + 200,
          ANY_TURN,
        );
        expect(next?.rot).not.toBe(first.rot);
        expect(next?.joinedRoadCells).toBe(first.joinedRoadCells);
      }
    },
  );

  it("snaps a turned non-square end strip flush onto the open end at a turn whose lanes meet it, and never into the end", () => {
    const strip = rowsOf(roadBaseplate("44336"), 0, 2);
    for (const preferred of QUARTER_TURNS) {
      const snap = snapOf(roads, strip, preferred, 1, ON_THE_TABLE, 0, openEnd + 30, ANY_TURN);
      expect(snap, `preferred ${preferred}`).not.toBeNull();
      if (!snap) continue;
      const placed = { id: -1, x: snap.x, z: snap.z, yLdu: 0, rot: snap.rot, surface: strip };
      expect(snap.rot % 2).toBe(0);
      expect(cellExtent(placed).minZ).toBe(openEnd);
      expect(roads.overlapCells(placed)).toBe(0);
      expect(roads.fit(placed, new RoadFit()).mismatchedCells).toBe(0);
    }
  });

  it("snaps a piece beside a sidewalk at the stud under the cursor, part-way along it as well as flush with its corner, meeting exactly the cells that overlap", () => {
    const sideX = cellExtent(straight).maxX;
    for (const cursorZ of [-260, -60, 0, 140, 300]) {
      const snap = snapOf(roads, curve, 0, 1, ON_THE_TABLE, sideX + 300, cursorZ, ANY_TURN);
      expect(snap).toEqual({
        x: sideX + PLATE_SPAN / 2,
        z: cursorZ,
        rot: 2,
        metCells: (PLATE_SPAN - Math.abs(cursorZ - straight.z)) / STUD,
        joinedCells: 0,
        joinedRoadCells: 0,
      });
    }
  });

  it("never snaps a crossroads beside a straight's sidewalk: in line with it a road end would butt into the sidewalk, and it never slides along the edge to where only its corner meets", () => {
    const crossroads = roadBaseplate("44343");
    const sideX = cellExtent(straight).maxX;
    for (const preferred of QUARTER_TURNS) {
      for (const cursorZ of [-260, 0, 300]) {
        const snap = snapOf(
          roads,
          crossroads,
          preferred,
          1,
          ON_THE_TABLE,
          sideX + 300,
          cursorZ,
          ANY_TURN,
        );
        expect(snap).toBeNull();
      }
    }
  });

  it("snaps a clean road join whether or not a crossroads beside it is flush with its corner", () => {
    const turned: RoadPlacement = { ...straight, rot: 3 };
    for (const crossroadsX of [-640, -660, -720]) {
      const crossroads: RoadPlacement = {
        id: 1,
        x: crossroadsX,
        z: -PLATE_SPAN,
        yLdu: 0,
        rot: 3,
        surface: roadBaseplate("44343"),
      };
      const both = world([turned, crossroads]);
      const snap = snapOf(both, straight.surface, 0, 1, ON_THE_TABLE, -400, -160, ANY_TURN);
      expect(snap).toMatchObject({ x: -PLATE_SPAN, z: 0, joinedRoadCells: 20 });
    }
  });

  it("never snaps a piece onto the footprint of a road plate raised above it, where the joining pose isn't there", () => {
    const raised: RoadPlacement = { ...straight, id: 1, z: PLATE_SPAN, yLdu: 8 };
    const placed = roadWorld([straight, raised]);
    const raisedExtent = cellExtent(raised);
    const key = placed.newKey();
    const top = [
      raisedExtent.minX,
      raisedExtent.minZ,
      raisedExtent.maxX,
      raisedExtent.maxZ,
      raised.yLdu,
    ];
    placed.body(key, top, top.length / TOP_BOX_FLOATS, false);
    placed.place(raised.id, key, { x: 0, z: 0, yPlates: 0, rot: 0 }, raisedExtent);
    const both = PlacedRoads.live(() => placed);
    for (const preferred of QUARTER_TURNS) {
      const snap = snapOf(
        both,
        straight.surface,
        preferred,
        1,
        RESTING,
        0,
        openEnd + 200,
        ANY_TURN,
      );
      expect(snap).toBeNull();
    }
  });

  it("snaps a piece flush against a road plate at a sub-stud phase, joining its road end, never into it or short of it", () => {
    for (const offsetZ of [-7, 7]) {
      const offset: RoadPlacement = { ...straight, id: 1, x: PLATE_SPAN, z: PLATE_SPAN + offsetZ };
      const both = world([straight, offset]);
      const snap = snapOf(both, straight.surface, 0, 1, ON_THE_TABLE, PLATE_SPAN + 80, 0, ANY_TURN);
      expect(snap).toEqual({
        x: PLATE_SPAN,
        z: offsetZ,
        rot: 0,
        metCells: 32,
        joinedCells: 32,
        joinedRoadCells: 20,
      });
    }
  });

  it("never snaps an 8-stud dual carriageway end onto a 6-stud road end, whatever the rotation", () => {
    const dual = roadBaseplate("30225b");
    for (const preferred of QUARTER_TURNS) {
      const snap = snapOf(roads, dual, preferred, 1, ON_THE_TABLE, 0, openEnd + 200, ANY_TURN);
      expect(snap).toBeNull();
    }
  });
});

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function pick<T>(random: () => number, choices: ReadonlyArray<T>): T {
  const choice = choices[Math.floor(random() * choices.length)];
  if (choice === undefined) throw new Error("nothing to pick from");
  return choice;
}

type Ask = (view: number, roads: KernelRoadWorld, at: RoadPlacement) => RoadFitCounts | null;

const FAR_EXEMPT_LDU = 1_000_000;
const EXEMPT_ID = -7;
const EXEMPT_SIDE = STUD;

function nearby(recorded: ReadonlyArray<RoadPlacement>, margin: number) {
  const exempt: RoadPlacement = {
    id: EXEMPT_ID,
    x: FAR_EXEMPT_LDU,
    z: FAR_EXEMPT_LDU,
    yLdu: 0,
    rot: 0,
    surface: allRoad(1, 1),
  };
  const roads = roadWorld([...recorded, exempt]);
  return { roads, view: roads.view([EXEMPT_ID], 1, margin - EXEMPT_SIDE) };
}

function whole(recorded: ReadonlyArray<RoadPlacement>) {
  return { roads: roadWorld(recorded), view: LIVE_ROAD_VIEW };
}

const ASKS: ReadonlyArray<Ask> = [
  (view, roads, at) => roads.fit(view, at, new RoadFit()),
  (view, roads, at) => roads.cleanFit(view, at, new RoadFit()),
  (view, roads, at) => roads.cleanContact(view, at, new RoadFit()),
];

function asked(
  ask: Ask,
  { roads, view }: { roads: KernelRoadWorld; view: number },
  at: RoadPlacement,
) {
  return ask(view, roads, at);
}

function fitIn({ roads, view }: { roads: KernelRoadWorld; view: number }, at: RoadPlacement) {
  return roads.fit(view, at, new RoadFit());
}

const PROBES = 600;
const COVERING_PLATES = 81;
const NEARBY_TIMEOUT_MS = 60_000;

function scattered(random: () => number): RoadPlacement[] {
  const surfaces = [allRoad(4, 4), allRoad(8, 2), allRoad(32, 32), roadBaseplate("44336")];
  return Array.from({ length: 120 }, (_, id) => ({
    id: 3 * id + 1,
    x: STUD * Math.floor(random() * 120 - 60) + pick(random, [0, 0, 0, 7]),
    z: STUD * Math.floor(random() * 120 - 60) + pick(random, [0, 0, 13]),
    yLdu: random() < 0.15 ? 8 : 0,
    rot: Math.floor(random() * 4),
    surface: pick(random, surfaces),
  }));
}

describe("the road network without the moved models", () => {
  it(
    "answers every fit, clean fit and clean contact as a network of all its placements does, while queries wander across region borders, other phases, raised plates and overlaps",
    () => {
      const random = seeded(0x4ea7);
      for (const margin of [0, STUD, 3 * STUD, 64 * STUD]) {
        const recorded = scattered(random);
        const regional = nearby(recorded, margin);
        const all = whole(recorded);
        let x = 0;
        let z = 0;
        for (let probe = 0; probe < PROBES; probe++) {
          x += STUD * Math.floor(random() * 9 - 4);
          z += STUD * Math.floor(random() * 9 - 4);
          const at: RoadPlacement = {
            id: -1,
            x: x + pick(random, [0, 0, 7]),
            z: z + pick(random, [0, 0, 13]),
            yLdu: pick(random, [0, 0, 8]),
            rot: Math.floor(random() * 4),
            surface: pick(random, recorded).surface,
          };
          const ask = pick(random, ASKS);
          expect(asked(ask, regional, at)).toEqual(asked(ask, all, at));
        }
      }
    },
    NEARBY_TIMEOUT_MS,
  );

  it("refills for a query whose own cells lie inside the region but whose neighbour beside it doesn't, and joins that neighbour", () => {
    const surface = allRoad(4, 4);
    const side = 4 * STUD;
    const first: RoadPlacement = { id: -1, x: 0, z: 0, yLdu: 0, rot: 0, surface };
    const edge: RoadPlacement = { ...first, x: 2 * STUD };
    const beside: RoadPlacement = { id: 7, x: 2 * STUD + side, z: 0, yLdu: 0, rot: 0, surface };
    const regional = nearby([beside], 2 * STUD);
    const all = whole([beside]);
    expect(fitIn(regional, first)).toEqual(fitIn(all, first));
    const joined = fitIn(regional, edge);
    expect(joined).toEqual(fitIn(all, edge));
    expect(joined.joinedCells).toBe(4);
  });

  it("takes every placement once a refill would claim 80,000 cells, and then answers a query far outside that region with the placements that region left out", () => {
    const surface = allRoad(32, 32);
    const grid: RoadPlacement[] = Array.from({ length: COVERING_PLATES }, (_, k) => ({
      id: k,
      x: (k % 9) * PLATE_SPAN,
      z: Math.floor(k / 9) * PLATE_SPAN,
      yLdu: 0,
      rot: 0,
      surface,
    }));
    const far: RoadPlacement = { id: 500, x: 100 * PLATE_SPAN, z: 0, yLdu: 0, rot: 0, surface };
    const recorded = [...grid, far];
    const regional = nearby(recorded, 9 * PLATE_SPAN);
    const all = whole(recorded);
    const centre: RoadPlacement = {
      id: -1,
      x: 4 * PLATE_SPAN,
      z: 4 * PLATE_SPAN,
      yLdu: 0,
      rot: 0,
      surface,
    };
    expect(fitIn(regional, centre)).toEqual(fitIn(all, centre));
    const besideFar: RoadPlacement = { ...centre, x: 101 * PLATE_SPAN, z: 0 };
    const answer = fitIn(regional, besideFar);
    expect(answer).toEqual(fitIn(all, besideFar));
    expect(answer.joinedCells).toBe(32);
  });
});
