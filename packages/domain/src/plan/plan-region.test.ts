import { expect, it } from "vitest";
import { locationText } from "./location-text.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import {
  mmRectFromWorld,
  mmRectInWorld,
  regionAround,
  type BoundsGrower,
  roomRect,
  type LduRect,
  type PlanRegion,
} from "./plan-region.ts";

const kernel = freshLayoutKernel();
const grow: BoundsGrower = (room, wanted, step) =>
  kernel.boundsGrow(
    room.minX,
    room.maxX,
    wanted.minX,
    wanted.maxX,
    room.minZ,
    room.maxZ,
    wanted.minZ,
    wanted.maxZ,
    step,
  );

const region: PlanRegion = {
  id: "plan-1",
  name: "Room",
  originChunkX: 2,
  originChunkZ: -1,
  footprint: {
    roomWidthMm: 2000,
    roomDepthMm: 1500,
    rooms: [{ id: "r", name: "Hall", rect: { x: 0, z: 0, width: 2000, depth: 1200 } }],
    tables: [
      {
        id: "t",
        number: 1,
        name: "T",
        rect: { x: 128, z: 64, width: 1024, depth: 512 },
        heightMm: 750,
      },
    ],
    obstacles: [
      { id: "o", name: "O", rect: { x: 1500, z: 1000, width: 200, depth: 200 }, kind: "pillar" },
    ],
    aisles: [
      { id: "a", name: "Crew", rect: { x: 128, z: 576, width: 1024, depth: 600 }, side: "crew" },
    ],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

it.each<[string, LduRect, LduRect]>([
  [
    "inside the room",
    { minX: 1600, minZ: -480, maxX: 2240, maxZ: 0 },
    { minX: 1280, minZ: -640, maxX: 6280, maxZ: 3110 },
  ],
  [
    "past the far corner",
    { minX: 1600, minZ: 2560, maxX: 9600, maxZ: 4000 },
    { minX: 1280, minZ: -640, maxX: 9600, maxZ: 4000 },
  ],
  [
    "before the origin on both axes",
    { minX: -3360, minZ: -5920, maxX: 1440, maxZ: -800 },
    { minX: -3840, minZ: -6400, maxX: 6280, maxZ: 3110 },
  ],
])(
  "grows the room just enough around a rect %s, in whole chunks, without moving anything already in the world",
  (_, rect, room) => {
    const grown = regionAround(region, rect, grow);
    expect(roomRect(grown)).toEqual(room);
    for (const kind of ["rooms", "tables", "obstacles", "aisles"] as const) {
      expect(grown.footprint[kind].map((item) => mmRectInWorld(grown, item.rect))).toEqual(
        region.footprint[kind].map((item) => mmRectInWorld(region, item.rect)),
      );
    }
    expect(mmRectInWorld(grown, mmRectFromWorld(grown, rect))).toEqual(rect);
  },
);

it("describes a location by the plan room that contains it, or by the nearest plan room when none does", () => {
  const first: PlanRegion = {
    ...region,
    id: "first",
    name: "West",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: { ...region.footprint, tables: [] },
  };
  const second: PlanRegion = { ...first, id: "second", name: "East", originChunkX: 20 };
  const east = roomRect(second);
  expect(locationText(east.minX + 40, east.minZ + 60, [first, second])).toBe(
    'in plan "East", 2 studs from the left and 3 studs from the back',
  );
  expect(locationText(east.minX - 20, east.minZ + 60, [first, second])).toBe(
    'outside plan "East", 1 stud past the left edge and 3 studs from the back',
  );
});
