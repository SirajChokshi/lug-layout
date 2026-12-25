import type { LduRect } from "@brr/domain";
import { CHUNK_LDU, STUD_LDU, lduFromMm } from "@brr/math";
import type { GuideSegment, WorldBox } from "@brr/render";
import { describe, expect, it } from "vitest";
import {
  FillTool,
  MAX_FILL_TILES,
  OWN_SIZE_FILL_STUDS,
  fillGridText,
  nextFillGrid,
  type FillFootprint,
} from "./fill-tool.ts";
import type { LocalBox } from "./local-box.ts";
import { posedBox } from "./placed-chunks.ts";

const GUIDE_Y = -8;
const QUARTER_TURNS = [0, 1, 2, 3] as const;
const GRIDS_STUDS = [OWN_SIZE_FILL_STUDS, 8, 16, 32] as const;
const PLATE_32: FillFootprint = { cellX0: -16, cellZ0: -16, width: 32, depth: 32 };
const BRICK_2X4: FillFootprint = { cellX0: -2, cellZ0: -1, width: 4, depth: 2 };
const FENCE_1X4: FillFootprint = { cellX0: -2, cellZ0: -1, width: 4, depth: 1 };
const FOOTPRINTS: ReadonlyArray<readonly [string, FillFootprint]> = [
  ["a 32 × 32 baseplate", PLATE_32],
  ["a 16 × 32 baseplate", { cellX0: -8, cellZ0: -16, width: 16, depth: 32 }],
  ["a 2 × 4 brick", BRICK_2X4],
  ["a 33 × 32 module", { cellX0: -16, cellZ0: -16, width: 33, depth: 32 }],
  ["an off-centre 5 × 4 model", { cellX0: -1, cellZ0: 0, width: 5, depth: 4 }],
];

function boxOf({ cellX0, cellZ0, width, depth }: FillFootprint): LocalBox {
  return {
    min: [cellX0 * STUD_LDU, 0, cellZ0 * STUD_LDU],
    max: [(cellX0 + width) * STUD_LDU, 0, (cellZ0 + depth) * STUD_LDU],
  };
}

function boxesAt(fill: FillTool, footprint: FillFootprint, rot: number): WorldBox[] {
  const boxes: WorldBox[] = [];
  for (let tile = 0; tile < fill.laid; tile++) {
    boxes.push(posedBox(boxOf(footprint), fill.xAt(tile), fill.zAt(tile), 0, rot));
  }
  return boxes;
}

function overlap(a: WorldBox, b: WorldBox): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
}

function overlappingPairs(boxes: ReadonlyArray<WorldBox>): Array<readonly [number, number]> {
  const pairs: Array<readonly [number, number]> = [];
  boxes.forEach((a, i) => {
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (b && overlap(a, b)) pairs.push([i, j]);
    }
  });
  return pairs;
}

function contains(outer: LduRect, inner: WorldBox): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minZ >= outer.minZ &&
    inner.maxZ <= outer.maxZ
  );
}

function pivots(fill: FillTool): Array<readonly [number, number]> {
  return Array.from({ length: fill.laid }, (_, tile) => [fill.xAt(tile), fill.zAt(tile)] as const);
}

function dragged(
  footprint: FillFootprint,
  rot: number,
  gridStuds: number,
  anchor: readonly [number, number],
  from: readonly [number, number],
  to: readonly [number, number],
): FillTool {
  const fill = new FillTool(GUIDE_Y);
  fill.begin(
    footprint,
    rot,
    gridStuds * STUD_LDU,
    { x: anchor[0], z: anchor[1], copyYPlates: null },
    ...from,
  );
  fill.drag(to[0], to[1]);
  return fill;
}

describe("dragging a fill", () => {
  it.each(FOOTPRINTS)(
    "tiles %s from the anchor at its own size rounded up to the chosen spacing, never overlapping, in every turn, spacing and drag direction",
    (_, footprint) => {
      for (const rot of QUARTER_TURNS) {
        for (const gridStuds of GRIDS_STUDS) {
          const gridLdu = gridStuds * STUD_LDU;
          const turned = posedBox(boxOf(footprint), 0, 0, 0, rot);
          const tileX = Math.max(gridLdu, turned.maxX - turned.minX);
          const tileZ = Math.max(gridLdu, turned.maxZ - turned.minZ);
          for (const [across, along] of [
            [3.6, 2.4],
            [-3.6, -2.4],
            [-2.7, 2.1],
          ] as const) {
            const to = [130 + across * tileX, -70 + along * tileZ] as const;
            const fill = dragged(footprint, rot, gridStuds, [140, -60], [130, -70], to);
            const columns = new Set(pivots(fill).map(([x]) => x)).size;
            const rows = new Set(pivots(fill).map(([, z]) => z)).size;
            const stepX = Math.abs(fill.xAt(1) - fill.xAt(0));
            const stepZ = Math.abs(fill.zAt(columns) - fill.zAt(0));
            const boxes = boxesAt(fill, footprint, rot);

            expect(fill.laid).toBe(columns * rows);
            expect(Math.min(columns, rows)).toBeGreaterThan(1);
            expect(pivots(fill)).toContainEqual([140, -60]);
            for (let tile = 0; tile < fill.laid; tile++) {
              expect(Number.isInteger((fill.xAt(tile) - 140) / STUD_LDU)).toBe(true);
              expect(Number.isInteger((fill.zAt(tile) + 60) / STUD_LDU)).toBe(true);
            }
            for (const [step, extent] of [
              [stepX, turned.maxX - turned.minX],
              [stepZ, turned.maxZ - turned.minZ],
            ] as const) {
              expect(step % gridLdu).toBe(0);
              expect(step).toBeGreaterThanOrEqual(extent);
              expect(step - gridLdu).toBeLessThan(extent);
            }
            expect(overlappingPairs(boxes)).toEqual([]);
          }
        }
      }
    },
  );

  it("starts at the anchor and steps by the plate's own size, so a fill begun beside a field continues it flush", () => {
    expect(
      pivots(dragged(PLATE_32, 0, OWN_SIZE_FILL_STUDS, [960, -320], [1010, -280], [1010, 380])),
    ).toEqual([
      [960, -320],
      [960, 320],
    ]);
    expect(
      pivots(dragged(PLATE_32, 0, OWN_SIZE_FILL_STUDS, [960, -320], [1010, -280], [-300, -280])),
    ).toEqual([
      [-320, -320],
      [320, -320],
      [960, -320],
    ]);
  });

  it("lays a 4-stud fence end to end along the dragged row, and a coarser spacing leaves the same gap after each", () => {
    expect(pivots(dragged(FENCE_1X4, 0, OWN_SIZE_FILL_STUDS, [0, 0], [0, 0], [250, -5]))).toEqual([
      [0, 0],
      [80, 0],
      [160, 0],
      [240, 0],
    ]);
    expect(pivots(dragged(FENCE_1X4, 0, 8, [0, 0], [0, 0], [500, -5]))).toEqual([
      [0, 0],
      [160, 0],
      [320, 0],
      [480, 0],
    ]);
  });

  it("lays the same drag again from its anchor when the spacing or the turn changes mid-drag", () => {
    const fill = dragged(BRICK_2X4, 0, OWN_SIZE_FILL_STUDS, [0, 0], [0, 0], [250, 10]);
    const coarser = fill.reframe(BRICK_2X4, 0, 16 * STUD_LDU) ? pivots(fill) : [];
    const turned = fill.reframe(BRICK_2X4, 1, OWN_SIZE_FILL_STUDS * STUD_LDU) ? pivots(fill) : [];

    expect(coarser).toEqual([[0, 0]]);
    expect(turned).toEqual([
      [0, 0],
      [40, 0],
      [80, 0],
      [120, 0],
      [160, 0],
      [200, 0],
      [240, 0],
    ]);
  });

  it("lays nothing until the pointer leaves the stud it was pressed on", () => {
    const fill = new FillTool(GUIDE_Y);
    fill.begin(PLATE_32, 0, CHUNK_LDU, { x: 320, z: 320, copyYPlates: null }, 130, -70);
    fill.drag(135, -65);
    const before = { previewing: fill.previewing, count: fill.laid, label: fill.label() };
    fill.drag(150, -65);

    expect(before).toEqual({ previewing: false, count: 0, label: null });
    expect({ previewing: fill.previewing, count: fill.laid, at: pivots(fill) }).toEqual({
      previewing: true,
      count: 1,
      at: [[320, 320]],
    });
  });

  it("refuses a drag that asks for more tiles than one fill places, and places none of them", () => {
    const stud: FillFootprint = { cellX0: 0, cellZ0: 0, width: 1, depth: 1 };
    const side = Math.ceil(Math.sqrt(MAX_FILL_TILES + 1)) * STUD_LDU;
    const fill = dragged(stud, 0, OWN_SIZE_FILL_STUDS, [0, 0], [0, 0], [side, side]);

    const guides: GuideSegment[] = [];
    fill.guides(guides);

    expect(fill.overLimit).toBe(true);
    expect(fill.wanted).toBeGreaterThan(MAX_FILL_TILES);
    expect(fill.requests(0, 0, 0, 0)).toEqual([]);
    expect(guides.map((guide) => guide.kind)).toEqual(Array(4).fill("refused"));
  });
});

describe("filling tables", () => {
  const tables: ReadonlyArray<LduRect> = [
    { minX: -170, minZ: 330, maxX: 2850, maxZ: 1830 },
    { minX: 3200, minZ: 0, maxX: 3360, maxZ: 3200 },
  ];

  const separateTops = tables.map((table) => [table]);

  it.each(FOOTPRINTS)(
    "packs %s whole inside each table from its first stud, in every turn and spacing",
    (_, footprint) => {
      const overflowing: Array<{ readonly overLimit: boolean; readonly requests: unknown[] }> = [];
      for (const rot of QUARTER_TURNS) {
        for (const gridStuds of GRIDS_STUDS) {
          const fill = new FillTool(GUIDE_Y);
          fill.layTables(footprint, rot, gridStuds * STUD_LDU, separateTops, 0);
          if (fill.wanted > MAX_FILL_TILES) {
            overflowing.push({ overLimit: fill.overLimit, requests: fill.requests(0, 0, 0, 0) });
            continue;
          }
          const boxes = boxesAt(fill, footprint, rot);

          expect(fill.laid).toBe(fill.wanted);
          expect(
            boxes.filter((placed) => !tables.some((table) => contains(table, placed))),
          ).toEqual([]);
          expect(overlappingPairs(boxes)).toEqual([]);
        }
      }
      expect(overflowing.filter((tried) => !tried.overLimit || tried.requests.length > 0)).toEqual(
        [],
      );
    },
  );

  it("starts 32 × 32 plates at a table's back-left corner, the first stud inside it, and takes only whole ones", () => {
    const fill = new FillTool(GUIDE_Y);
    fill.layTables(PLATE_32, 0, OWN_SIZE_FILL_STUDS * STUD_LDU, separateTops, 0);

    expect(pivots(fill)).toEqual([
      [160, 660],
      [800, 660],
      [1440, 660],
      [2080, 660],
      [160, 1300],
      [800, 1300],
      [1440, 1300],
      [2080, 1300],
    ]);
  });
});

describe("filling club tables of 1829 × 762 mm with 32 × 32 baseplates", () => {
  const WIDE = lduFromMm(1829);
  const DEEP = lduFromMm(762);
  const PLATE = 32 * STUD_LDU;
  const back: LduRect = { minX: 0, minZ: 0, maxX: WIDE, maxZ: DEEP };
  const front: LduRect = { minX: 0, minZ: DEEP, maxX: WIDE, maxZ: 2 * DEEP };
  const rowsOf = (tops: ReadonlyArray<ReadonlyArray<LduRect>>, overhangMm: number) => {
    const fill = new FillTool(GUIDE_Y);
    fill.layTables(PLATE_32, 0, OWN_SIZE_FILL_STUDS * STUD_LDU, tops, lduFromMm(overhangMm));
    const starts = pivots(fill).map(([x, z]) => [x - PLATE / 2, z - PLATE / 2] as const);
    const rows = [...new Set(starts.map(([, z]) => z / PLATE))].toSorted((a, b) => a - b);
    return { plates: fill.laid, wanted: fill.wanted, rows };
  };

  it("lays the third row, which stands 6 mm over the front edge, only when the plan allows that much overhang", () => {
    expect({
      none: rowsOf([[back]], 0),
      tooLittle: rowsOf([[back]], 5),
      enough: rowsOf([[back]], 6),
    }).toEqual({
      none: { plates: 14, wanted: 14, rows: [0, 1] },
      tooLittle: { plates: 14, wanted: 14, rows: [0, 1] },
      enough: { plates: 21, wanted: 21, rows: [0, 1, 2] },
    });
  });

  it("keeps plates off a neighbouring table with its own top, and lays them across the joint of two tables made one top", () => {
    expect({
      separate: rowsOf([[back], [front]], 15),
      oneTop: rowsOf([[back, front]], 15),
      oneTopNoOverhang: rowsOf([[back, front]], 0),
    }).toEqual({
      separate: { plates: 35, wanted: 35, rows: [0, 1, 3, 4, 5] },
      oneTop: { plates: 42, wanted: 42, rows: [0, 1, 2, 3, 4, 5] },
      oneTopNoOverhang: { plates: 35, wanted: 35, rows: [0, 1, 2, 3, 4] },
    });
  });

  it("leaves the open corner of an L-shaped top bare", () => {
    const leg: LduRect = { minX: 0, minZ: DEEP, maxX: DEEP, maxZ: DEEP + WIDE };
    const fill = new FillTool(GUIDE_Y);
    fill.layTables(PLATE_32, 0, OWN_SIZE_FILL_STUDS * STUD_LDU, [[back, leg]], lduFromMm(15));
    const boxes = boxesAt(fill, PLATE_32, 0);
    const inTheOpenCorner = boxes.filter(
      (box) => (box.minX + box.maxX) / 2 > leg.maxX && (box.minZ + box.maxZ) / 2 > back.maxZ,
    );

    expect({ plates: fill.laid, inTheOpenCorner, overlapping: overlappingPairs(boxes) }).toEqual({
      plates: 7 * 3 + 3 * 7,
      inTheOpenCorner: [],
      overlapping: [],
    });
  });
});

describe("a settled fill", () => {
  it("asks to place only the free tiles, at the height each one settled at, and marks only the refused ones", () => {
    const fill = dragged(PLATE_32, 1, OWN_SIZE_FILL_STUDS, [320, 320], [0, 0], [1300, 10]);
    fill.settle(0, 3, "free");
    fill.settle(1, 0, "refused");
    fill.settle(2, 1, "already-there");

    const guides: GuideSegment[] = [];
    fill.guides(guides);

    expect(guides.filter((guide) => guide.kind === "refused")).toEqual([
      { kind: "refused", ax: 640, ay: GUIDE_Y, az: 0, bx: 1280, by: GUIDE_Y, bz: 640 },
      { kind: "refused", ax: 1280, ay: GUIDE_Y, az: 0, bx: 640, by: GUIDE_Y, bz: 640 },
    ]);
    expect(fill.view()).toEqual({ wanted: 3, refused: 1, alreadyThere: 1, overLimit: false });
    expect(fill.requests(7, 15, 1, 4).map((request) => request.to)).toEqual([
      { refId: 7, colorId: 15, x: 320, z: 320, yPlates: 3, rot: 1, layer: 4, group: null },
    ]);
  });
});

it("cycles the fill spacing through the item's own size, then 8, 16 and 32 studs", () => {
  expect(GRIDS_STUDS.map(nextFillGrid)).toEqual([8, 16, 32, OWN_SIZE_FILL_STUDS]);
  expect(GRIDS_STUDS.map(fillGridText)).toEqual([
    "own size",
    "8-stud grid",
    "16-stud grid",
    "32-stud grid",
  ]);
});
