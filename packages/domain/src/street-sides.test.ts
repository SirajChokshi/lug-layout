import { describe, expect, it } from "vitest";
import { NO_STUD, NO_TOP, type RoadSide, type RoadSurface } from "./road-joins.ts";
import { streetSides } from "./street-sides.ts";

const STUD = 20;
const SIXTEENTHS = 16;
const PLATE = 8;
const WALL = 96;
const ROOF = 240;

type Cell = "." | "s" | "w" | "r" | " ";

function surfaceOf(map: ReadonlyArray<string>): RoadSurface {
  const rows = map.length;
  const columns = map[0]?.length ?? 0;
  const top = new Int32Array(rows * columns).fill(NO_TOP);
  const stud = new Int32Array(rows * columns).fill(NO_STUD);
  const road = new Uint8Array(rows * columns);
  const occupied = new Uint8Array(rows * columns);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cell = (map[row]?.[column] ?? " ") as Cell;
      const at = row * columns + column;
      if (cell === " ") continue;
      occupied[at] = 1;
      if (cell === ".") {
        top[at] = 0;
        stud[at] = 0;
      } else if (cell === "s") {
        top[at] = PLATE * SIXTEENTHS;
        road[at] = 1;
      } else if (cell === "w") {
        top[at] = WALL * SIXTEENTHS;
      } else {
        top[at] = ROOF * SIXTEENTHS;
        road[at] = 1;
      }
    }
  }
  return {
    minX: (-columns * STUD) / 2,
    minZ: (-rows * STUD) / 2,
    columns,
    rows,
    topSixteenths: top,
    studSixteenths: stud,
    road,
    occupied,
  };
}

function sidesOf(map: ReadonlyArray<string>): ReadonlyArray<RoadSide> {
  return streetSides(surfaceOf(map)).map((street) => street.side);
}

function quarterTurned(map: ReadonlyArray<string>): ReadonlyArray<string> {
  const rows = map.length;
  const columns = map[0]?.length ?? 0;
  const turned: string[] = [];
  for (let column = 0; column < columns; column++) {
    let line = "";
    for (let row = rows - 1; row >= 0; row--) line += map[row]?.[column] ?? " ";
    turned.push(line);
  }
  return turned;
}

const TURNED_SIDE: Readonly<Record<RoadSide, RoadSide>> = {
  minX: "minZ",
  minZ: "maxX",
  maxX: "maxZ",
  maxZ: "minX",
};

const SHOP = ["wwwwwwww", "wrrrrrrw", "wrrrrrrw", "wwwwwwww", "........", "ssssssss", "ssssssss"];

describe("a model's street side, from where its lowest flat walkway reaches its outline", () => {
  it("is the side a sidewalk runs along, with the walkway's outer edge, extent and height", () => {
    expect(streetSides(surfaceOf(SHOP))).toEqual([
      {
        side: "maxZ",
        outwardX: 0,
        outwardZ: 1,
        line: 70,
        from: -80,
        to: 80,
        topLdu: PLATE,
        cells: 8,
      },
    ]);
  });

  it("ignores a flat roof that reaches the outline above the walkway", () => {
    expect(sidesOf(["rrrrww", "rrrrww", "rrrrww", "......", "ssssss"])).toEqual(["maxZ"]);
  });

  it("gives a corner building both of the sides its sidewalk turns along", () => {
    expect(sidesOf(["www.s", "www.s", "www.s", "....s", "sssss"])).toEqual(["maxX", "maxZ"]);
  });

  it("gives none to a model whose walkway reaches opposite sides alike, like a road plate", () => {
    expect(sidesOf(["ssss", "....", "....", "ssss"])).toEqual([]);
    expect(sidesOf(["ssss", "ssss", "ssss", "ssss"])).toEqual([]);
  });

  it("gives none to a model with no flat walkway at all", () => {
    expect(sidesOf(["....", "....", "wwww"])).toEqual([]);
  });

  it("leaves out a side the walkway touches only in passing next to a far longer sidewalk", () => {
    expect(sidesOf(["s.......", "........", "........", "ssssssss"])).toEqual(["maxZ"]);
  });

  it("counts walkway cells only where nothing of the model stands beyond them", () => {
    expect(sidesOf(["........", "ssssssss", "  ...   "])).toEqual(["maxZ"]);
    expect(sidesOf(["........", "ssssssss", "........"])).toEqual([]);
  });

  it("turns with the model: a quarter-turned model has its street sides a quarter turned", () => {
    let seed = 0x5eed;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const kinds: ReadonlyArray<Cell> = [".", "s", "w", "r", " "];
    for (let trial = 0; trial < 200; trial++) {
      const columns = 2 + Math.floor(random() * 7);
      const rows = 2 + Math.floor(random() * 7);
      const map = Array.from({ length: rows }, () =>
        Array.from({ length: columns }, () => kinds[Math.floor(random() * kinds.length)]).join(""),
      );
      const turned = sidesOf(quarterTurned(map)).toSorted();
      const expected = sidesOf(map)
        .map((side) => TURNED_SIDE[side])
        .toSorted();
      expect({ map, turned }).toEqual({ map, turned: expected });
    }
  });
});
