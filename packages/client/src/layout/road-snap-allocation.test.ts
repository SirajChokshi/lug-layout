import { allocationWindows } from "@brr/config/allocation";
import {
  KernelRoadWorld,
  NO_STUD,
  RoadSnaps,
  type RoadHeight,
  type RoadPlacement,
  type RoadSurface,
} from "@brr/domain";
import { expect, it } from "vitest";
import measured from "../../../../docs/verified-facts/geometry.json" with { type: "json" };
import { ANY_TURN, HELD_TURN, PlacedRoads } from "./kernel-roads.ts";
import { layoutKernelForTests } from "./layout-module.test-support.ts";

const STUD = 20;
const PLATE_SPAN = 640;
const BEYOND_THE_OPEN_END = PLATE_SPAN / 2 + 200;
const CURSOR_STUDS = 31;
const WINDOW_CALLS = 2_000;
const WARM_WINDOWS = 4;
const WINDOWS = 5;
const QUARTER_TURNS = 4;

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

it("searches road snaps for a held road plate at a new stud every call, at the resting height and at a group's fixed height, allocating nothing through the layout module once warm", async () => {
  const world = new KernelRoadWorld(await layoutKernelForTests());
  const straight = roadBaseplate("44336");
  const curve = roadBaseplate("44342");
  const placed: ReadonlyArray<RoadPlacement> = [
    { id: 1, x: 0, z: 0, yLdu: 0, rot: 0, surface: straight },
    { id: 2, x: PLATE_SPAN, z: 0, yLdu: 0, rot: 1, surface: curve },
    { id: 3, x: 0, z: 2 * PLATE_SPAN, yLdu: 0, rot: 0, surface: straight },
  ];
  for (const placement of placed) world.add(placement);
  const roads = PlacedRoads.live(() => world);
  const snaps = new RoadSnaps();
  const resting: RoadHeight = { fixedYLdu: null, tablePlates: 0 };
  const group = { fixedYLdu: 0, tablePlates: 0 };
  let call = 0;
  let found = 0;
  const search = (): void => {
    const step = call++ % CURSOR_STUDS;
    const x = (step - (CURSOR_STUDS >> 1)) * STUD;
    const z = step % 2 === 0 ? BEYOND_THE_OPEN_END : -BEYOND_THE_OPEN_END;
    roads.snapsNear(straight, step % QUARTER_TURNS, 1, resting, x, z, ANY_TURN, snaps);
    found += snaps.count;
    if (roads.snapToEdge(curve, step % QUARTER_TURNS, -1, group, x, z, HELD_TURN, snaps)) found++;
  };
  const windows = allocationWindows(search, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
  });
  expect({ windows, searchedSomething: found > 0 }).toEqual({
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
    searchedSomething: true,
  });
}, 120_000);
