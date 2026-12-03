import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { ConnectorTable, type SnapMating } from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { SNAP_MATING, SNAP_SHAPES } from "../tokens.ts";
import {
  flatPierStack,
  pierCap,
  pierColors,
  pierCourse,
  pierFile,
  pierKitFor,
  pierKits,
  pierStack,
  solidCourse,
  type PierCourse,
} from "./pier-kit.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const LOD = "standard";
const STUD = STUD_LDU * SIXTEENTHS_PER_LDU;
const PLATE = PLATE_LDU * SIXTEENTHS_PER_LDU;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

let measure: (part: string) => Promise<PierCourse | null>;
let measureCap: (part: string) => Promise<PierCourse | null>;
let mating: SnapMating;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  const shapes = container.get(SNAP_SHAPES);
  mating = container.get(SNAP_MATING);
  const { parts } = await loader.loadManifest(LOD);
  measure = async (part) => {
    const loaded = await loader.readPartConnectors(LOD, part);
    const shipped = parts.find((candidate) => candidate.id === part);
    if (loaded.kind !== "loaded" || !shipped) throw new Error(`${part} has no record to measure`);
    const table = ConnectorTable.fromColumns(loaded.connectors, shapes, part);
    const measured = pierCourse(part, table, shipped.bounds, mating, shapes);
    if (!measured) return null;
    const [asset] = (await loader.loadPartSet(LOD, [part], [])).parts;
    return asset && solidCourse(measured, asset) ? measured : null;
  };
  measureCap = async (part) => {
    const loaded = await loader.readPartConnectors(LOD, part);
    const shipped = parts.find((candidate) => candidate.id === part);
    if (loaded.kind !== "loaded" || !shipped) throw new Error(`${part} has no record to measure`);
    const table = ConnectorTable.fromColumns(loaded.connectors, shapes, part);
    const [asset] = (await loader.loadPartSet(LOD, [part], [])).parts;
    const measured = asset ? pierCap(part, table, shipped.bounds, asset.topSurface) : null;
    return measured && asset && solidCourse(measured, asset) ? measured : null;
  };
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
    studShapes: [],
    holeShapes: [],
  };
}

function block(x: number, z: number, columns: number, rows: number): number[] {
  return Array.from({ length: columns * rows }, (_, k) => [
    x + (k % columns),
    z + Math.floor(k / columns),
  ]).flat();
}

describe("pier courses", () => {
  it.each([
    ["ldraw:3001", { plates: 3, columns: 4, rows: 2 }],
    ["ldraw:3020", { plates: 1, columns: 4, rows: 2 }],
    ["ldraw:3004", { plates: 3, columns: 2, rows: 1 }],
    ["ldraw:3023", { plates: 1, columns: 2, rows: 1 }],
  ])(
    "takes %s as a course: a full top stud grid over its whole plan, an anti-stud its studs fit under every one, whole plates, only internal connectors besides, and a real stud on every top cell, and closed walls on its plan bounds over its whole height",
    async (part, shape) => {
      expect(await measure(part)).toMatchObject(shape);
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
  ])("refuses %s as a course: %s", async (part) => {
    expect(await measure(part)).toBeNull();
  });
});

describe("pier caps", () => {
  it("takes a tile as a flat cap: a top surface flat over its whole plan with no stud on it, a full anti-stud grid under it, whole plates, and closed walls", async () => {
    expect(await measureCap("ldraw:3068a")).toMatchObject({
      plates: 1,
      columns: 2,
      rows: 2,
      studShapes: [],
    });
  });

  it.each([
    ["ldraw:87079", "a groove along the foot of its walls"],
    ["ldraw:3020", "studs on its top"],
    ["ldraw:2412b", "a grille open through its top"],
    ["ldraw:3039", "a slope"],
    ["ldraw:3794a", "a centred stud"],
  ])("refuses %s as a flat cap: %s", async (part) => {
    expect(await measureCap(part)).toBeNull();
  });
});

describe("pier footprint", () => {
  const plates = [
    [4, 2],
    [1, 8],
    [2, 2],
    [1, 4],
    [1, 1],
  ].map(([columns = 1, rows = 1]) => course(`${columns}x${rows}`, columns, rows, 1));

  it.each([
    ["a 2 x 4 block among stray anti-studs", [...block(5, -2, 2, 4), 9, 9, -3, 0], "2x4"],
    ["the same block turned", block(0, 0, 4, 2), "2x4"],
    ["a 1 x 8 row", block(0, 0, 8, 1), "1x8"],
    ["an L of a 2 x 2 and a 1 x 4", [...block(0, 0, 2, 2), ...block(2, 0, 2, 1), 4, 0], "2x2"],
    ["lone anti-studs", [0, 0, 3, 3], "1x1"],
  ])("takes the largest course top lying wholly on %s", (_, cells, footprint) => {
    const chosen = pierKitFor(pierKits(plates, mating), Int32Array.from(cells));
    expect(chosen && `${chosen.footprint.narrow}x${chosen.footprint.wide}`).toBe(footprint);
  });

  it("finds none where the track has no anti-stud on the lattice", () => {
    expect(pierKitFor(pierKits(plates, mating), new Int32Array(0))).toBeNull();
  });
});

describe("pier stacks", () => {
  const plain = [
    course("brick", 2, 1, 3),
    course("plate", 2, 1, 1),
    course("tall-brick", 2, 1, 15),
  ];
  const partsAt = (plates: number) => {
    const [kit] = pierKits(plain, mating);
    return kit && pierStack(kit, plates)?.map(({ part }) => part);
  };

  it("stacks each height from the fewest of its footprint's courses, taller ones lower", () => {
    expect(partsAt(5)).toEqual(["brick", "plate", "plate"]);
    expect(partsAt(18)).toEqual(["tall-brick", "brick"]);
    expect(partsAt(2)).toEqual(["plate", "plate"]);
  });

  it("tops a flat pier with its footprint's cap over the fewest courses that make up the rest of its height, and has none for a footprint without a cap", () => {
    const [kit] = pierKits(plain, mating, [course("tile", 2, 1, 1)]);
    const [uncapped] = pierKits(plain, mating);
    const flatAt = (plates: number) =>
      kit && flatPierStack(kit, plates, mating)?.map(({ part }) => part);

    expect(flatAt(5)).toEqual(["brick", "plate", "tile"]);
    expect(flatAt(1)).toEqual(["tile"]);
    expect(uncapped && flatPierStack(uncapped, 5, mating)).toBeNull();
  });
});

describe("pier colours", () => {
  const stack = [course("brick", 4, 2, 3), course("plate", 4, 2, 1), course("plate", 4, 2, 1)];
  const produced = new Map([
    ["brick", [15, 4, 72]],
    ["plate", [71, 72]],
  ]);
  const colorsOf = (part: string) => produced.get(part) ?? [];

  it("takes the held track's colour when every course is produced in it, and each course's most-produced colour otherwise", () => {
    expect(pierColors(stack, 72, colorsOf)).toEqual([72, 72, 72]);
    expect(pierColors(stack, 4, colorsOf)).toEqual([15, 71, 71]);
    expect(pierColors(stack, null, colorsOf)).toEqual([15, 71, 71]);
    expect(pierColors(stack, 72, () => [])).toBeNull();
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
