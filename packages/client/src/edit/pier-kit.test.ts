import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { PierCourses } from "@brr/schema/bundle";
import { Container } from "inversify";
import { beforeAll, describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import {
  flatPierStack,
  pierColors,
  pierFile,
  pierKits,
  pierStack,
  type PierCourse,
} from "./pier-kit.ts";
import { PierSites } from "./pier-sites.ts";

const LOD = "standard";
const STUD = STUD_LDU * SIXTEENTHS_PER_LDU;
const PLATE = PLATE_LDU * SIXTEENTHS_PER_LDU;

let bundled: PierCourses;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  ({ pierCourses: bundled } = await container.get(PART_BUNDLE_LOADER).loadManifest(LOD));
});

function course(part: string, columns: number, rows: number, plates: number): PierCourse {
  return {
    part,
    plates,
    columns,
    rows,
    centreX: 0,
    centreZ: 0,
    topSixteenths: 0,
    bottomSixteenths: -plates * PLATE,
    producedColors: [72],
  };
}

function stackingEveryWay(courses: ReadonlyArray<PierCourse>): PierCourses {
  return {
    courses: [...courses],
    stacks: courses.flatMap((_, lower) =>
      courses.map((__, upper): [number, number] => [lower, upper]),
    ),
    caps: [],
    capStacks: [],
  };
}

function block(x: number, z: number, columns: number, rows: number): number[] {
  return Array.from({ length: columns * rows }, (_, k) => [
    x + (k % columns),
    z + Math.floor(k / columns),
  ]).flat();
}

describe("pier courses in the bundle", () => {
  it.each([
    ["ldraw:3001", { plates: 3, columns: 4, rows: 2 }],
    ["ldraw:3020", { plates: 1, columns: 4, rows: 2 }],
    ["ldraw:3004", { plates: 3, columns: 2, rows: 1 }],
    ["ldraw:3023", { plates: 1, columns: 2, rows: 1 }],
  ])(
    "lists %s as a course: a full top stud grid over its whole plan, an anti-stud its studs fit under every one, whole plates, only internal connectors besides, a real stud on every top cell, and closed walls on its plan bounds over its whole height",
    (part, shape) => {
      expect(bundled.courses.find((listed) => listed.part === part)).toMatchObject(shape);
    },
  );

  it.each([
    ["ldraw:2434", "studs on its sides"],
    ["ldraw:3700", "a Technic hole through its side"],
    ["ldraw:3039", "a slope where its top has no studs"],
    ["ldraw:3794a", "one centred stud over two anti-studs"],
    ["ldraw:2377", "a window through its front"],
    ["ldraw:4864b", "a panel's front open above its base"],
    ["ldraw:2580c01", "a lattice pillar's open sides"],
    ["ldraw:35480", "round ends inside its plan bounds"],
    ["ldraw:92593", "two studs over a flat middle, though its connector record lists four"],
  ])("leaves %s out: %s", (part) => {
    expect(bundled.courses.map((listed) => listed.part)).not.toContain(part);
  });

  it("lists the colours each course part is produced in, and stacks a plate on a brick", () => {
    const brick = bundled.courses.findIndex((listed) => listed.part === "ldraw:3001");
    const plate = bundled.courses.findIndex((listed) => listed.part === "ldraw:3020");
    expect(bundled.courses[brick]?.producedColors.length).toBeGreaterThan(0);
    expect(bundled.stacks).toContainEqual([brick, plate]);
  });
});

describe("pier caps in the bundle", () => {
  it("lists a tile as a cap: a top surface flat over its whole plan with no stud on it, a full anti-stud grid under it, whole plates, and closed walls, and caps a plate of its footprint with it", () => {
    const tile = bundled.caps.findIndex((listed) => listed.part === "ldraw:3068a");
    const plate = bundled.courses.findIndex((listed) => listed.part === "ldraw:3022");
    expect(bundled.caps[tile]).toMatchObject({ plates: 1, columns: 2, rows: 2 });
    expect(bundled.caps[tile]?.producedColors.length).toBeGreaterThan(0);
    expect(bundled.capStacks).toContainEqual([plate, tile]);
  });

  it.each([
    ["ldraw:87079", "a groove along the foot of its walls"],
    ["ldraw:3020", "studs on its top"],
    ["ldraw:2412b", "a grille open through its top"],
    ["ldraw:3039", "a slope"],
    ["ldraw:3794a", "a centred stud"],
  ])("leaves %s out of the caps: %s", (part) => {
    expect(bundled.caps.map((listed) => listed.part)).not.toContain(part);
  });
});

describe("pier footprint", () => {
  const plates = stackingEveryWay(
    [
      [4, 2],
      [1, 8],
      [2, 2],
      [1, 4],
      [1, 1],
    ].map(([columns = 1, rows = 1]) => course(`${columns}x${rows}`, columns, rows, 1)),
  );

  it.each([
    ["a 2 x 4 block among stray anti-studs", [...block(5, -2, 2, 4), 9, 9, -3, 0], "2x4"],
    ["the same block turned", block(0, 0, 4, 2), "2x4"],
    ["a 1 x 8 row", block(0, 0, 8, 1), "1x8"],
    ["an L of a 2 x 2 and a 1 x 4", [...block(0, 0, 2, 2), ...block(2, 0, 2, 1), 4, 0], "2x2"],
    ["lone anti-studs", [0, 0, 3, 3], "1x1"],
  ])("takes the largest course top lying wholly on %s", (_, cells, footprint) => {
    const kits = pierKits(plates);
    const chosen = kits[new PierSites().kitOf(kits, Int32Array.from(cells))];
    expect(chosen && `${chosen.footprint.narrow}x${chosen.footprint.wide}`).toBe(footprint);
  });

  it("finds none where the track has no anti-stud on the lattice", () => {
    expect(new PierSites().kitOf(pierKits(plates), new Int32Array(0))).toBe(-1);
  });

  it("builds no kit from courses produced in no colour", () => {
    const unproduced = { ...course("plate", 2, 1, 1), producedColors: [] };
    expect(pierKits(stackingEveryWay([unproduced]))).toEqual([]);
  });
});

function partsAt(courses: PierCourses, plates: number) {
  const [kit] = pierKits(courses);
  return kit && pierStack(kit, plates)?.map(({ part }) => part);
}

function flatAt(courses: PierCourses, plates: number) {
  const [kit] = pierKits(courses);
  return kit && flatPierStack(kit, plates)?.map(({ part }) => part);
}

describe("pier stacks", () => {
  const plain = [
    course("brick", 2, 1, 3),
    course("plate", 2, 1, 1),
    course("tall-brick", 2, 1, 15),
  ];
  it("stacks each height from the fewest of its footprint's courses, taller ones lower", () => {
    const every = stackingEveryWay(plain);
    expect(partsAt(every, 5)).toEqual(["brick", "plate", "plate"]);
    expect(partsAt(every, 18)).toEqual(["tall-brick", "brick"]);
    expect(partsAt(every, 2)).toEqual(["plate", "plate"]);
  });

  it("stacks only the pairs the bundle lists as stacking", () => {
    const plateOnBrickOnly: PierCourses = {
      courses: plain,
      stacks: [[0, 1]],
      caps: [],
      capStacks: [],
    };
    expect(partsAt(plateOnBrickOnly, 4)).toEqual(["brick", "plate"]);
    expect(partsAt(plateOnBrickOnly, 5)).toBeUndefined();
  });

  it("tops a flat pier with its footprint's cap over the fewest courses that make up the rest of its height, only on a course the bundle lists the cap as stacking on, and has none for a footprint without a cap", () => {
    const tile = course("tile", 2, 1, 1);
    const capped = {
      ...stackingEveryWay(plain),
      caps: [tile],
      capStacks: [[1, 0]] as [number, number][],
    };
    const onBrickOnly = { ...capped, capStacks: [[0, 0]] as [number, number][] };

    expect(flatAt(capped, 5)).toEqual(["brick", "plate", "tile"]);
    expect(flatAt(capped, 1)).toEqual(["tile"]);
    expect(flatAt(onBrickOnly, 4)).toEqual(["brick", "tile"]);
    expect(flatAt(onBrickOnly, 5)).toBeUndefined();
    expect(flatAt(stackingEveryWay(plain), 5)).toBeUndefined();
  });
});

describe("pier colours", () => {
  const brick = { ...course("brick", 4, 2, 3), producedColors: [15, 4, 72] };
  const plate = { ...course("plate", 4, 2, 1), producedColors: [71, 72] };
  const stack = [brick, plate, plate];

  it("takes the held track's colour when every course is produced in it, and each course's most-produced colour otherwise", () => {
    expect(pierColors(stack, 72)).toEqual([72, 72, 72]);
    expect(pierColors(stack, 4)).toEqual([15, 71, 71]);
    expect(pierColors(stack, null)).toEqual([15, 71, 71]);
    expect(pierColors([{ ...brick, producedColors: [] }], 72)).toBeNull();
  });
});

function gridOf(laid: PierCourse, line = "1 0 0 0 0 1 0 0 0 1 0 0 0 1"): ReadonlyArray<string> {
  const [, , x = 0, , z = 0, a = 1, , c = 0, , , , g = 0, , i = 1] = line.split(" ").map(Number);
  const studs: string[] = [];
  for (let column = 0; column < laid.columns; column++) {
    for (let row = 0; row < laid.rows; row++) {
      const sx = laid.centreX + (column - (laid.columns - 1) / 2) * STUD;
      const sz = laid.centreZ + (row - (laid.rows - 1) / 2) * STUD;
      studs.push(
        `${a * sx + c * sz + x * SIXTEENTHS_PER_LDU},${g * sx + i * sz + z * SIXTEENTHS_PER_LDU}`,
      );
    }
  }
  return studs.toSorted();
}

describe("pier files", () => {
  it("turns and moves each course so its stud grid lies exactly on the bottom course's, whichever way and wherever its own grid runs", () => {
    const tall = { ...course("tall", 4, 2, 3), centreX: 3 * STUD, centreZ: -STUD };
    const short = { ...course("short", 2, 4, 1), centreX: STUD / 2, centreZ: -2 * STUD };
    const kit = {
      footprint: { narrow: 2, wide: 4 },
      courses: [tall, short],
      stacking: new Uint8Array(4),
      caps: [],
      capStacking: new Uint8Array(0),
    };
    const file = pierFile(kit, [tall, short, short], [72, 72, 72]);
    const lines = file?.text.split("\n").filter((line) => line.startsWith("1 ")) ?? [];

    expect(lines.map((line) => line.split(" ").at(-1))).toEqual([
      "tall.dat",
      "short.dat",
      "short.dat",
    ]);
    expect(lines.map((line, k) => gridOf(k === 0 ? tall : short, line))).toEqual(
      lines.map(() => gridOf(tall)),
    );
  });
});
