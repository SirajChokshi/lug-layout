import {
  mmRectInWorld,
  studsInside,
  tableName,
  type LduRect,
  type PlanRegion,
  type PlanTable,
  type TableTop,
} from "@brr/domain";
import { lduFromMm, mmFromLdu, STUD_LDU } from "@brr/math";
import { readZip } from "@brr/storage/zip";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { PlanSheet, SheetPlacement } from "../plan/plan-sheet.ts";
import {
  PDF_SHEET_WRITER,
  PLAN_DRAWING,
  SHEET_COMPOSER,
  SHEET_TYPEFACE,
  SVG_SHEET_WRITER,
} from "../tokens.ts";
import {
  boxesOverlap,
  insetBox,
  composed,
  IDENTITY,
  type Box,
  type DrawItem,
  type Point,
  type Similarity,
} from "./draw-list.ts";
import {
  IMAGE_PIXELS_PER_MM,
  MAX_IMAGE_PX,
  type PixelsPerStudChoice,
  type SheetLayout,
  type SheetPage,
  type SheetSelection,
} from "./sheet-document.ts";
import { DrawBounds } from "./draw-bounds.ts";
import { FINE_MM, modelColourPaint, PAINTS, SMALL_MM } from "./sheet-paints.ts";
import { MAIN_PLAN_LAYERS, TABLE_PLAN_LAYERS, WHOLE_PLAN_SELECTION } from "./sheet-sets.ts";
import { EACH_TABLE_AREA, ROOM_AREA, TABLES_AREA, areaViews } from "./sheet-areas.ts";
import { SheetType } from "./sheet-type.ts";

const container = new Container();
container.load(
  ...mainThreadModules({
    bundleBaseUrl: "unused",
    disclaimer: "Not affiliated with any brick maker.",
    startSimWorker: () => new MessageChannel().port1,
  }),
);
const composer = container.get(SHEET_COMPOSER);
const PARTS_CREDIT =
  "Parts from the LDraw library (ldraw.org). Model credits are in the plan file.";

const REGION: PlanRegion = {
  id: "plan-1",
  name: "Club show",
  originChunkX: 0,
  originChunkZ: 0,
  footprint: {
    roomWidthMm: 3000,
    roomDepthMm: 1200,
    rooms: [],
    tables: [
      {
        id: "t1",
        name: "Front",
        number: 1,
        rect: { x: 200, z: 200, width: 1234, depth: 600 },
        heightMm: 800,
      },
      {
        id: "t2",
        name: "Back",
        number: 2,
        rect: { x: 1500, z: 200, width: 1200, depth: 600 },
        heightMm: 900,
      },
    ],
    obstacles: [],
    aisles: [],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

function at(x: number, z: number, width: number, depth: number): LduRect {
  return mmRectInWorld(REGION, { x, z, width, depth });
}

function tableTops(region: PlanRegion): TableTop[] {
  return region.footprint.tables.map((table) => ({
    id: table.id,
    name: table.name,
    number: table.number,
    heightMm: table.heightMm,
    surface: mmRectInWorld(region, table.rect),
    studs: studsInside(region, table.rect),
  }));
}

function square(x: number, z: number, side: number): SheetPlacement["rings"] {
  return [
    [
      [x, z],
      [x + side, z],
      [x + side, z + side],
      [x, z + side],
    ],
  ];
}

function rectangle(x: number, z: number, width: number, depth: number): SheetPlacement["rings"] {
  return [
    [
      [x, z],
      [x + width, z],
      [x + width, z + depth],
      [x, z + depth],
    ],
  ];
}

function sheetWith(placements: ReadonlyArray<SheetPlacement>): PlanSheet {
  return {
    name: REGION.name,
    event: null,
    originX: 0,
    originZ: 0,
    room: mmRectInWorld(REGION, { x: 0, z: 0, width: 3000, depth: 1200 }),
    rooms: [],
    tables: tableTops(REGION),
    obstacles: [],
    aisles: [],
    roadway: [],
    ramps: [],
    placements,
    notes: [],
    partsList: {
      placements: placements.length,
      vehicles: 0,
      parts: placements.length,
      lines: 1,
      uncounted: 0,
    },
    verdict: {
      buildable: true,
      issues: { errors: 0, warnings: 0 },
      unmeasured: 0,
      waitingChecks: 0,
      notChecked: [],
      unchecked: null,
      problems: [],
    },
    tableShortfalls: [],
    disclaimer: "Not affiliated with any brick maker.",
  };
}

const COTTAGE: SheetPlacement = {
  number: 1,
  name: "my-cottage.ldr at 6800, 3400",
  label: "my-cottage.ldr at 6800, 3400",
  parts: 13,
  segment: "model",
  top: 0,
  colours: [],
  rings: square(6800, 3400, 160),
  issue: null,
};

const SHEET = sheetWith([COTTAGE]);

interface Drawn {
  readonly item: DrawItem;
  readonly transform: Similarity;
  readonly roles: ReadonlyArray<string>;
}

function walk(
  items: ReadonlyArray<DrawItem>,
  transform: Similarity = IDENTITY,
  roles: ReadonlyArray<string> = [],
): Drawn[] {
  return items.flatMap((item) =>
    item.kind === "group"
      ? walk(item.items, composed(transform, item.transform), [...roles, item.role])
      : [{ item, transform, roles }],
  );
}

function onPage(point: Point, transform: Similarity): Point {
  return [point[0] * transform.scale + transform.dx, point[1] * transform.scale + transform.dy];
}

interface MarkerRing {
  readonly centre: Point;
  readonly outer: number;
}

function markerRings(items: ReadonlyArray<Drawn>): MarkerRing[] {
  return items.flatMap(({ item, transform }) =>
    item.kind === "circle" && item.role.startsWith("number")
      ? [
          {
            centre: onPage(item.center, transform),
            outer: (item.radius + item.paint.strokeMm / 2) * transform.scale,
          },
        ]
      : [],
  );
}

function ringContacts(rings: ReadonlyArray<MarkerRing>): number {
  let contacts = 0;
  rings.forEach((a, i) => {
    for (const b of rings.slice(i + 1)) {
      const apart = Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1]);
      if (apart <= a.outer + b.outer) contacts++;
    }
  });
  return contacts;
}

function frameOf(page: SheetPage): Box {
  const frame = walk(page.items).find(({ item }) => item.kind === "rect" && item.role === "frame");
  if (!frame || frame.item.kind !== "rect") throw new Error(`${page.name} has no frame`);
  return frame.item.box;
}

function marksOn(page: SheetPage): Point[] {
  return walk(page.items).flatMap(({ item, transform }) =>
    item.kind === "circle" && item.role === "registration" ? [onPage(item.center, transform)] : [],
  );
}

function tablesOn(page: SheetPage): Box[] {
  return walk(page.items).flatMap(({ item, transform }) => {
    if (item.kind !== "rect" || item.role !== "table") return [];
    const [x, y] = onPage([item.box.x, item.box.y], transform);
    return [
      {
        x,
        y,
        width: item.box.width * transform.scale,
        height: item.box.height * transform.scale,
      },
    ];
  });
}

function tilePages(layout: SheetLayout, sheet: PlanSheet = SHEET): SheetPage[] {
  return composer
    .compose(sheet, layout, WHOLE_PLAN_SELECTION)
    .pages.filter((page) => /^[A-Z]+\d+$/u.test(page.name));
}

type Matrix = readonly [number, number, number, number, number, number];

const PDF_POINTS_PER_MM = 72 / 25.4;
const COURIER_ADVANCE_EM = 0.6;
const COURIER_DESCENT_EM = 0.25;
const COURIER_ASCENT_EM = 0.8;
const PDF_TEXT_TOKEN = /\((?:\\.|[^\\)])*\)|\[[^\]]*\]|\/\S+|-?\d*\.?\d+|[A-Za-z*']+/gu;
const PDF_NUMBER = /^-?\d*\.?\d+$/u;

function times(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

function matrixOf(numbers: ReadonlyArray<number>): Matrix {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = numbers.slice(-6);
  return [a, b, c, d, e, f];
}

function pdfTextBoxes(
  pdf: string,
  pageHeightsMm: ReadonlyArray<number>,
): ReadonlyArray<ReadonlyArray<{ readonly text: string; readonly box: Box }>> {
  const streams = [...pdf.matchAll(/stream\n([^]*?)\nendstream/gu)].map((match) => match[1] ?? "");
  return streams.map((content, page) => {
    const heightPt = (pageHeightsMm[page] ?? 0) * PDF_POINTS_PER_MM;
    const runs: Array<{ text: string; box: Box }> = [];
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const saved: Matrix[] = [];
    let size = 0;
    let textMatrix: Matrix = [1, 0, 0, 1, 0, 0];
    let operands: string[] = [];
    for (const [token] of content.matchAll(PDF_TEXT_TOKEN)) {
      if (PDF_NUMBER.test(token) || /^[([/]/u.test(token)) {
        operands.push(token);
        continue;
      }
      const numbers = operands.filter((operand) => PDF_NUMBER.test(operand)).map(Number);
      if (token === "q") saved.push(ctm);
      else if (token === "Q") ctm = saved.pop() ?? ctm;
      else if (token === "cm") ctm = times(matrixOf(numbers), ctm);
      else if (token === "Tf") size = numbers.at(-1) ?? 0;
      else if (token === "Tm") textMatrix = matrixOf(numbers);
      else if (token === "Tj") {
        const shown = (operands.at(-1) ?? "()")
          .slice(1, -1)
          .replaceAll(/\\([0-7]{1,3})/gu, (_, octal: string) =>
            String.fromCodePoint(Number.parseInt(octal, 8)),
          )
          .replaceAll(/\\(.)/gu, "$1");
        const m = times(textMatrix, ctm);
        const corners = [
          [0, -COURIER_DESCENT_EM * size],
          [COURIER_ADVANCE_EM * size * shown.length, -COURIER_DESCENT_EM * size],
          [0, COURIER_ASCENT_EM * size],
          [COURIER_ADVANCE_EM * size * shown.length, COURIER_ASCENT_EM * size],
        ].map(([x = 0, y = 0]) => [
          (m[0] * x + m[2] * y + m[4]) / PDF_POINTS_PER_MM,
          (heightPt - (m[1] * x + m[3] * y + m[5])) / PDF_POINTS_PER_MM,
        ]);
        const xs = corners.map(([x = 0]) => x);
        const ys = corners.map(([, y = 0]) => y);
        const x = Math.min(...xs);
        const y = Math.min(...ys);
        runs.push({
          text: shown,
          box: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
        });
      }
      operands = [];
    }
    return runs;
  });
}

const WITHIN_MM = 1e-6;

interface PrintedItem {
  readonly layer: string;
  readonly text: string | null;
  readonly box: Box;
  readonly clip: Box | null;
}

function boxWithin(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x - WITHIN_MM &&
    inner.y >= outer.y - WITHIN_MM &&
    inner.x + inner.width <= outer.x + outer.width + WITHIN_MM &&
    inner.y + inner.height <= outer.y + outer.height + WITHIN_MM
  );
}

function keyRows(column: DrawItem): string[] {
  const rows = new Map<number, Array<{ x: number; text: string }>>();
  for (const { item } of walk([column])) {
    if (item.kind !== "text") continue;
    const row = rows.get(item.at[1]) ?? [];
    row.push({ x: item.at[0], text: item.text });
    rows.set(item.at[1], row);
  }
  return [...rows]
    .toSorted(([a], [b]) => a - b)
    .map(([, row]) =>
      row
        .toSorted((a, b) => a.x - b.x)
        .map((cell) => cell.text)
        .join(" "),
    );
}

function titleLines(page: SheetPage): string[] {
  return walk(page.items).flatMap(({ item, roles }) =>
    item.kind === "text" && roles.includes("title-block") ? [item.text] : [],
  );
}

function sharedMarks(from: SheetPage, to: SheetPage, dx: number, dy: number): number {
  return marksOn(from).filter(([x, y]) =>
    marksOn(to).some(
      ([tx, ty]) => Math.abs(tx - (x - dx)) < 1e-9 && Math.abs(ty - (y - dy)) < 1e-9,
    ),
  ).length;
}

function tileGroup(page: SheetPage): { items: ReadonlyArray<DrawItem>; window: Box } {
  const group = page.items.find((item) => item.kind === "group" && item.role === "tile");
  if (!group || group.kind !== "group" || !group.clip) throw new Error(`${page.name} has no tile`);
  return { items: group.items, window: group.clip };
}

function cottageOn(page: SheetPage): Drawn | undefined {
  return walk(tileGroup(page).items).find(
    ({ item }) => item.kind === "path" && item.role === "model",
  );
}

const TILED: SheetLayout = {
  kind: "tiled",
  paper: "a4",
  orientation: "portrait",
  denominator: 1,
  overlapMm: 10,
};

describe("tiled sheets", () => {
  it("print every page on the paper chosen, with the plan at 0.4 mm per LDU, so a 1234 mm table measures 1234 mm across its pages", () => {
    const tiles = tilePages(TILED);
    expect(tiles.length).toBeGreaterThan(1);
    expect(new Set(tiles.map((page) => `${page.size.widthMm}×${page.size.heightMm}`))).toEqual(
      new Set(["210×297"]),
    );
    const front = tiles.flatMap(tablesOn).filter((table) => Math.abs(table.width - 1234) < 1e-9);
    expect(front.length).toBeGreaterThan(0);
    expect(new Set(front.map((table) => table.height.toFixed(9)))).toEqual(
      new Set(["600.000000000"]),
    );
  });

  it("print every label of a tiled page wholly inside its tile, label on each page every table it shows, and lose no label of the whole sheet, measured in the PDF", async () => {
    const document = composer.compose(SHEET, TILED, WHOLE_PLAN_SELECTION);
    const file = await container.get(PDF_SHEET_WRITER).write(document, "tiled");
    const runs = pdfTextBoxes(
      new TextDecoder("latin1").decode(file.bytes),
      document.pages.map((page) => page.size.heightMm),
    );
    const cut: string[] = [];
    const unlabelled: string[] = [];
    const whole = new Set(
      walk(
        composer.compose(SHEET, { kind: "whole" }, WHOLE_PLAN_SELECTION).pages[0]?.items ?? [],
      ).flatMap(({ item, roles }) =>
        item.kind === "text" && roles.includes("layer-dimensions") ? [item.text] : [],
      ),
    );
    const printed = new Set<string>();
    for (const [index, page] of document.pages.entries()) {
      if (!/^[A-Z]+\d+$/u.test(page.name)) continue;
      const frame = frameOf(page);
      const labels = (runs[index] ?? []).filter(({ box }) => boxesOverlap(box, frame));
      for (const { text, box } of labels) {
        if (boxWithin(frame, box)) printed.add(text);
        else cut.push(`${page.name}: ${text}`);
      }
      for (const table of tableTops(REGION)) {
        const widthMm = (table.surface.maxX - table.surface.minX) * 0.4;
        const shown = tablesOn(page).some(
          (box) => Math.abs(box.width - widthMm) < 1e-6 && boxesOverlap(box, frame),
        );
        const named = labels.some(({ text }) => text.startsWith(table.name));
        if (shown && !named) unlabelled.push(`${page.name}: ${table.name}`);
      }
    }
    expect({
      labels: whole.size,
      cut,
      unlabelled,
      lost: [...whole].filter((text) => !printed.has(text)),
    }).toEqual({ labels: 9, cut: [], unlabelled: [], lost: [] });
  });

  it("put the marks a page shares with its right and lower neighbours at the same place on both, one window step apart, and never cut a mark off", () => {
    const tiles = tilePages(TILED);
    const byName = new Map(tiles.map((page) => [page.name, page]));
    const a1 = byName.get("A1");
    const b1 = byName.get("B1");
    const a2 = byName.get("A2");
    if (!a1 || !b1 || !a2) throw new Error("the tiling has at least two columns and two rows");
    const frame = frameOf(a1);
    const stepX = frame.width - TILED.overlapMm;
    const stepY = frame.height - TILED.overlapMm;
    expect(sharedMarks(a1, b1, stepX, 0)).toBeGreaterThanOrEqual(2);
    expect(sharedMarks(a1, a2, 0, stepY)).toBeGreaterThanOrEqual(2);
    const reach = TILED.overlapMm * 0.45;
    for (const page of tiles) {
      const box = frameOf(page);
      for (const [x, y] of marksOn(page)) {
        expect(x - reach).toBeGreaterThanOrEqual(box.x - 1e-9);
        expect(x + reach).toBeLessThanOrEqual(box.x + box.width + 1e-9);
        expect(y - reach).toBeGreaterThanOrEqual(box.y - 1e-9);
        expect(y + reach).toBeLessThanOrEqual(box.y + box.height + 1e-9);
      }
    }
  });

  it("carry each placement only on the pages whose window it reaches", () => {
    const tiles = tilePages(TILED);
    const carrying = tiles.filter((page) => cottageOn(page) !== undefined);
    const [first] = carrying;
    const drawn = first && cottageOn(first);
    if (!drawn || drawn.item.kind !== "path") throw new Error("some page carries the cottage");
    const corners = drawn.item.rings.flat().map((point) => onPage(point, drawn.transform));
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const stroke = drawn.item.paint.strokeMm / 2;
    const footprint: Box = {
      x: Math.min(...xs) - stroke,
      y: Math.min(...ys) - stroke,
      width: Math.max(...xs) - Math.min(...xs) + 2 * stroke,
      height: Math.max(...ys) - Math.min(...ys) + 2 * stroke,
    };
    const reached = tiles.filter((page) => boxesOverlap(tileGroup(page).window, footprint));
    expect(carrying.length).toBeGreaterThan(0);
    expect(carrying.length).toBeLessThan(tiles.length);
    expect(carrying.map((page) => page.name)).toEqual(reached.map((page) => page.name));
  });

  it("print no label over a user's note, wherever on the plan the note is", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const covered: string[] = [];
    for (let x = 1350; x <= 1550; x += 25) {
      for (let z = 550; z <= 800; z += 10) {
        const note = noteLabel("Crew access only", lduFromMm(x), lduFromMm(z), 40);
        const pages = tilePages({ ...TILED, denominator: 5 }, { ...SHEET, notes: [note] });
        for (const page of pages) {
          const frame = frameOf(page);
          const texts = walk(page.items).flatMap(({ item, transform }) => {
            if (item.kind !== "text") return [];
            const box = bounds.boxOf(item, transform);
            return box !== null && boxesOverlap(box, frame) ? [{ item, box }] : [];
          });
          const notes = texts.filter(({ item }) => item.role === "note label");
          for (const { item, box } of texts) {
            if (item.role !== "label" || !notes.some((other) => boxesOverlap(other.box, box))) {
              continue;
            }
            covered.push(`${x}, ${z} on ${page.name}: ${item.text}`);
          }
        }
      }
    }
    expect(covered).toEqual([]);
  });

  it("shrink the plan by the chosen scale and need fewer pages at 1:5", () => {
    const life = tilePages(TILED);
    const fifth = tilePages({ ...TILED, denominator: 5 });
    const front = fifth
      .flatMap(tablesOn)
      .filter((table) => Math.abs(table.width - 1234 / 5) < 1e-9);
    expect(front.length).toBeGreaterThan(0);
    expect(fifth.length).toBeLessThan(life.length);
  });

  it("name every page on the cover's index clear of the others, however many pages there are", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const cover = composer.compose(SHEET, TILED, WHOLE_PLAN_SELECTION).pages[0];
    const names = walk(cover?.items ?? []).flatMap(({ item, transform }) => {
      if (item.kind !== "text" || item.role !== "tile-cell") return [];
      const unhaloed = { ...item, style: { ...item.style, halo: false } };
      const box = bounds.boxOf(unhaloed, transform);
      return box === null ? [] : [{ text: item.text, box }];
    });
    const touching = names.flatMap((a, i) =>
      names
        .slice(i + 1)
        .filter((b) => boxesOverlap(a.box, b.box))
        .map((b) => `${a.text} and ${b.text}`),
    );

    expect({ many: names.length > 50, touching }).toEqual({ many: true, touching: [] });
  });

  it("turn the paper to the orientation that needs fewer pages when left to choose", () => {
    const auto = tilePages({ ...TILED, orientation: "auto", denominator: 5 });
    const portrait = tilePages({ ...TILED, orientation: "portrait", denominator: 5 });
    const landscape = tilePages({ ...TILED, orientation: "landscape", denominator: 5 });
    expect(auto.length).toBe(Math.min(portrait.length, landscape.length));
    expect(auto[0]?.size).toEqual(
      landscape.length < portrait.length ? landscape[0]?.size : portrait[0]?.size,
    );
  });

  it("print at 1:25 and 1:75, the steps a metric scale ruler carries between 1:20, 1:50 and 1:100, and say so on every page", () => {
    const printed = [25, 75].map((denominator) => {
      const tiles = tilePages({ ...TILED, denominator });
      return {
        front: tiles
          .flatMap(tablesOn)
          .some((table) => Math.abs(table.width - 1234 / denominator) < 1e-9),
        footers: tiles.map((page) =>
          textsIn(page, "footer").find((line) => line.includes("print at 100%")),
        ),
      };
    });

    expect(printed).toEqual([
      { front: true, footers: ["Club show · 1:25, print at 100% (actual size)"] },
      { front: true, footers: ["Club show · 1:75, print at 100% (actual size)"] },
    ]);
  });

  it("draw the cover's index at the largest scale that fits it, a scale ruler's 1:75 where 1:50 is too big", () => {
    const hall: PlanSheet = { ...sheetWith([]), room: at(0, 0, 4400, 1200), tables: [] };
    const [cover] = composer.compose(
      hall,
      { ...TILED, denominator: 5 },
      WHOLE_PLAN_SELECTION,
    ).pages;

    expect(titleLines(cover as SheetPage).join(" ")).toContain("this index is at 1:75");
  });

  it("refuse an overlap the registration marks can't fit in, and a scale that isn't one of the sheet scales", () => {
    expect(() => composer.compose(SHEET, { ...TILED, overlapMm: 2 }, WHOLE_PLAN_SELECTION)).toThrow(
      RangeError,
    );
    expect(() =>
      composer.compose(SHEET, { ...TILED, denominator: 3 }, WHOLE_PLAN_SELECTION),
    ).toThrow(RangeError);
  });
});

describe("a sheet's description", () => {
  it("is the title block's room line in full, in every layout, even where the title block wraps it", () => {
    const sheet = sheetWith([COTTAGE, TRACK_PIECE]);
    const layouts: ReadonlyArray<SheetLayout> = [
      { kind: "whole" },
      { kind: "image", pixelsPerStud: 4 },
      { kind: "fit", paper: "a3", orientation: "auto" },
      { kind: "tiled", paper: "a4", orientation: "auto", denominator: 10, overlapMm: 10 },
    ];
    const described = layouts.map((layout) => {
      const document = composer.compose(sheet, layout, WHOLE_PLAN_SELECTION);
      const [first] = document.pages;
      if (!first) throw new Error(`${layout.kind} has no page`);
      return { description: document.description ?? "", titleBlock: titleLines(first).join(" ") };
    });

    expect(described.map(({ description }) => description?.split(" · ")[0])).toEqual(
      layouts.map(() => "Room 375 × 150 studs"),
    );
    expect(
      described.map(({ description, titleBlock }) => titleBlock.includes(description)),
    ).toEqual(layouts.map(() => true));
  });

  it("names each table in its title and describes its own sheet on every page of one file of every table's sheets, fitted or tiled, as that table's sheet alone describes itself", async () => {
    const writer = container.get(SVG_SHEET_WRITER);
    const tables = sheetWith([MY_MODULE, MY_STRAIGHT, MY_COTTAGE]);
    const headings = ["Table 1 · Front", "Table 2 · Back"];
    const layouts: ReadonlyArray<SheetLayout> = [
      { kind: "fit", paper: "a4", orientation: "auto" },
      { ...TILED, paper: "a3", orientation: "landscape" },
    ];
    const described = await Promise.all(
      layouts.map(async (layout) => {
        const document = composer.compose(tables, layout, selection(EACH_TABLE_AREA));
        const zip = await readZip((await writer.write(document, "Tables")).bytes);
        const written = zip.ok
          ? [...zip.value.values()].map((bytes) => {
              const svg = new TextDecoder().decode(bytes);
              return {
                title: /<title>([^<]*)<\/title>/.exec(svg)?.[1] ?? "",
                description: /<desc>([^<]*)<\/desc>/.exec(svg)?.[1] ?? "",
              };
            })
          : [];
        const alone = tables.tables.map((table) =>
          composer.compose(tables, layout, selection({ kind: "table", tableId: table.id })),
        );
        return {
          written,
          alone: alone.flatMap((own, i) =>
            own.pages.map((page) => ({
              title: `Table setup sheets · Club show · ${headings[i]} · ${page.name}`,
              description: own.description ?? "",
            })),
          ),
          named: tables.tables.map((table, i) => {
            const own = alone[i];
            const [heading = ""] = own?.pages[0] ? titleLines(own.pages[0]) : [];
            return (
              heading === headings[i] &&
              heading.includes(table.name) &&
              (own?.description?.startsWith(`${heading} · `) ?? false)
            );
          }),
        };
      }),
    );

    expect(described.map(({ written }) => written)).toEqual(described.map(({ alone }) => alone));
    expect(described.map(({ named }) => named)).toEqual(
      layouts.map(() => tables.tables.map(() => true)),
    );
  });
});

describe("every page", () => {
  it("carries the trademark disclaimer and the parts credit, wholly on the page, on every layout and every kind of page", () => {
    const longKey = sheetWith(
      Array.from({ length: 150 }, (_, i): SheetPlacement => ({
        number: i + 1,
        name: `Train Track 9V Straight #${i + 1}`,
        label: `Train Track 9V Straight #${i + 1}`,
        parts: 1,
        segment: "track",
        top: 0,
        colours: [],
        rings: square(400 + (i % 30) * 160, 800 + Math.floor(i / 30) * 160, 160),
        issue: null,
      })),
    );
    const layouts: ReadonlyArray<readonly [string, PlanSheet, SheetLayout]> = [
      ["whole", SHEET, { kind: "whole" }],
      ["fit A3", SHEET, { kind: "fit", paper: "a3", orientation: "auto" }],
      ["fit A4 with a long key", longKey, { kind: "fit", paper: "a4", orientation: "portrait" }],
      ["tiled A4 at 1:1", SHEET, TILED],
      ["image", SHEET, { kind: "image", pixelsPerStud: "auto" }],
    ];
    const type = container.get(SHEET_TYPEFACE);
    const missing = layouts.flatMap(([name, sheet, layout]) =>
      composer.compose(sheet, layout, WHOLE_PLAN_SELECTION).pages.flatMap((page) => {
        const printed = new Set(
          walk(page.items).flatMap(({ item, transform }) => {
            if (item.kind !== "text") return [];
            const [x, y] = onPage(item.at, transform);
            const whole =
              x >= 0 &&
              y - SMALL_MM >= 0 &&
              x + type.widthMm(item.text, item.style.sizeMm * transform.scale) <=
                page.size.widthMm &&
              y <= page.size.heightMm;
            return whole ? [item.text] : [];
          }),
        );
        return [sheet.disclaimer, PARTS_CREDIT]
          .filter((line) => !printed.has(line))
          .map((line) => `${name}, page ${page.name}: ${line}`);
      }),
    );
    expect(missing).toEqual([]);
  });

  it("keeps every footer line of a tiled sheet, the parts credit last, inside the margin its frame keeps from the page's edges, on every paper either way up", () => {
    const type = container.get(SHEET_TYPEFACE);
    const layouts = (["a4", "letter", "a3"] as const).flatMap((paper) =>
      (["portrait", "landscape"] as const).map((orientation) => ({
        name: `${paper} ${orientation}`,
        layout: { ...TILED, paper, orientation },
      })),
    );
    const outside = layouts.flatMap(({ name, layout }) => {
      const { pages } = composer.compose(SHEET, layout, WHOLE_PLAN_SELECTION);
      const frame = pages
        .flatMap((page) => page.items)
        .find((item) => item.kind === "rect" && item.role === "frame");
      if (frame?.kind !== "rect") throw new Error("a tiled sheet has a framed tile");
      const margin = frame.box.x;
      return pages.flatMap((page) =>
        walk(page.items).flatMap(({ item, transform }) => {
          if (item.kind !== "text" || item.role !== "footer") return [];
          const [x, y] = onPage(item.at, transform);
          const right = x + type.widthMm(item.text, item.style.sizeMm * transform.scale);
          const inside =
            x >= margin && right <= page.size.widthMm - margin && y <= page.size.heightMm - margin;
          return inside ? [] : [`${name}, page ${page.name}: ${item.text}`];
        }),
      );
    });
    expect(outside).toEqual([]);
  });

  it("never cuts a footer line, on a page or a tile, on every paper either way up: each line is whole and fits the width it's drawn in, clear of the check bar beside it", () => {
    const type = container.get(SHEET_TYPEFACE);
    const tables = sheetWith([MY_MODULE, MY_STRAIGHT, MY_COTTAGE]);
    const runs = (["a4", "letter", "a3"] as const).flatMap((paper) =>
      (["portrait", "landscape"] as const).flatMap((orientation) => [
        {
          name: `the whole plan tiled on ${paper} ${orientation}`,
          sheet: SHEET,
          layout: { ...TILED, paper, orientation },
          chosen: WHOLE_PLAN_SELECTION,
        },
        {
          name: `each table tiled on ${paper} ${orientation}`,
          sheet: tables,
          layout: { ...TILED, paper, orientation },
          chosen: selection(EACH_TABLE_AREA),
        },
        {
          name: `each table fitted to ${paper} ${orientation}`,
          sheet: tables,
          layout: { kind: "fit" as const, paper, orientation },
          chosen: selection(EACH_TABLE_AREA),
        },
      ]),
    );
    const cut = runs.flatMap(({ name, sheet, layout, chosen }) => {
      const { pages } = composer.compose(sheet, layout, chosen);
      return pages.flatMap((page, index) => {
        const drawn = walk(page.items);
        const footers = drawn.flatMap(({ item, transform }) =>
          item.kind === "text" && item.role === "footer"
            ? [
                {
                  text: item.text,
                  origin: onPage(item.at, transform),
                  sizeMm: item.style.sizeMm * transform.scale,
                },
              ]
            : [],
        );
        const bar = drawn.flatMap(({ item, transform }) => {
          if (item.kind === "line" && item.role === "check-bar") {
            return [onPage(item.from, transform), onPage(item.to, transform)];
          }
          if (item.kind === "text" && item.role === "check-bar") {
            const [x, y] = onPage(item.at, transform);
            return [[x, y - item.style.sizeMm * transform.scale] as const];
          }
          return [];
        });
        const footerTop = Math.min(...footers.map(({ origin, sizeMm }) => origin[1] - sizeMm));
        const besideBar = bar.filter(([, y]) => y >= footerTop);
        const barLeft = Math.min(...besideBar.map(([x]) => x));
        const barTop = Math.min(...besideBar.map(([, y]) => y));
        const barBottom = Math.max(...besideBar.map(([, y]) => y));
        const left = Math.min(...footers.map(({ origin }) => origin[0]));
        const label = `page ${index + 1} of ${pages.length}`;
        const problems = footers.flatMap(({ text, origin: [x, y], sizeMm }) => {
          const right = x + type.widthMm(text, sizeMm);
          const limit = y >= barTop && y - sizeMm <= barBottom ? barLeft : page.size.widthMm - left;
          return [
            ...(text.includes("…") ? [`cut: "${text}"`] : []),
            ...(right > limit
              ? [`past its width by ${(right - limit).toFixed(1)} mm: "${text}"`]
              : []),
          ];
        });
        const labelled = footers.some(({ text }) => text.includes(label));
        return [...problems, ...(labelled ? [] : [`no "${label}"`])].map(
          (problem) => `${name}, page ${page.name}: ${problem}`,
        );
      });
    });
    expect(cut).toEqual([]);
  });
});

describe("a sheet fitted to one page", () => {
  it("draws at the largest sheet scale whose drawing fits the paper, says so, and stays inside the margins", () => {
    const [page] = composer.compose(
      SHEET,
      { kind: "fit", paper: "a4", orientation: "auto" },
      WHOLE_PLAN_SELECTION,
    ).pages;
    if (!page) throw new Error("a fitted sheet has a page");
    expect(page.size).toEqual({ widthMm: 297, heightMm: 210 });
    expect(titleLines(page).join(" ")).toContain("drawn at 1:20 to fit one A4 page (landscape)");
    const tables = tablesOn(page);
    expect(tables.map((table) => table.width.toFixed(9))).toEqual(
      [1234 / 20, 1200 / 20].map((width) => width.toFixed(9)),
    );
    for (const { item, transform } of walk(page.items)) {
      if (item.kind !== "rect" || item.role === "page") continue;
      const [x, y] = onPage([item.box.x, item.box.y], transform);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + item.box.width * transform.scale).toBeLessThanOrEqual(page.size.widthMm);
      expect(y + item.box.height * transform.scale).toBeLessThanOrEqual(page.size.heightMm);
    }
  });

  it("draws a square room 4, 6, 12, 18 and 24 m a side on A3 at 1:20, 1:25, 1:50, 1:75 and 1:100, so a 6 m room prints 240 mm wide at a scale a metric scale ruler carries rather than 120 mm wide at 1:50", () => {
    const fitted = [4000, 6000, 12_000, 18_000, 24_000].map((side) => {
      const hall: PlanSheet = { ...sheetWith([]), room: at(0, 0, side, side), tables: [] };
      const [page] = composer.compose(
        hall,
        { kind: "fit", paper: "a3", orientation: "auto" },
        WHOLE_PLAN_SELECTION,
      ).pages;
      if (!page) throw new Error("a fitted sheet has a page");
      const widths = walk(page.items).flatMap(({ item, transform }) =>
        item.kind === "rect" && item.role === "room" ? [item.box.width * transform.scale] : [],
      );
      return {
        scale: /drawn at (1:\d+) to fit one A3 page/u.exec(titleLines(page).join(" "))?.[1],
        roomMm: widths.map((width) => width.toFixed(6)),
        bar: textsIn(page, "check").join(" "),
      };
    });

    expect(fitted).toEqual([
      {
        scale: "1:20",
        roomMm: ["200.000000"],
        bar: "this bar measures 64 mm at 100%: 160 studs · 128 cm at 1:20",
      },
      {
        scale: "1:25",
        roomMm: ["240.000000"],
        bar: "this bar measures 64 mm at 100%: 200 studs · 160 cm at 1:25",
      },
      {
        scale: "1:50",
        roomMm: ["240.000000"],
        bar: "this bar measures 64 mm at 100%: 400 studs · 320 cm at 1:50",
      },
      {
        scale: "1:75",
        roomMm: ["240.000000"],
        bar: "this bar measures 64 mm at 100%: 600 studs · 480 cm at 1:75",
      },
      {
        scale: "1:100",
        roomMm: ["240.000000"],
        bar: "this bar measures 64 mm at 100%: 800 studs · 640 cm at 1:100",
      },
    ]);
  });

  it("turns the page whichever way keeps the key on it at the largest scale, and on a page turned one way draws one scale smaller rather than split the plan from its key", () => {
    const placements = Array.from({ length: 28 }, (_, i): SheetPlacement => ({
      number: i + 1,
      name: `3811 Baseplate 32 x 32, Green at stud ${i * 32}, 0`,
      label: `3811 Baseplate 32 x 32, Green at stud ${i * 32}, 0`,
      parts: 1,
      segment: "model",
      top: 0,
      colours: [],
      rings: square(i * 40, 0, 40),
      issue: null,
    }));
    const squareRoom: PlanSheet = {
      ...sheetWith(placements),
      room: at(0, 0, 1500, 1500),
      tables: [],
    };
    const fitted = (["portrait", "landscape", "auto"] as const).map(
      (orientation) =>
        composer.compose(
          squareRoom,
          { kind: "fit", paper: "a3", orientation },
          WHOLE_PLAN_SELECTION,
        ).pages,
    );

    expect({
      scales: fitted.map(
        ([page]) => /drawn at (1:\d+)/u.exec(page ? titleLines(page).join(" ") : "")?.[1],
      ),
      pages: fitted.map((pages) => pages.length),
      auto: fitted[2]?.[0]?.size,
    }).toEqual({
      scales: ["1:10", "1:20", "1:10"],
      pages: [1, 1, 1],
      auto: { widthMm: 297, heightMm: 420 },
    });
  });

  it("fits the scale to what the plan draws, not to the margin kept on every side for dimensions it doesn't write there: a 6 ft trestle's own sheet is at 1:10 on one A4 page and a 2 m table's key stays on its page, the drawing, key, legend and notes clear of each other inside the margins", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const sheets = (
      [
        [1800, 750],
        [1000, 2000],
      ] as const
    ).map(([width, depth]) => {
      const pages = composer.compose(
        trestleSheet(width, depth),
        { kind: "fit", paper: "a4", orientation: "auto" },
        selection(EACH_TABLE_AREA),
      ).pages;
      const blocks = pages.flatMap((page) =>
        page.items.flatMap((item) => {
          const box = item.kind === "group" ? bounds.boxOf(item) : null;
          return item.kind === "group" && box !== null ? [{ page, role: item.role, box }] : [];
        }),
      );
      return {
        scale: pages[0] ? scaleOf(pages[0]) : null,
        pages: pages.length,
        blocks: [...new Set(blocks.map(({ role }) => role))].toSorted(),
        outside: blocks
          .filter(
            ({ page, box }) =>
              !boxWithin(
                insetBox({ x: 0, y: 0, width: page.size.widthMm, height: page.size.heightMm }, 9),
                box,
              ),
          )
          .map(({ role }) => role),
        touching: blocks.flatMap((a, i) =>
          blocks
            .slice(i + 1)
            .filter((b) => boxesOverlap(a.box, b.box))
            .map((b) => `${a.role} and ${b.role}`),
        ),
      };
    });

    expect(sheets).toEqual(
      [10, 20].map((scale) => ({
        scale,
        pages: 1,
        blocks: ["drawing", "footer", "key", "legend", "notes", "title-block"],
        outside: [],
        touching: [],
      })),
    );
  });

  it("continues a key in its next column at a whole row, repeating the column header and the table it's listing, and never ends a column on a table's title", () => {
    const placements = Array.from({ length: 90 }, (_, i): SheetPlacement => ({
      number: i + 1,
      name: `Train Track 9V Straight #${i + 1}, a piece named at enough length to wrap onto a second line`,
      label: `Train Track 9V Straight #${i + 1}`,
      parts: 1,
      segment: "track",
      top: 0,
      colours: [],
      rings: square(400 + (i % 40) * 160, 800 + Math.floor(i / 40) * 160, 160),
      issue: null,
    }));
    const columns = composer
      .compose(
        sheetWith(placements),
        { kind: "fit", paper: "a4", orientation: "portrait" },
        WHOLE_PLAN_SELECTION,
      )
      .pages.flatMap((page) => page.items.filter((item) => item.role === "key"))
      .map(keyRows);
    const groupTitle = /^(Table \d|Not on a table)/u;
    const continued = columns.slice(1).map((rows) => {
      const body = rows.slice(1).filter((row) => !row.endsWith("(continued)"));
      return {
        header: rows[0] === "No. Parts Placement",
        tableNamed: groupTitle.test(rows[1] ?? ""),
        first: body[0] ?? "",
      };
    });

    expect({
      columns: continued.length > 1,
      headerOnEvery: continued.every((column) => column.header),
      tableOnEvery: continued.every((column) => column.tableNamed),
      startsInsideAWrappedName: continued.some(
        (column) => !/^\d+ 1 Train Track/u.test(column.first) && !groupTitle.test(column.first),
      ),
      endsOnATableTitle: columns.some((rows) => groupTitle.test(rows.at(-1) ?? "")),
    }).toEqual({
      columns: true,
      headerOnEvery: true,
      tableOnEvery: true,
      startsInsideAWrappedName: false,
      endsOnATableTitle: false,
    });
  });

  it("lists a run under every table its pieces stand on in a whole plan's key: one table, several together after the single tables also when a piece only overhangs the next one, or none when it only passes round them, and a single model still under the table it stands on most", () => {
    const [front, back] = tableTops(REGION);
    if (!front || !back) throw new Error("the region has two tables");
    const acrossBoth = [
      straightAt(1, front.surface.minX + 320, front.surface.minZ + 160),
      straightAt(1, back.surface.minX + 320, back.surface.minZ + 160),
    ];
    const onTheFront = [
      straightAt(2, front.surface.minX + 320, front.surface.minZ + 640),
      straightAt(2, front.surface.minX + 640, front.surface.minZ + 640),
    ];
    const roundBoth = [
      straightAt(3, front.surface.minX - 400, front.surface.minZ + 1120),
      straightAt(3, back.surface.maxX + 80, front.surface.minZ + 1120),
    ];
    const gap = back.surface.minX - front.surface.maxX;
    const overhangingTheBack: SheetPlacement[] = [
      straightAt(4, front.surface.minX + 320, front.surface.minZ + 960),
      {
        ...straightAt(4, front.surface.maxX - 200, front.surface.minZ + 960),
        rings: rectangle(front.surface.maxX - 200, front.surface.minZ + 960, 280 + gap, 160),
        acrossTables: [front.id, back.id],
      },
    ];
    const mostlyOnTheBack: SheetPlacement = {
      ...MY_COTTAGE,
      number: 5,
      rings: rectangle(front.surface.maxX - 80, back.surface.minZ + 480, 680 + gap, 320),
      acrossTables: [front.id, back.id],
    };
    const rows = composer
      .compose(
        sheetWith([
          ...acrossBoth,
          ...onTheFront,
          ...roundBoth,
          ...overhangingTheBack,
          mostlyOnTheBack,
        ]),
        { kind: "fit", paper: "a3", orientation: "landscape" },
        WHOLE_PLAN_SELECTION,
      )
      .pages.flatMap((page) => page.items.filter((item) => item.role === "key"))
      .flatMap(keyRows);

    expect(
      rows
        .slice(1)
        .filter((row) => !row.includes("Total:"))
        .map((row) => /^(?:\d+(?= \d+ )|Tables? .*|Not on a table.*)/u.exec(row)?.[0])
        .filter((row) => row !== undefined),
    ).toEqual([
      "Table 1 · Front",
      "2",
      "Table 2 · Back",
      "5",
      "Tables 1 and 2",
      "1",
      "4",
      "Not on a table",
      "3",
    ]);
  });

  it("keeps every line of the key inside the margins, for a plan with nothing placed yet, for one with only rail vehicles to count and for one whose table has a long name, on every paper either way up", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const longNamed = sheetWith([{ ...COTTAGE, rings: square(600, 600, 160) }]);
    const sheets: PlanSheet[] = [
      sheetWith([]),
      {
        ...sheetWith([]),
        partsList: { placements: 0, vehicles: 12, parts: 3400, lines: 410, uncounted: 0 },
      },
      {
        ...longNamed,
        tables: longNamed.tables.map((table) => ({
          ...table,
          name: `${"Folding trestle from the community hall store room, ".repeat(3)}${table.name}`,
        })),
      },
    ];
    const outside = sheets.flatMap((sheet) =>
      (["a4", "a3", "letter"] as const).flatMap((paper) =>
        (["portrait", "landscape"] as const).flatMap((orientation) =>
          composer
            .compose(sheet, { kind: "fit", paper, orientation }, WHOLE_PLAN_SELECTION)
            .pages.flatMap((page) =>
              walk(page.items).flatMap(({ item, transform, roles }) => {
                const box = bounds.boxOf(item, transform);
                if (item.kind !== "text" || !roles.includes("key") || box === null) return [];
                const right = page.size.widthMm - 10 + WITHIN_MM;
                return box.x + box.width > right ? [`${paper} ${orientation}: ${item.text}`] : [];
              }),
            ),
        ),
      ),
    );

    expect(outside).toEqual([]);
  });

  it("puts a key too long for the plan's page whole on pages of its own, listing every placement once and in order", () => {
    const many = Array.from({ length: 150 }, (_, i): SheetPlacement => ({
      number: i + 1,
      name: `Train Track 9V Straight #${i + 1}`,
      label: `Train Track 9V Straight #${i + 1}`,
      parts: 1,
      segment: "track",
      top: 0,
      colours: [],
      rings: square(600 + (i % 30) * 80, 600 + Math.floor(i / 30) * 80, 80),
      issue: null,
    }));
    const pages = composer.compose(
      sheetWith(many),
      { kind: "fit", paper: "a4", orientation: "portrait" },
      WHOLE_PLAN_SELECTION,
    ).pages;
    const listed = pages.flatMap((page) =>
      walk(page.items).flatMap(({ item, roles }) =>
        roles.includes("key") &&
        item.kind === "text" &&
        item.style.bold &&
        item.at[0] === 0 &&
        /^\d+$/u.test(item.text)
          ? [Number(item.text)]
          : [],
      ),
    );
    const [plan] = pages;
    expect(pages.length).toBeGreaterThan(1);
    expect(plan?.items.some((item) => item.role === "key")).toBe(false);
    expect(listed).toEqual(many.map((placement) => placement.number));
  });
  it("states the check bar's length and scale in full on a portrait page, wrapping the label rather than cutting it off, at 1:20 and at a hall's smaller scale", () => {
    const club = sheetWith([MY_MODULE, MY_STRAIGHT, MY_COTTAGE]);
    const hall: PlanSheet = { ...club, room: at(0, 0, 12000, 8000) };
    const labels = [club, hall].map((sheet) => {
      const [page] = composer.compose(
        sheet,
        { kind: "fit", paper: "a4", orientation: "portrait" },
        selection(ROOM_AREA),
      ).pages;
      if (!page) throw new Error("the room has a page");
      return `1:${scaleOf(page)} ${textsIn(page, "check").join(" ")}`;
    });

    expect(labels).toEqual([
      "1:20 this bar measures 64 mm at 100%: 160 studs · 128 cm at 1:20; stud grid every 8 studs",
      "1:75 this bar measures 64 mm at 100%: 600 studs · 480 cm at 1:75",
    ]);
  });
});

function bottomOf(boxes: ReadonlyArray<Box>): number {
  return Math.max(...boxes.map((box) => box.y + box.height));
}

function noteLabel(
  text: string,
  x: number,
  z: number,
  heightLdu: number,
): PlanSheet["notes"][number] {
  return { kind: "text", text, color: "#16222c", x, z, rot: 0, heightLdu };
}

function printedNotes(page: SheetPage, bounds: DrawBounds): PrintedItem[] {
  const within = (
    items: ReadonlyArray<DrawItem>,
    transform: Similarity,
    clip: Box | null,
    noted: boolean,
  ): PrintedItem[] =>
    items.flatMap((item): PrintedItem[] => {
      if (item.kind === "group") {
        const inner = composed(transform, item.transform);
        return within(
          item.items,
          inner,
          item.clip === null ? clip : pageBoxOf(item.clip, inner),
          noted || item.role === "layer-notes",
        );
      }
      const box = noted ? bounds.boxOf(item, transform) : null;
      return box === null
        ? []
        : [{ layer: "notes", text: item.kind === "text" ? item.text : null, box, clip }];
    });
  return within(page.items, IDENTITY, null, false);
}

function pageBoxOf(box: Box, transform: Similarity): Box {
  const [x, y] = onPage([box.x, box.y], transform);
  return { x, y, width: box.width * transform.scale, height: box.height * transform.scale };
}

describe("print notes on a table's own sheet", () => {
  const drawings = container.get(PLAN_DRAWING);
  const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
  const front = tableTops(REGION)[0];
  const denominator = 10;
  const mmPerLdu = mmFromLdu(1) / denominator;

  function printed(
    layer: string,
    items: ReadonlyArray<DrawItem>,
    transform: Similarity = IDENTITY,
    clip: Box | null = null,
  ): PrintedItem[] {
    return items.flatMap((item): PrintedItem[] => {
      if (item.kind === "group") {
        const inner = composed(transform, item.transform);
        return printed(
          layer,
          item.items,
          inner,
          item.clip === null ? clip : pageBoxOf(item.clip, inner),
        );
      }
      const box = bounds.boxOf(item, transform);
      return box ? [{ layer, text: item.kind === "text" ? item.text : null, box, clip }] : [];
    });
  }

  function tableSheet(notes: PlanSheet["notes"]): PrintedItem[] {
    if (!front) throw new Error("the region has a front table");
    const sheet = { ...sheetWith([]), notes };
    return drawings
      .draw(sheet, denominator, new Set(drawings.layersOf(sheet)), {
        type: SheetType.ACTUAL,
        heights: null,
        crop: front.surface,
      })
      .layers.flatMap((layer) => printed(layer.id, layer.items));
  }

  it("prints a user's long label 1 stud from its table's edge whole inside the table's drawing, moved in rather than cut at the edge", () => {
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const text = "Crew access only, no public";
    const near = noteLabel(text, surface.maxX - STUD_LDU, surface.minZ + 4 * STUD_LDU, 80);

    const labels = tableSheet([near]).filter((item) => item.text === text);

    expect(labels.map(({ box, clip }) => clip !== null && boxWithin(clip, box))).toEqual([true]);
  });

  it("moves the table's name label on its own sheet clear of a note's text lying where the label would go", () => {
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const nameOf = (items: ReadonlyArray<PrintedItem>) =>
      items.find((item) => item.text?.startsWith(`${front.name} · `))?.box;
    const spot = nameOf(tableSheet([]));
    if (!spot) throw new Error("the table's name is labelled on its sheet");
    const note = noteLabel(
      "Crew access",
      surface.minX + spot.x / mmPerLdu,
      surface.minZ + spot.y / mmPerLdu,
      2 * STUD_LDU,
    );

    const texts = tableSheet([note]);
    const name = nameOf(texts);
    const noted = texts.filter((text) => text.text === "Crew access").map((text) => text.box);

    expect({
      noted: noted.length,
      onTheSpot: noted.some((box) => boxesOverlap(box, spot)),
      nameClear: name !== undefined && !noted.some((box) => boxesOverlap(box, name)),
    }).toEqual({ noted: 1, onTheSpot: true, nameClear: true });
  });
});

function middleOf(rect: LduRect): Point {
  return [(rect.minX + rect.maxX) / 2, (rect.minZ + rect.maxZ) / 2];
}

function noteZone(name: string, rect: LduRect): PlanSheet["notes"][number] {
  return {
    kind: "zone",
    name,
    owner: null,
    color: "#d9822b",
    outline: [
      [rect.minX, rect.minZ],
      [rect.maxX, rect.minZ],
      [rect.maxX, rect.maxZ],
      [rect.minX, rect.maxZ],
    ],
  };
}

describe("print notes on the room's sheet", () => {
  const drawings = container.get(PLAN_DRAWING);
  const { room } = SHEET;
  const printedBounds = new DrawBounds(container.get(SHEET_TYPEFACE));
  const beyond = (left: number, right: number): LduRect => ({
    minX: room.maxX + left,
    minZ: room.minZ + 400,
    maxX: room.maxX + right,
    maxZ: room.minZ + 1000,
  });

  const drawnBox = (notes: PlanSheet["notes"], text: string | null): Box => {
    const { layers } = drawings.draw({ ...SHEET, notes }, 10, new Set(["notes"]));
    const found = walk(layers.flatMap(({ items }) => items)).find(
      ({ item }) => item.kind !== "group" && (item.kind === "text" ? item.text : null) === text,
    );
    const box = found ? printedBounds.boxOf(found.item, found.transform) : null;
    if (box === null) throw new Error(`${text ?? "the zone"} is drawn`);
    return box;
  };

  it("draws a zone through the wall only up to the wall with its name and a label by the wall whole on the page, and leaves out a zone and a label of another hall", () => {
    const sheet: PlanSheet = {
      ...SHEET,
      notes: [
        noteZone("Loading bay", beyond(-400, 3000)),
        noteZone("Next hall's yard", beyond(2000, 5000)),
        noteLabel("Next hall", room.maxX + 3000, room.minZ + 600, 200),
        noteLabel("Fire exit, keep this clear", room.maxX - 20, room.minZ + 1400, 200),
      ],
    };
    const [page] = composer.compose(
      sheet,
      { kind: "fit", paper: "a4", orientation: "auto" },
      WHOLE_PLAN_SELECTION,
    ).pages;
    if (!page) throw new Error("a fitted sheet has a page");
    const drawn = printedNotes(page, printedBounds);
    const wall = walk(page.items).flatMap(({ item, transform }) =>
      item.kind === "rect" && item.role === "room" ? [pageBoxOf(item.box, transform)] : [],
    )[0];
    if (!wall) throw new Error("the room is drawn");
    const onPaper = { x: 0, y: 0, width: page.size.widthMm, height: page.size.heightMm };

    expect(drawn.filter(({ text }) => text !== null).map(({ text }) => text)).toEqual([
      "Loading bay",
      "Fire exit, keep this clear",
    ]);
    expect(drawn.every(({ box }) => boxWithin(onPaper, box))).toBe(true);
    expect(
      drawn.filter(({ text }) => text === null).map(({ clip }) => clip && boxWithin(wall, clip)),
    ).toEqual([true]);
  });

  it("moves a label and a zone's name off the number of a placement they were written over", () => {
    const middle: Point = [room.minX + 3600, room.minZ + 1500];
    const sheet = sheetWith([{ ...COTTAGE, rings: square(middle[0] - 80, middle[1] - 80, 160) }]);
    const zone: LduRect = {
      minX: middle[0] - 900,
      minZ: middle[1] - 600,
      maxX: middle[0] + 900,
      maxZ: middle[1] + 600,
    };
    const covered = [noteLabel("CASTLE", ...middle, 40), noteZone("CASTLE", zone)].map((note) => {
      const { layers } = drawings.draw(
        { ...sheet, notes: [note] },
        20,
        new Set(["models", "notes", "numbers"]),
      );
      const drawn = walk(layers.flatMap(({ items }) => items)).flatMap(({ item, transform }) => {
        const box = printedBounds.boxOf(item, transform);
        return box === null ? [] : [{ item, box }];
      });
      const written = drawn.find(({ item }) => item.kind === "text" && item.text === "CASTLE");
      const number = drawn.find(({ item }) => item.kind === "circle");
      if (!written || !number) throw new Error("the note and the number are drawn");
      return boxesOverlap(written.box, number.box);
    });

    expect(covered).toEqual([false, false]);
  });

  it("writes the name of a zone reaching past the wall on the part of it inside the room", () => {
    const zones: ReadonlyArray<readonly [string, number, number]> = [
      ["Dock", room.maxX - 1600, room.maxX + 6000],
      ["Yard", room.minX - 6000, room.minX + 1600],
    ];
    const outside = zones.filter(([name, minX, maxX]) => {
      const zone = noteZone(name, { minX, minZ: room.minZ + 400, maxX, maxZ: room.minZ + 1600 });
      const wall = drawings.draw(SHEET, 10, new Set(["notes"])).extent;
      const inside = insetBox(wall, -wall.x);
      return !boxWithin(inside, drawnBox([zone], name));
    });

    expect(outside.map(([name]) => name)).toEqual([]);
  });

  it("moves a zone's name off a label written at the zone's middle, keeping the label on its stud and the name in its zone", () => {
    const [left, back] = [room.minX + 3000, room.minZ + 1000];
    const zone: LduRect = { minX: left, minZ: back, maxX: left + 2400, maxZ: back + 1200 };
    const label = noteLabel("CASTLE", left + 1200, back + 600, 200);
    const both = [noteZone("Castle goes here", zone), label];
    const name = drawnBox(both, "Castle goes here");
    const written = drawnBox(both, "CASTLE");

    expect({
      apart: !boxesOverlap(name, insetBox(written, 0.001)),
      inZone: boxWithin(drawnBox(both, null), name),
      labelAt: written,
    }).toEqual({ apart: true, inZone: true, labelAt: drawnBox([label], "CASTLE") });
  });

  it("leaves a zone and a label in the notch of an L-shaped venue off the room's sheet, and keeps the ones on its floor", () => {
    const { minX, minZ, maxX, maxZ } = room;
    const [midX, midZ] = [(minX + maxX) / 2, (minZ + maxZ) / 2];
    const notch: LduRect = {
      minX: midX + 200,
      minZ: midZ + 200,
      maxX: maxX - 200,
      maxZ: maxZ - 200,
    };
    const floor: LduRect = { ...notch, minX: minX + 200, maxX: midX - 200 };
    const [view] = areaViews(
      {
        ...SHEET,
        rooms: [
          { minX, minZ, maxX, maxZ: midZ },
          { minX, minZ: midZ, maxX: midX, maxZ },
        ],
        notes: [
          noteZone("Outside", notch),
          noteLabel("Car park", ...middleOf(notch), 200),
          noteZone("Yard", floor),
          noteLabel("Crew", ...middleOf(floor), 200),
        ],
      },
      { kind: "room" },
    );

    expect(
      view?.sheet.notes.map((note) =>
        note.kind === "text" ? note.text : note.kind === "zone" ? note.name : note.kind,
      ),
    ).toEqual(["Yard", "Crew"]);
  });

  it("centres each label on its stud, as the canvas does, level or turned upright, at its own size or raised to the smallest readable one", () => {
    const middle: Point = [room.minX + 3600, room.minZ + 1500];
    const spots: ReadonlyArray<readonly [number, number]> = [
      [0, 160],
      [0, 20],
      [1, 160],
      [3, 20],
    ];
    const centres = spots.flatMap(([rot, heightLdu]) => {
      const { layers } = drawings.draw(
        {
          ...SHEET,
          notes: [
            {
              kind: "text",
              text: "STATION",
              color: "#aa0000",
              x: middle[0],
              z: middle[1],
              rot,
              heightLdu,
            },
          ],
        },
        10,
        new Set(["notes"]),
      );
      return walk(layers.flatMap(({ items }) => items))
        .flatMap(({ item }) => printedBounds.boxOf(item) ?? [])
        .map((box) => [box.x + box.width / 2, box.y + box.height / 2].map((mm) => mm.toFixed(6)));
    });
    const stud = [middle[0] - room.minX, middle[1] - room.minZ].map((ldu) =>
      (ldu * (mmFromLdu(1) / 10)).toFixed(6),
    );

    expect(centres).toEqual(spots.map(() => stud));
  });
});

const NOBODY = {
  title: null,
  author: null,
  club: null,
  event: null,
  venue: null,
  startDate: null,
  endDate: null,
  comment: null,
};

async function pdfOf(sheet: PlanSheet, layout: SheetLayout) {
  const document = composer.compose(sheet, layout, WHOLE_PLAN_SELECTION);
  const file = await container.get(PDF_SHEET_WRITER).write(document, "words");
  const pages = pdfTextBoxes(
    Buffer.from(file.bytes).toString("latin1"),
    document.pages.map((page) => page.size.heightMm),
  );
  return { document, pages, notes: file.notes };
}

describe("a user's own words in a PDF", () => {
  it("breaks a comment and a label where the user broke them, a label's lines one under the other round its stud", async () => {
    const sheet: PlanSheet = {
      ...SHEET,
      event: { ...NOBODY, comment: "Doors open 8am\nLoad in by dock B\r\nBring clamps" },
      notes: [noteLabel("Yard\nlead", 5000, 1200, 200)],
    };
    const { pages, notes } = await pdfOf(sheet, { kind: "whole" });
    const texts = new Set((pages[0] ?? []).map(({ text }) => text));
    const boxOf = (line: string) => pages[0]?.find(({ text }) => text === line)?.box;
    const [yard, lead] = [boxOf("Yard"), boxOf("lead")];

    expect({
      comment: ["Notes: Doors open 8am", "Load in by dock B", "Bring clamps"].filter((line) =>
        texts.has(line),
      ).length,
      sameMiddle: yard !== undefined && yard.x.toFixed(3) === lead?.x.toFixed(3),
      leadBelow: yard !== undefined && lead !== undefined && lead.y > yard.y,
      notes,
    }).toEqual({ comment: 3, sameMiddle: true, leadBelow: true, notes: [] });
  });

  it("prints a name typed with separate accents, as macOS files have, exactly as the same name with its letters whole", async () => {
    const name = "bahnhof-münchen-café.ldr";
    const [apart, whole] = await Promise.all(
      (["NFD", "NFC"] as const).map((form) =>
        pdfOf(sheetWith([{ ...COTTAGE, name: name.normalize(form) }]), {
          kind: "fit",
          paper: "a4",
          orientation: "auto",
        }),
      ),
    );

    expect(apart?.notes).toEqual([]);
    expect(apart?.pages).toEqual(whole?.pages);
  });

  it("prints a long comment's continuation once in a document of table setup sheets, with the other sheets pointing to the first", () => {
    const comment = Array.from({ length: 400 }, (_, i) => `w${i + 100}`).join(" ");
    const pages = composer.compose(
      { ...SHEET, event: { ...NOBODY, comment } },
      { kind: "fit", paper: "a4", orientation: "auto" },
      { ...WHOLE_PLAN_SELECTION, area: { kind: "each-table" } },
    ).pages;
    const texts = pages.flatMap((page) =>
      walk(page.items).flatMap(({ item }) => (item.kind === "text" ? [item.text] : [])),
    );

    expect(SHEET.tables.length).toBeGreaterThan(1);
    expect({
      endings: texts.filter((line) => line.endsWith("w499")).length,
      here: texts.filter((line) => line === '(more under "Notes, continued")').length,
      first: texts.filter((line) => line.endsWith("with the first sheet)")).length,
    }).toEqual({ endings: 1, here: 1, first: SHEET.tables.length - 1 });
  });

  it("prints the longest comment the app takes whole, in order and inside the margins, on every paper, with the plan drawn no smaller than one step below a short comment's", () => {
    const prose = Array.from({ length: 666 }, (_, i) => `w${i + 100}`)
      .join(" ")
      .slice(0, 4000);
    const lined = Array.from({ length: 800 }, (_, i) => `n${i + 100}`).join("\n");
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const layouts = (["a4", "letter", "a3"] as const).flatMap((paper): SheetLayout[] => [
      { kind: "fit", paper, orientation: "portrait" },
      { kind: "fit", paper, orientation: "landscape" },
      { kind: "tiled", paper, orientation: "auto", denominator: 5, overlapMm: 10 },
    ]);
    for (const layout of layouts) {
      const composedWith = (comment: string) =>
        composer.compose({ ...SHEET, event: { ...NOBODY, comment } }, layout, WHOLE_PLAN_SELECTION)
          .pages;
      const [short] = composedWith("Bring clamps");
      for (const comment of [prose, lined]) {
        const pages = composedWith(comment);
        const [first] = pages;
        if (!short || !first) throw new Error("a sheet has a page");
        const texts = pages.flatMap((page) =>
          walk(page.items).flatMap(({ item, transform, roles }) => {
            const box = item.kind === "text" ? bounds.boxOf(item, transform) : null;
            if (item.kind !== "text" || box === null) return [];
            const margins = {
              x: 10,
              y: 10,
              width: page.size.widthMm - 20,
              height: page.size.heightMm - 20,
            };
            const comments = roles.includes("title-block") || roles.includes("notes");
            return comments ? [{ text: item.text, inside: boxWithin(margins, box) }] : [];
          }),
        );
        const words = texts.flatMap(({ text }) => text.split(" "));
        const said = new Set(comment.split(/\s/u));
        expect({
          words: [...new Set(words.filter((word) => said.has(word)))].join(" "),
          outside: texts.filter(({ inside }) => !inside).length,
          readable: scaleOf(first) <= 2.5 * scaleOf(short),
        }).toEqual({
          words: [...said].join(" "),
          outside: 0,
          readable: true,
        });
      }
    }
  });
});

describe("a table's notes on the plan", () => {
  const drawings = container.get(PLAN_DRAWING);
  const typeface = container.get(SHEET_TYPEFACE);

  function drawn(placements: ReadonlyArray<SheetPlacement>) {
    const sheet = sheetWith(placements);
    const items = walk(
      drawings
        .draw(sheet, 10, new Set(drawings.layersOf(sheet)))
        .layers.flatMap((layer) => layer.items),
    );
    const [table] = items.flatMap(({ item, transform }): Box[] => {
      if (item.kind !== "rect" || item.role !== "table") return [];
      const [x, y] = onPage([item.box.x, item.box.y], transform);
      return [
        {
          x,
          y,
          width: item.box.width * transform.scale,
          height: item.box.height * transform.scale,
        },
      ];
    });
    if (!table) throw new Error("the plan draws the front table");
    const notes = items.flatMap(({ item }): Box[] =>
      item.kind === "text" &&
      /^(Front · |from the left wall )/u.test(item.text) &&
      item.at[0] > table.x &&
      item.at[0] < table.x + table.width &&
      item.at[1] > table.y &&
      item.at[1] < table.y + table.height
        ? [
            {
              x: item.at[0],
              y: item.at[1] - SMALL_MM,
              width: typeface.widthMm(item.text, SMALL_MM),
              height: SMALL_MM,
            },
          ]
        : [],
    );
    const numbers = items.flatMap(({ item }): Box[] =>
      item.kind === "circle" && item.role.startsWith("number")
        ? [
            {
              x: item.center[0] - item.radius,
              y: item.center[1] - item.radius,
              width: 2 * item.radius,
              height: 2 * item.radius,
            },
          ]
        : [],
    );
    return { table, notes, numbers };
  }

  it("lifts a table's notes clear of a placement number at the table's bottom edge, keeping them on the table", () => {
    const front = tableTops(REGION)[0];
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const cottage: SheetPlacement = {
      number: 1,
      name: "my-cottage.ldr at stud 20, 30",
      label: "my-cottage.ldr at stud 20, 30",
      parts: 21,
      segment: "model",
      top: 0,
      colours: [],
      rings: square(surface.minX + 400, surface.maxZ - 240, 160),
      issue: null,
    };
    const bare = drawn([]);
    const numbered = drawn([cottage]);
    const [number] = numbered.numbers;
    if (!number) throw new Error("the plan numbers the cottage");
    const { table } = numbered;

    expect({
      notes: [bare.notes.length, numbered.notes.length],
      coveredAtTheBottom: bare.notes.some((box) => boxesOverlap(box, number)),
      coveredWhenNumbered: numbered.notes.some((box) => boxesOverlap(box, number)),
      lifted: bottomOf(numbered.notes) < bottomOf(bare.notes),
      onTheTable: numbered.notes.every(
        (box) => box.y >= table.y && box.y + box.height <= table.y + table.height,
      ),
    }).toEqual({
      notes: [1, 1],
      coveredAtTheBottom: true,
      coveredWhenNumbered: false,
      lifted: true,
      onTheTable: true,
    });
  });
});

describe("placement markers on the plan", () => {
  const drawings = container.get(PLAN_DRAWING);
  const placements: ReadonlyArray<SheetPlacement> = [
    {
      number: 1,
      name: "module.mpd",
      label: "module.mpd",
      parts: 120,
      segment: "model",
      top: 0,
      colours: [],
      rings: square(1000, 800, 640),
      issue: null,
    },
    {
      number: 2,
      name: "module.mpd (2)",
      label: "module.mpd (2)",
      parts: 96,
      segment: "model",
      top: 0,
      colours: [],
      rings: square(1000, 1440, 640),
      issue: { severity: "error", rules: ["open end"] },
    },
    {
      number: 3,
      name: "2150-1 Train Station",
      label: "2150-1 Train Station",
      parts: 400,
      segment: "model",
      top: 0,
      colours: [],
      rings: rectangle(2200, 700, 1280, 960),
      issue: null,
    },
    {
      number: 4,
      name: "Train Track 9V Straight",
      label: "Train Track 9V Straight",
      parts: 1,
      segment: "track",
      top: 0,
      colours: [],
      rings: rectangle(1700, 900, 320, 160),
      issue: null,
    },
  ];

  function measured(denominator: number) {
    const sheet = sheetWith(placements);
    const items = walk(
      drawings
        .draw(sheet, denominator, new Set(drawings.layersOf(sheet)))
        .layers.flatMap((layer) => layer.items),
    );
    const markers = items.flatMap(({ item, transform }): Box[] => {
      if (item.kind !== "circle" || !item.role.startsWith("number")) return [];
      const [x, y] = onPage(item.center, transform);
      const radius = item.radius * transform.scale;
      return [{ x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius }];
    });
    const diameter = markers[0]?.width ?? 0;
    const footprints = items.flatMap(({ item, transform }): Box[] => {
      if (item.kind !== "path" || !/^(model|track)/u.test(item.role)) return [];
      const points = item.rings.flat().map((point) => onPage(point, transform));
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return [{ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }];
    });
    const small = footprints.filter((box) => box.width < diameter || box.height < diameter);
    return {
      numbers: items
        .flatMap(({ item }) => (item.kind === "text" && item.role === "number" ? [item.text] : []))
        .toSorted(),
      markersOverlapping: markers.flatMap((a, i) =>
        markers
          .slice(i + 1)
          .filter((b) => boxesOverlap(a, b))
          .map(() => i),
      ).length,
      markersOnSmallFootprints: markers.filter((marker) =>
        small.some((footprint) => boxesOverlap(marker, footprint)),
      ).length,
      smallFootprints: small.length,
    };
  }

  it("never drops a marker on a table tiled with footprints smaller than it, and draws every marker that leaves its own centre on a leader", () => {
    const side = 640;
    const tiles = Array.from({ length: 16 }, (_, i): SheetPlacement => ({
      number: i + 1,
      name: `plate ${i + 1}`,
      label: `plate ${i + 1}`,
      parts: 1,
      segment: "model",
      top: 0,
      colours: [],
      rings: square((i % 4) * side, Math.floor(i / 4) * side, side),
      issue: null,
    }));
    const room = mmRectInWorld(REGION, { x: 0, z: 0, width: 1024, depth: 1024 });
    const sheet: PlanSheet = {
      ...sheetWith(tiles),
      room,
      tables: [{ ...tableTops(REGION)[0], surface: room } as TableTop],
    };
    const layers = new Set(drawings.layersOf(sheet).filter((layer) => layer !== "dimensions"));
    const items = walk(drawings.draw(sheet, 100, layers).layers.flatMap((layer) => layer.items));
    const centres = new Set<string>(
      items.flatMap(({ item, transform }) => {
        if (item.kind !== "path" || !item.role.startsWith("model")) return [];
        const points = item.rings.flat().map((point) => onPage(point, transform));
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);
        return [
          `${(Math.min(...xs) + Math.max(...xs)) / 2},${(Math.min(...ys) + Math.max(...ys)) / 2}`,
        ];
      }),
    );
    const markers = markerRings(items).map(({ centre: [x, y] }) => `${x},${y}`);
    const leaders = items.filter(({ item }) => item.kind === "line" && item.role === "leader");
    expect({
      markers: markers.length,
      offTheirCentres: markers.filter((centre) => !centres.has(centre)).length,
    }).toEqual({ markers: 16, offTheirCentres: leaders.length });
  });

  it("keeps the markers of a dense cluster of footprints smaller than a marker from touching, issue markers among them, by moving a marker whose own centre would touch another onto a leader", () => {
    const side = 320;
    const cluster = Array.from({ length: 16 }, (_, i): SheetPlacement => ({
      number: i + 1,
      name: `module ${i + 1}`,
      label: `module ${i + 1}`,
      parts: 1,
      segment: "model",
      rings: square(1500 + (i % 4) * side, 600 + Math.floor(i / 4) * side, side),
      top: 0,
      colours: [],
      issue: i % 2 === 0 ? { severity: "error", rules: ["open end"] } : null,
    }));
    const sheet = sheetWith(cluster);
    const items = walk(
      drawings
        .draw(sheet, 100, new Set(drawings.layersOf(sheet)))
        .layers.flatMap((layer) => layer.items),
    );
    const rings = markerRings(items);
    expect({ markers: rings.length, contacts: ringContacts(rings) }).toEqual({
      markers: 16,
      contacts: 0,
    });
  });

  it("draws a marker beside a footprint smaller than it, so no marker covers a small footprint or another marker, and never drops one, at 1:50 and 1:100", () => {
    expect({ at50: measured(50), at100: measured(100) }).toEqual({
      at50: {
        numbers: ["1", "2", "3", "4"],
        markersOverlapping: 0,
        markersOnSmallFootprints: 0,
        smallFootprints: 3,
      },
      at100: {
        numbers: ["1", "2", "3", "4"],
        markersOverlapping: 0,
        markersOnSmallFootprints: 0,
        smallFootprints: 4,
      },
    });
  });
});

describe("an image", () => {
  it("draws the plan so a stud is the chosen whole pixels at the PNG's density, and states its check bar in pixels", () => {
    const counts = [1, 3, 8, 32];
    const drawn = counts.map((pixelsPerStud) => {
      const { pages } = composer.compose(
        SHEET,
        { kind: "image", pixelsPerStud },
        WHOLE_PLAN_SELECTION,
      );
      const [page] = pages;
      if (!page || pages.length !== 1) throw new Error("an image is one page");
      const title = titleLines(page).join(" ");
      return {
        tablesPx: tablesOn(page).map((table) =>
          [table.width, table.height].map((mm) => (mm * IMAGE_PIXELS_PER_MM).toFixed(9)),
        ),
        scale: title.includes(`drawn at ${pixelsPerStud} px per stud`),
        printAdvice: title.includes("100%"),
      };
    });
    const [eight] = composer.compose(
      SHEET,
      { kind: "image", pixelsPerStud: 8 },
      WHOLE_PLAN_SELECTION,
    ).pages;
    expect(drawn).toEqual(
      counts.map((pixelsPerStud) => ({
        tablesPx: REGION.footprint.tables.map((table) =>
          [table.rect.width, table.rect.depth].map((mm) =>
            ((lduFromMm(mm) / STUD_LDU) * pixelsPerStud).toFixed(9),
          ),
        ),
        scale: true,
        printAdvice: false,
      })),
    );
    expect(eight && titleLines(eight)).toContain(
      "this bar is 256 px at 4 px per mm: 32 studs · 25.6 cm; stud grid every 2 studs, heavy every 8 studs",
    );
  });

  it("refuses a pixel count that isn't whole, or is past the one that draws at 1:1", () => {
    for (const pixelsPerStud of [0, 2.5, 33]) {
      expect(() =>
        composer.compose(SHEET, { kind: "image", pixelsPerStud }, WHOLE_PLAN_SELECTION),
      ).toThrow(RangeError);
    }
  });

  it("draws a hall at the largest whole pixels per stud whose sheet is one image within the PNG's tile limit when no count is chosen, and keeps a chosen count even where its sheet needs tiles", () => {
    const hall = { ...SHEET, room: at(0, 0, 9000, 7000) };
    const imagePixels = (pixelsPerStud: PixelsPerStudChoice) => {
      const [page] = composer.compose(
        hall,
        { kind: "image", pixelsPerStud },
        WHOLE_PLAN_SELECTION,
      ).pages;
      if (!page) throw new Error("an image is one page");
      return {
        longest: Math.max(page.size.widthMm, page.size.heightMm) * IMAGE_PIXELS_PER_MM,
        title: titleLines(page).join(" "),
      };
    };
    const resolved = (pixelsPerStud: PixelsPerStudChoice) =>
      composer.resolved(hall, { kind: "image", pixelsPerStud }, WHOLE_PLAN_SELECTION);
    const largest = resolved("auto");
    if (largest.kind !== "image") throw new Error("an image stays an image");
    const { pixelsPerStud } = largest;

    expect({
      fits: imagePixels(pixelsPerStud).longest <= MAX_IMAGE_PX,
      oneMoreFits: imagePixels(pixelsPerStud + 1).longest <= MAX_IMAGE_PX,
      drawnAt: imagePixels("auto").title.includes(`drawn at ${pixelsPerStud} px per stud`),
      chosen: resolved(8),
      chosenFits: imagePixels(8).longest <= MAX_IMAGE_PX,
    }).toEqual({
      fits: true,
      oneMoreFits: false,
      drawnAt: true,
      chosen: { kind: "image", pixelsPerStud: 8 },
      chosenFits: false,
    });
  });
});

const SHOW: PlanRegion = {
  ...REGION,
  footprint: {
    ...REGION.footprint,
    tables: [
      ...REGION.footprint.tables,
      {
        id: "t3",
        name: "Side",
        number: 3,
        rect: { x: 200, z: 900, width: 600, depth: 200 },
        heightMm: 800,
      },
    ],
  },
};

const TRACK_PIECE: SheetPlacement = {
  number: 2,
  name: "Train Track 9V Straight #1",
  label: "Train Track 9V Straight #1",
  parts: 1,
  segment: "track",
  top: 0,
  colours: [],
  rings: square(4000, 2000, 160),
  issue: null,
};

const TABLE_PLAN: SheetSelection = {
  name: "Table plan",
  content: "tables",
  area: ROOM_AREA,
  layers: TABLE_PLAN_LAYERS,
};

function legendLabels(page: SheetPage): string[] {
  return walk(page.items).flatMap(({ item }) =>
    item.kind === "text" && item.role === "legend" ? [item.text] : [],
  );
}

function textsIn(page: SheetPage, role: string): string[] {
  return walk(page.items).flatMap(({ item, roles }) =>
    item.kind === "text" && roles.includes(role) ? [item.text] : [],
  );
}

const RENUMBERED: PlanRegion = {
  ...REGION,
  footprint: {
    ...REGION.footprint,
    tables: [
      {
        id: "a",
        name: "Table 1",
        number: 1,
        rect: { x: 100, z: 100, width: 600, depth: 300 },
        heightMm: 800,
      },
      {
        id: "b",
        name: "Table 3",
        number: 3,
        rect: { x: 800, z: 100, width: 600, depth: 300 },
        heightMm: 800,
      },
      {
        id: "c",
        name: "Table 2",
        number: 2,
        rect: { x: 1500, z: 100, width: 600, depth: 300 },
        heightMm: 800,
      },
      {
        id: "d",
        name: "Table 4",
        number: 4,
        rect: { x: 2200, z: 100, width: 600, depth: 300 },
        heightMm: 800,
      },
    ],
  },
};

describe("plan errors and warnings on a sheet", () => {
  it("mark a placement with a warning apart from one with an error, in greyscale and in words: dotted with a ringed number against dashed with a filled one, the key naming each rule and the legend each mark", () => {
    const sheet = sheetWith([
      {
        ...MY_MODULE,
        rings: square(600, 600, 8),
        issue: { severity: "warning", rules: ["dead-end siding"] },
      },
      {
        ...MY_COTTAGE,
        number: 2,
        rings: square(4000, 600, 8),
        issue: { severity: "error", rules: ["off the tables"] },
      },
    ]);
    const [page] = composer.compose(sheet, { kind: "whole" }, selection(ROOM_AREA)).pages;
    if (!page) throw new Error("a whole sheet has a page");
    const drawn = walk(page.items);
    const outline = (role: string) =>
      drawn.flatMap(({ item }) =>
        item.kind === "path" && item.role === role ? [item.paint.dashMm.join(" ")] : [],
      );
    const marker = (role: string) =>
      drawn.flatMap(({ item }) =>
        item.kind === "circle" && item.role === role
          ? [{ filled: item.paint.fill?.r !== 255, ring: item.paint.dashMm.join(" ") }]
          : [],
      );
    const key = textsIn(page, "key");

    expect({
      warned: outline("model warned"),
      errored: outline("model flagged"),
      warnedMarker: marker("number warned"),
      erroredMarker: marker("number flagged"),
      key: key.filter((text) => / · (error|warning): /u.test(text)),
      legend: legendLabels(page).filter((label) => label.startsWith("Placement with")),
    }).toEqual({
      warned: ["0.4 0.7"],
      errored: ["1.6 0.8"],
      warnedMarker: [{ filled: false, ring: "0.4 0.7" }],
      erroredMarker: [{ filled: true, ring: "" }],
      key: [
        "my-mils-straight.ldr · warning: dead-end siding",
        "my-cottage.ldr · error: off the tables",
      ],
      legend: ["Placement with a plan error (see key)", "Placement with a plan warning (see key)"],
    });
  });

  it("leave a mark out of the legend when the only placement carrying it is on a layer the sheet leaves out", () => {
    const sheet = sheetWith([
      { ...MY_COTTAGE, issue: { severity: "error", rules: ["off the tables"] } },
      MY_STRAIGHT,
    ]);
    const marked = (layers: SheetSelection["layers"]) => {
      const [page] = composer.compose(
        sheet,
        { kind: "whole" },
        { ...selection(ROOM_AREA), layers },
      ).pages;
      if (!page) throw new Error("a whole sheet has a page");
      return legendLabels(page).filter((label) => label.startsWith("Placement with"));
    };

    expect({
      track: marked(["room", "track", "numbers"]),
      models: marked(["room", "models", "numbers"]),
    }).toEqual({ track: [], models: ["Placement with a plan error (see key)"] });
  });
});

describe("a sheet's legend", () => {
  it("lists only what the sheet draws: no walls, aisle or pillar beyond the tables it's cropped to, and no placement number on a sheet with no placement", () => {
    const sheet: PlanSheet = {
      ...sheetWith([MY_COTTAGE]),
      aisles: [{ name: "Front", rect: at(0, 900, 3000, 300), side: "public" }],
      obstacles: [{ name: "Post", rect: at(2800, 1000, 100, 100), kind: "pillar" }],
    };
    const legend = (area: SheetSelection["area"], layers = MAIN_PLAN_LAYERS) =>
      composer
        .compose(
          sheet,
          { kind: "fit", paper: "a4", orientation: "auto" },
          { ...selection(area), layers },
        )
        .pages.flatMap(legendLabels);
    const beyondTheTables = ["Room walls", "Public aisle", "Pillar (keep clear)"];

    expect({
      room: beyondTheTables.filter((label) => legend(ROOM_AREA).includes(label)),
      tables: beyondTheTables.filter((label) => legend(TABLES_AREA).includes(label)),
      eachTable: beyondTheTables.filter((label) => legend(EACH_TABLE_AREA).includes(label)),
      trackOnly: legend(ROOM_AREA, ["room", "track", "numbers"]),
    }).toEqual({ room: beyondTheTables, tables: [], eachTable: [], trackOnly: ["Room walls"] });
  });

  it.each([14, 90])(
    "is printed whole inside the margins and above the footer in every layout, for a plan with every kind of venue item and tables of %i heights",
    (heights) => {
      const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
      const room = sheetWith([MY_COTTAGE, MY_STRAIGHT]);
      const venue: PlanSheet = {
        ...room,
        event: {
          title: "Spring show",
          author: "Sam",
          club: "Riverside LUG",
          event: null,
          venue: "Riverside Hall",
          startDate: "2027-03-14",
          endDate: "2027-03-15",
          comment: "Doors open 8 am\nLoad in by dock B\nBring clamps\nLast crew locks up",
        },
        tables: Array.from({ length: heights }, (_, i): TableTop => ({
          id: `t${i}`,
          name: `Table ${i + 1}`,
          number: i + 1,
          heightMm: 700 + 10 * i,
          surface: at(200 * i, 200, 200, 600),
          studs: { studsWide: 24, studsDeep: 74, rect: at(200 * i, 200, 200, 600) },
        })),
        aisles: [
          { name: "Front", rect: at(0, 900, 3000, 300), side: "public" },
          { name: "Back", rect: at(0, 0, 3000, 200), side: "crew" },
        ],
        obstacles: (["pillar", "door", "power"] as const).map((kind, i) => ({
          name: kind,
          rect: at(400 * i, 820, 60, 60),
          kind,
        })),
      };
      const short: string[] = [];
      const rows: number[] = [];
      for (const content of ["placements", "tables"] as const) {
        for (const paper of ["a4", "letter"] as const) {
          for (const layout of [
            { kind: "fit", paper, orientation: "landscape" },
            { ...TILED, paper, orientation: "landscape", denominator: 5 },
          ] as const) {
            const layers = content === "tables" ? TABLE_PLAN_LAYERS : MAIN_PLAN_LAYERS;
            const chosen = { ...selection(ROOM_AREA), content, layers };
            const { pages } = composer.compose(venue, layout, chosen);
            const labels = pages.flatMap(legendLabels);
            rows.push(new Set(labels.filter((label) => /^Table, .* cm high$/u.test(label))).size);
            for (const page of pages) {
              const printed = walk(page.items).flatMap(({ item, transform, roles }) => {
                const box = bounds.boxOf(item, transform);
                return box === null ? [] : [{ item, box, roles }];
              });
              const footer = Math.min(
                ...printed.filter(({ item }) => item.role === "footer").map(({ box }) => box.y),
              );
              for (const { item, box, roles } of printed) {
                if (item.kind !== "text" || !roles.includes("legend")) continue;
                if (box.y + box.height > footer || box.x + box.width > page.size.widthMm) {
                  short.push(`${content} ${paper} ${layout.kind} ${page.name}: ${item.text}`);
                }
              }
            }
          }
        }
      }

      const none = Array.from({ length: 4 }, () => 0);
      expect({ short, rows }).toEqual({ short: [], rows: [...none, ...none.map(() => heights)] });
    },
  );
});

const TRESTLE_ROW: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 1829, 762],
  [1829, 0, 1829, 762],
  [3658, 0, 1829, 762],
  [5487, 0, 1829, 762],
  [1829, 762, 475, 518],
  [2624, 762, 320, 326],
  [5000, 3000, 150, 150],
];

function trestleHall(): PlanSheet {
  return {
    ...sheetWith([]),
    room: at(0, 0, 8000, 6000),
    tables: TRESTLE_ROW.map(([x, z, width, depth], i): TableTop => ({
      id: `t${i + 1}`,
      name: `Table ${i + 1}`,
      number: i + 1,
      heightMm: 730,
      surface: at(x, z, width, depth),
      studs: studsInside(REGION, { x, z, width, depth }),
    })),
  };
}

function trestleHallPage(): SheetPage {
  const [page] = composer.compose(
    trestleHall(),
    { kind: "fit", paper: "a3", orientation: "auto" },
    TABLE_PLAN,
  ).pages;
  if (!page) throw new Error("a fitted sheet has a page");
  return page;
}

describe("a table plan of trestles butted end to end, fillers butted under one and a stool-sized table apart", () => {
  it("draws no dimension line, dimension label or table name across a table, and states a length in centimetres alone where the full label is longer than the edge it measures", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const page = trestleHallPage();
    const tables = tablesOn(page).map((box) => insetBox(box, PAINTS.dimension.strokeMm));
    const drawn = walk(page.items).flatMap(({ item, transform, roles }) => {
      if (!roles.includes("drawing")) return [];
      if (item.role !== "dimension" && item.role !== "label") return [];
      const box = bounds.boxOf(item, transform);
      return box === null ? [] : [{ text: item.kind === "text" ? item.text : "a line", box }];
    });
    const acrossATable = drawn
      .filter(({ box }) => tables.some((table) => boxesOverlap(box, table)))
      .map(({ text }) => text);
    const lengths = drawn
      .map(({ text }) => text)
      .filter((text) => text.endsWith(" cm") && !text.startsWith("room "));

    expect({ scale: scaleOf(page), acrossATable, lengths }).toEqual({
      scale: 50,
      acrossATable: [],
      lengths: ["182.9 cm", "182.9 cm", "182.9 cm", "76.2 cm", "47.5 cm", "32 cm", "15 cm"],
    });
  });

  it("draws every table's number inside its table, smaller on a small one, and beside a table too small to hold the smallest number, on a leader from its edge, so no table is hidden under its number", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const page = trestleHallPage();
    const tables = tablesOn(page);
    const numbers = walk(page.items).flatMap(({ item, transform }) => {
      if (item.role !== "table-number") return [];
      const box = bounds.boxOf(item, transform);
      return box === null ? [] : [{ item, box }];
    });
    const rings = numbers.filter(({ item }) => item.kind === "circle").map(({ box }) => box);
    const where = rings.map((ring) => {
      const inside = tables.findIndex((table) => boxWithin(table, ring));
      if (inside >= 0) return `inside table ${inside + 1}`;
      return tables.some((table) => boxesOverlap(table, ring)) ? "over a table" : "beside";
    });
    const leaders = numbers.filter(({ item }) => item.kind === "line").map(({ box }) => box);
    const stool = tables.at(-1);
    const leaderJoins = leaders.map(
      (leader) =>
        stool !== undefined &&
        boxesOverlap(leader, insetBox(stool, -WITHIN_MM)) &&
        rings.some((ring) => boxesOverlap(leader, ring)),
    );
    const widths = rings.map((ring) => Math.round(ring.width * 10) / 10);

    expect({ where, leaderJoins, widths }).toEqual({
      where: [
        "inside table 1",
        "inside table 2",
        "inside table 3",
        "inside table 4",
        "inside table 5",
        "inside table 6",
        "beside",
      ],
      leaderJoins: [true],
      widths: [14.6, 10.9, 14.6, 14.6, 8.9, 5.8, 5.2],
    });
  });
});

describe("table numbers", () => {
  it("keep every number's ring off its neighbours' on a long hall's table plan at a small scale", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const hall: PlanSheet = {
      ...sheetWith([]),
      room: at(0, 0, 48_000, 2500),
      tables: Array.from({ length: 24 }, (_, i): TableTop => ({
        id: `t${i}`,
        name: `Table ${i + 1}`,
        number: i + 1,
        heightMm: 730,
        surface: at(200 + 1900 * i, 200, 1829, 762),
        studs: { studsWide: 228, studsDeep: 95, rect: at(200 + 1900 * i, 200, 1829, 762) },
      })),
    };
    const tablePlan = {
      ...selection(ROOM_AREA),
      content: "tables",
      layers: TABLE_PLAN_LAYERS,
    } as const;
    const [page] = composer.compose(
      hall,
      { kind: "fit", paper: "a3", orientation: "auto" },
      tablePlan,
    ).pages;
    const rings = walk(page?.items ?? []).flatMap(({ item, transform }) => {
      const box =
        item.kind === "circle" && item.role === "table-number"
          ? bounds.boxOf(item, transform)
          : null;
      return box === null ? [] : [insetBox(box, WITHIN_MM)];
    });
    const touching = rings.filter((ring, i) =>
      rings.some((other, j) => i !== j && boxesOverlap(ring, other)),
    );

    expect({ rings: rings.length, touching }).toEqual({ rings: 24, touching: [] });
  });

  it("number each table on the table plan and in its schedule by the table's own number, the one its name carries, whatever its place in the list", () => {
    const sheet = { ...sheetWith([]), tables: tableTops(RENUMBERED) };
    const [page] = composer.compose(
      sheet,
      { kind: "fit", paper: "a3", orientation: "auto" },
      TABLE_PLAN,
    ).pages;
    if (!page) throw new Error("a fitted sheet has a page");
    const tables = tablesOn(page);
    const circles = walk(page.items).flatMap(({ item, transform }) => {
      if (item.kind !== "text" || item.role !== "table-number") return [];
      const [x, y] = onPage(item.at, transform);
      const under = tables.findIndex(
        (box) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height,
      );
      return [`${item.text} on ${RENUMBERED.footprint.tables[under]?.name ?? "no table"}`];
    });
    const schedule = page.items
      .filter((item) => item.role === "key")
      .flatMap(keyRows)
      .filter((row) => /Table \d$/u.test(row))
      .map((row) => `${row.split(" ")[0] ?? ""} for ${row.slice(row.lastIndexOf("Table "))}`);

    expect({ circles, schedule }).toEqual({
      circles: ["1 on Table 1", "3 on Table 3", "2 on Table 2", "4 on Table 4"],
      schedule: ["1 for Table 1", "3 for Table 3", "2 for Table 2", "4 for Table 4"],
    });
  });
});

function withoutSpaces(words: string): string {
  return words.replaceAll(/\s/gu, "");
}

describe("sheet sets", () => {
  it("draw a table plan: tables coloured by height and numbered at their centres, a schedule of each table, and a legend of heights", () => {
    const sheet = { ...sheetWith([COTTAGE, TRACK_PIECE]), tables: tableTops(SHOW) };
    const [page] = composer.compose(
      sheet,
      { kind: "fit", paper: "a3", orientation: "auto" },
      TABLE_PLAN,
    ).pages;
    if (!page) throw new Error("a fitted sheet has a page");
    const drawn = walk(page.items);
    const fills = drawn.flatMap(({ item }) =>
      item.kind === "rect" && item.role === "table" ? [JSON.stringify(item.paint.fill)] : [],
    );
    const tables = tablesOn(page);
    const badges = drawn.flatMap(({ item, transform }) =>
      item.kind === "circle" && item.role === "table-number"
        ? [onPage(item.center, transform)]
        : [],
    );
    const schedule = textsIn(page, "key");
    const studs = SHOW.footprint.tables.map((table) => studsInside(SHOW, table.rect));
    expect(fills).toHaveLength(3);
    expect(fills[0]).toBe(fills[2]);
    expect(fills[1]).not.toBe(fills[0]);
    expect(badges.map(([x, y]) => [x.toFixed(6), y.toFixed(6)])).toEqual(
      tables.map((table) => [
        (table.x + table.width / 2).toFixed(6),
        (table.y + table.height / 2).toFixed(6),
      ]),
    );
    expect(textsIn(page, "drawing").filter((t) => /^\d+$/u.test(t))).toEqual(["1", "2", "3"]);
    expect(schedule.slice(0, 7)).toEqual([
      "Tables: numbers on the plan · 3 tables at 2 heights",
      "No.",
      "Height",
      "Size",
      "Studs on the lattice",
      "From left, back wall",
      "Table",
    ]);
    expect(schedule.slice(7, 13)).toEqual([
      "1",
      "80 cm",
      "123.4 × 60 cm",
      `${studs[0]?.studsWide} × ${studs[0]?.studsDeep}`,
      "20, 20 cm",
      "Front",
    ]);
    expect(legendLabels(page)).toEqual([
      "Room walls",
      "Dimension in studs and cm",
      "Table number (see schedule)",
      "Table, 80 cm high",
      "Table, 90 cm high",
    ]);
    expect(titleLines(page)[0]).toBe("Table plan · Club show");
    expect(drawn.some(({ item }) => item.role === "model" || item.role === "number")).toBe(false);
  });

  it("keep a table plan's summary in its schedule's title line, so seven club tables in a U fit one page with no page left for the summary alone", () => {
    const club = { width: 1800, depth: 750, heightMm: 750 };
    const hall: PlanRegion = {
      ...REGION,
      footprint: {
        ...REGION.footprint,
        roomWidthMm: 9000,
        roomDepthMm: 7000,
        tables: [
          [1472, 1472, club.width, club.depth],
          [3272, 1472, club.width, club.depth],
          [5072, 1472, club.width, club.depth],
          [1472, 2222, club.depth, club.width],
          [1472, 4022, club.depth, club.width],
          [6122, 2222, club.depth, club.width],
          [6122, 4022, club.depth, club.width],
        ].map(([x = 0, z = 0, width = 0, depth = 0], i) => ({
          id: `t${i + 1}`,
          name: `Table ${i + 1}`,
          number: i + 1,
          rect: { x, z, width, depth },
          heightMm: club.heightMm,
        })),
      },
    };
    const sheet = {
      ...sheetWith([]),
      room: mmRectInWorld(hall, { x: 0, z: 0, width: 9000, depth: 7000 }),
      tables: tableTops(hall),
    };
    const { pages } = composer.compose(
      sheet,
      { kind: "fit", paper: "a3", orientation: "auto" },
      TABLE_PLAN,
    );
    const schedule = pages.map((page) => textsIn(page, "key"));

    expect({ pages: pages.length, title: schedule[0]?.[0] }).toEqual({
      pages: 1,
      title: "Tables: numbers on the plan · 7 tables at 1 height",
    });
  });

  it("print every table's name and every table still to get whole in the schedule, inside the margins, on every paper either way up", () => {
    const names = Array.from({ length: 12 }, (_, i) =>
      i % 3 === 0
        ? `Riverside Community Hall folding trestle by the main stage and kitchen door number ${i + 1}`
        : `Station approach ${i + 1}`,
    );
    const shortfall =
      "Six foot folding trestle from the Riverside Community Hall store room: 12 placed, 8 owned, 4 to borrow or buy before the doors open on Saturday";
    const hall: PlanRegion = {
      ...REGION,
      footprint: {
        ...REGION.footprint,
        roomWidthMm: 12_000,
        roomDepthMm: 8000,
        tables: names.map((name, i) => ({
          id: `t${i + 1}`,
          name,
          number: i + 1,
          rect: {
            x: 200 + (i % 4) * 2900,
            z: 200 + Math.floor(i / 4) * 2600,
            width: 1800,
            depth: 750,
          },
          heightMm: 750,
        })),
      },
    };
    const sheet: PlanSheet = {
      ...sheetWith([]),
      room: mmRectInWorld(hall, { x: 0, z: 0, width: 12_000, depth: 8000 }),
      tables: tableTops(hall),
      tableShortfalls: [shortfall],
    };
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));

    for (const paper of ["a4", "letter", "a3"] as const) {
      for (const orientation of ["portrait", "landscape", "auto"] as const) {
        const { pages } = composer.compose(sheet, { kind: "fit", paper, orientation }, TABLE_PLAN);
        const key = pages.flatMap((page) =>
          walk(page.items)
            .filter(({ roles }) => roles.includes("key"))
            .flatMap(({ item, transform }) => {
              const box = item.kind === "text" ? bounds.boxOf(item, transform) : null;
              return box && item.kind === "text"
                ? [{ text: item.text, right: page.size.widthMm - (box.x + box.width) }]
                : [];
            }),
        );
        const printed = withoutSpaces(key.map(({ text }) => text).join(" "));
        expect({
          layout: `${paper} ${orientation}`,
          cut: [...names, shortfall].filter((words) => !printed.includes(withoutSpaces(words))),
          pastTheMargin: key.filter(({ right }) => right < 10 - WITHIN_MM).length,
        }).toEqual({ layout: `${paper} ${orientation}`, cut: [], pastTheMargin: 0 });
      }
    }
  });

  it("draw each obstacle by its kind and each aisle by its side: only obstacles that block are hatched, a power point is a filled marker, the public aisle is dashed, every aisle is labelled with its side, and the legend lists the kinds and sides shown", () => {
    const sheet: PlanSheet = {
      ...sheetWith([]),
      obstacles: [
        { name: "Pillar A", rect: at(0, 0, 200, 200), kind: "pillar" },
        { name: "Fire door", rect: at(2800, 1100, 200, 100), kind: "door" },
        { name: "Socket", rect: at(300, 300, 100, 100), kind: "power" },
      ],
      aisles: [
        { name: "Visitors", rect: at(200, 800, 2500, 400), side: "public" },
        { name: "Pit", rect: at(200, 0, 2500, 200), side: "crew" },
      ],
    };
    const [page] = composer.compose(
      sheet,
      { kind: "fit", paper: "a3", orientation: "auto" },
      TABLE_PLAN,
    ).pages;
    if (!page) throw new Error("a fitted sheet has a page");
    const drawn = walk(page.items);
    const inLayer = (layer: string) =>
      drawn.filter(({ roles }) => roles.includes(`layer-${layer}`)).map(({ item }) => item);
    const areas = [...inLayer("aisles"), ...inLayer("obstacles")].flatMap((item) =>
      item.kind === "rect"
        ? [
            {
              role: item.role,
              filled: item.paint.fill !== null,
              dashed: item.paint.dashMm.length > 0,
            },
          ]
        : [],
    );

    expect(inLayer("obstacles").map((item) => item.role)).toEqual([
      "obstacle pillar",
      "hatch",
      "obstacle door",
      "hatch",
      "obstacle power",
    ]);
    expect(areas).toEqual([
      { role: "aisle public", filled: true, dashed: true },
      { role: "aisle crew", filled: true, dashed: false },
      { role: "obstacle pillar", filled: false, dashed: false },
      { role: "obstacle door", filled: false, dashed: false },
      { role: "obstacle power", filled: true, dashed: false },
    ]);
    expect(textsIn(page, "layer-dimensions")).toEqual(
      expect.arrayContaining([
        "Pillar A",
        "Fire door",
        "Socket",
        "Visitors · public",
        "Pit · crew",
      ]),
    );
    expect(legendLabels(page)).toEqual([
      "Room walls",
      "Public aisle",
      "Crew aisle (reach)",
      "Pillar (keep clear)",
      "Door (keep clear)",
      "Power point (marker)",
      "Dimension in studs and cm",
      "Table number (see schedule)",
      "Table, 80 cm high",
      "Table, 90 cm high",
    ]);
  });

  it("draw only the layers a sheet set names, and list only the placements those layers show, under their plan numbers", () => {
    const [page] = composer.compose(
      sheetWith([COTTAGE, TRACK_PIECE]),
      { kind: "whole" },
      {
        name: "Track only",
        content: "placements",
        area: ROOM_AREA,
        layers: ["room", "track", "numbers"],
      },
    ).pages;
    if (!page) throw new Error("a whole sheet has a page");
    const roles = new Set(walk(page.items).map(({ item }) => item.role));
    const key = textsIn(page, "key");
    expect({
      table: roles.has("table"),
      model: roles.has("model"),
      track: roles.has("track"),
      room: roles.has("room"),
    }).toEqual({ table: false, model: false, track: true, room: true });
    expect(legendLabels(page)).toEqual([
      "Room walls",
      "Track piece outline",
      "Placement number (see key)",
    ]);
    const badges = walk(page.items).flatMap(({ item, roles: groups }) =>
      item.kind === "text" && item.role === "number" && groups.includes("layer-numbers")
        ? [item.text]
        : [],
    );
    expect(badges).toEqual(["2"]);
    const row = key.indexOf("2");
    expect(key.slice(row, row + 3)).toEqual(["2", "1", "Train Track 9V Straight #1"]);
    expect(key).not.toContain(COTTAGE.label);
  });
});

const CLUB_TABLE_LONG_MM = 1800;
const CLUB_TABLE_SHORT_MM = 750;
const CLUB_TABLE_HIGH_MM = 750;

function clubTable(number: number, x: number, z: number, turned: boolean): PlanTable {
  return {
    id: `table-${number}`,
    number,
    name: tableName(number),
    rect: {
      x,
      z,
      width: turned ? CLUB_TABLE_SHORT_MM : CLUB_TABLE_LONG_MM,
      depth: turned ? CLUB_TABLE_LONG_MM : CLUB_TABLE_SHORT_MM,
    },
    heightMm: CLUB_TABLE_HIGH_MM,
  };
}

const HALL: PlanRegion = {
  id: "plan-1",
  name: "Plan 1",
  originChunkX: 0,
  originChunkZ: 0,
  footprint: {
    roomWidthMm: 9000,
    roomDepthMm: 7000,
    rooms: [],
    tables: [
      clubTable(1, 1472, 1472, false),
      clubTable(2, 3272, 1472, false),
      clubTable(3, 5072, 1472, false),
      clubTable(4, 1472, 2222, true),
      clubTable(5, 1472, 4022, true),
      clubTable(6, 6144, 2222, true),
      clubTable(7, 6144, 4022, true),
    ],
    obstacles: [
      {
        id: "o1",
        name: "Obstacle 1",
        rect: { x: 4100, z: 3900, width: 400, depth: 400 },
        kind: "pillar",
      },
      {
        id: "o2",
        name: "Obstacle 2",
        rect: { x: 8200, z: 3000, width: 400, depth: 400 },
        kind: "pillar",
      },
      {
        id: "o3",
        name: "Obstacle 3",
        rect: { x: 3800, z: 6850, width: 1200, depth: 150 },
        kind: "door",
      },
    ],
    aisles: [
      {
        id: "a1",
        name: "Aisle 1",
        rect: { x: 2222, z: 2222, width: 3922, depth: 3600 },
        side: "crew",
      },
      {
        id: "a2",
        name: "Aisle 2",
        rect: { x: 1472, z: 472, width: 5422, depth: 1000 },
        side: "public",
      },
      {
        id: "a3",
        name: "Aisle 3",
        rect: { x: 472, z: 472, width: 1000, depth: 5350 },
        side: "public",
      },
      {
        id: "a4",
        name: "Aisle 4",
        rect: { x: 6894, z: 472, width: 1000, depth: 5350 },
        side: "public",
      },
      {
        id: "a5",
        name: "Aisle 5",
        rect: { x: 472, z: 5822, width: 7422, depth: 900 },
        side: "public",
      },
    ],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

function modelAt(
  number: number,
  label: string,
  centreMm: Point,
  widthMm: number,
  depthMm: number,
): SheetPlacement {
  const [x, z] = [lduFromMm(centreMm[0] - widthMm / 2), lduFromMm(centreMm[1] - depthMm / 2)];
  const [right, bottom] = [x + lduFromMm(widthMm), z + lduFromMm(depthMm)];
  return {
    number,
    name: label,
    label,
    parts: 1,
    segment: "model",
    top: 0,
    colours: [],
    rings: [
      [
        [x, z],
        [right, z],
        [right, bottom],
        [x, bottom],
      ],
    ],
    issue: null,
  };
}

const HALL_SHEET: PlanSheet = {
  ...sheetWith([
    modelAt(1, "2150-1 Train Station", [4200, 1850], 512, 256),
    modelAt(2, "10185-1 Green Grocer", [1850, 4950], 256, 256),
    modelAt(3, "my-track-module-fixed.ldr", [6525, 3150], 256, 640),
  ]),
  name: HALL.name,
  room: mmRectInWorld(HALL, { x: 0, z: 0, width: 9000, depth: 7000 }),
  tables: tableTops(HALL),
  obstacles: HALL.footprint.obstacles.map(({ name, rect, kind }) => ({
    name,
    rect: mmRectInWorld(HALL, rect),
    kind,
  })),
  aisles: HALL.footprint.aisles.map(({ name, rect, side }) => ({
    name,
    rect: mmRectInWorld(HALL, rect),
    side,
  })),
};

interface MeasuredText {
  readonly text: string;
  readonly box: Box;
}

function clashes(
  a: ReadonlyArray<MeasuredText>,
  b: ReadonlyArray<MeasuredText>,
  same: boolean,
): string[] {
  return a.flatMap((one, i) =>
    b
      .filter((other, j) => (!same || j > i) && boxesOverlap(one.box, other.box))
      .map((other) => `${one.text} / ${other.text}`),
  );
}

const MAIN_PLAN: SheetSelection = {
  name: "Main plan",
  content: "placements",
  area: ROOM_AREA,
  layers: MAIN_PLAN_LAYERS,
};

describe("the labels on a club hall's main plan at 1:100", () => {
  it("never overlap each other or a placement number, and name every table whole", () => {
    const [page] = composer.compose(
      HALL_SHEET,
      { kind: "fit", paper: "a4", orientation: "landscape" },
      MAIN_PLAN,
    ).pages;
    if (!page) throw new Error("a fitted sheet has a page");
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const drawn = walk(page.items);
    const boxed = (wanted: (item: DrawItem, roles: ReadonlyArray<string>) => boolean) =>
      drawn.flatMap(({ item, transform, roles }) => {
        const box = wanted(item, roles) ? bounds.boxOf(item, transform) : null;
        return box ? [{ text: item.kind === "text" ? item.text : item.role, box }] : [];
      });
    const labels = boxed(
      (item, roles) => item.kind === "text" && roles.includes("layer-dimensions"),
    );
    const numbers = boxed(
      (item, roles) => item.kind === "circle" && roles.includes("layer-numbers"),
    );

    expect({
      scale: titleLines(page).some((line) => line.includes("drawn at 1:100")),
      overlapping: clashes(labels, labels, true),
      onNumbers: clashes(labels, numbers, false),
      cut: labels.filter(({ text }) => text.includes("…")).map(({ text }) => text),
      named: HALL.footprint.tables.filter(({ name }) =>
        labels.some(({ text }) => text === name || text.startsWith(`${name} · `)),
      ).length,
    }).toEqual({
      scale: true,
      overlapping: [],
      onNumbers: [],
      cut: [],
      named: HALL.footprint.tables.length,
    });
  });
});

const MY_MODULE: SheetPlacement = {
  number: 1,
  name: "my-mils-straight.ldr",
  label: "my-mils-straight.ldr at stud 27, 25",
  parts: 29,
  segment: "model",
  top: 0,
  colours: [],
  rings: rectangle(540, 500, 1280, 640),
  issue: null,
};

const MY_STRAIGHT: SheetPlacement = {
  number: 2,
  name: "Train Track 9V Straight",
  label: "Train Track 9V Straight #1",
  parts: 1,
  segment: "track",
  top: 0,
  colours: [],
  rings: square(2000, 1400, 160),
  issue: null,
};

function straightAt(number: number, x: number, z: number): SheetPlacement {
  return { ...MY_STRAIGHT, number, rings: rectangle(x, z, 320, 160) };
}

function trestleSheet(widthMm: number, depthMm: number): PlanSheet {
  const region: PlanRegion = {
    ...REGION,
    footprint: {
      ...REGION.footprint,
      roomWidthMm: 4000,
      roomDepthMm: 4000,
      tables: [
        {
          id: "t1",
          name: "Yard",
          number: 1,
          rect: { x: 800, z: 800, width: widthMm, depth: depthMm },
          heightMm: 750,
        },
      ],
    },
  };
  const [table] = tableTops(region);
  if (!table) throw new Error("the region has a table");
  const { minX, minZ, maxX, maxZ } = table.surface;
  const plain = sheetWith([
    {
      ...MY_STRAIGHT,
      number: 1,
      name: "27 × 3811 Baseplate 32 x 32, Green · side by side",
      parts: 27,
      rings: rectangle(minX, minZ, maxX - minX, maxZ - minZ),
    },
    {
      ...MY_STRAIGHT,
      number: 2,
      name: "Track run, 46 pieces: 38 × Train Track 9V Straight, 5 × Train Track 9V Curved, 3 × Train Track 9V Switch Left",
      parts: 46,
      rings: rectangle(minX + 320, minZ + 320, 320, 160),
    },
  ]);
  return {
    ...plain,
    room: mmRectInWorld(region, { x: 0, z: 0, width: 4000, depth: 4000 }),
    tables: [table],
    verdict: {
      ...plain.verdict,
      notChecked: [
        "Aisle width (not checked for 1 table)",
        "Spacing between parallel tracks (not checked for 46 track pieces)",
      ],
    },
  };
}

const MY_COTTAGE: SheetPlacement = {
  number: 3,
  name: "my-cottage.ldr",
  label: "my-cottage.ldr at stud 200, 30",
  parts: 13,
  segment: "model",
  top: 0,
  colours: [],
  rings: square(4000, 600, 160),
  issue: null,
};

function selection(area: SheetSelection["area"]): SheetSelection {
  return { name: "Table setup sheets", content: "placements", area, layers: MAIN_PLAN_LAYERS };
}

function scaleOf(page: SheetPage): number {
  const scale = /drawn at 1:([\d,]+)/u.exec(titleLines(page).join(" "))?.[1] ?? "";
  return Number(scale.replaceAll(",", ""));
}

function roomWalls(page: SheetPage): string[] {
  return textsIn(page, "layer-dimensions").filter((text) => text.startsWith("room "));
}

function textSizes(paper: "a4" | "a3"): number[] {
  return composer
    .compose(SHEET, { kind: "fit", paper, orientation: "auto" }, WHOLE_PLAN_SELECTION)
    .pages.flatMap((page) =>
      walk(page.items).flatMap(({ item, roles }) =>
        item.kind === "text" && !roles.includes("legend-swatch") ? [item.style.sizeMm] : [],
      ),
    );
}

function keyTexts(pages: ReadonlyArray<SheetPage>): string[] {
  return pages.flatMap((page) => textsIn(page, "key"));
}

describe("table setup sheets", () => {
  it("give each table its own pages, cropped to the table, titled by it, keyed with only what stands on it, measured from the table's left and back edges, with each model named where its name fits", () => {
    const sheet = sheetWith([MY_MODULE, MY_STRAIGHT, MY_COTTAGE]);
    const pages = composer.compose(
      sheet,
      { kind: "fit", paper: "a4", orientation: "auto" },
      selection(EACH_TABLE_AREA),
    ).pages;
    const byTable = new Map<string, SheetPage[]>();
    let table = "";
    for (const page of pages) {
      const heading = titleLines(page)[0];
      if (heading !== undefined) table = heading;
      byTable.set(table, [...(byTable.get(table) ?? []), page]);
    }
    const front = byTable.get("Table 1 · Front") ?? [];
    const back = byTable.get("Table 2 · Back") ?? [];
    const [frontPage] = front;
    if (!frontPage) throw new Error("table 1 has a page");
    const [roomPage] = composer.compose(
      sheet,
      { kind: "fit", paper: "a4", orientation: "auto" },
      selection(ROOM_AREA),
    ).pages;
    if (!roomPage) throw new Error("the room has a page");
    const named = textsIn(frontPage, "layer-numbers").join(" ");

    expect({
      tables: [...byTable.keys()],
      frontKey: keyTexts(front).filter((text) =>
        ["my-mils-straight.ldr", "Train Track 9V Straight", "my-cottage.ldr"].includes(text),
      ),
      backKey: keyTexts(back).filter((text) =>
        ["my-mils-straight.ldr", "Train Track 9V Straight", "my-cottage.ldr"].includes(text),
      ),
      measured: [
        keyTexts(front).includes("2, 0 studs · 1.6, 0 cm"),
        keyTexts(back).includes("12.5, 5 studs · 10, 4 cm"),
      ],
      worldOrigin: keyTexts(pages).some((text) => text.includes("at stud")),
      namedOnThePlan: named.includes("my-mils-straight.ldr"),
      tableDrawnLarger: scaleOf(frontPage) < scaleOf(roomPage),
    }).toEqual({
      tables: ["Table 1 · Front", "Table 2 · Back"],
      frontKey: ["my-mils-straight.ldr", "Train Track 9V Straight"],
      backKey: ["my-cottage.ldr"],
      measured: [true, true],
      worldOrigin: false,
      namedOnThePlan: true,
      tableDrawnLarger: true,
    });
  });

  it("say on a table's own sheet that its stud count is of whole studs on the lattice, so two tables of one size clamped back to back off the stud grid read the same in cm and a stud apart in what they hold", () => {
    const backToBack: PlanRegion = {
      ...REGION,
      footprint: {
        ...REGION.footprint,
        roomWidthMm: 4000,
        roomDepthMm: 3000,
        tables: [
          {
            id: "t1",
            name: "Table 1",
            number: 1,
            rect: { x: 832, z: 832, width: 1829, depth: 762 },
            heightMm: 737,
          },
          {
            id: "t2",
            name: "Table 2",
            number: 2,
            rect: { x: 832, z: 1594, width: 1829, depth: 762 },
            heightMm: 737,
          },
        ],
      },
    };
    const sheet: PlanSheet = {
      ...sheetWith([]),
      room: at(0, 0, 4000, 3000),
      tables: tableTops(backToBack),
    };
    const titled = sheet.tables.map((table) => {
      const [page] = composer.compose(
        sheet,
        { kind: "fit", paper: "a3", orientation: "landscape" },
        selection({ kind: "table", tableId: table.id }),
      ).pages;
      if (!page) throw new Error(`${table.name} has a page`);
      return titleLines(page)[2];
    });

    expect(titled).toEqual([
      "182.9 × 76.2 cm · 228 × 95 studs on the lattice · 73.7 cm high · from the left wall 104 studs · 83.2 cm, from the back wall 104 studs · 83.2 cm",
      "182.9 × 76.2 cm · 228 × 94 studs on the lattice · 73.7 cm high · from the left wall 104 studs · 83.2 cm, from the back wall 199.3 studs · 159.4 cm",
    ]);
  });

  it("fit the tables to the page rather than the room, so tables in a corner of a hall print at a larger scale and the far walls aren't measured", () => {
    const hall: PlanSheet = {
      ...sheetWith([MY_MODULE]),
      room: at(0, 0, 12000, 8000),
    };
    const [tables] = composer.compose(
      hall,
      { kind: "fit", paper: "a3", orientation: "auto" },
      selection(TABLES_AREA),
    ).pages;
    const [room] = composer.compose(
      hall,
      { kind: "fit", paper: "a3", orientation: "auto" },
      selection(ROOM_AREA),
    ).pages;
    if (!tables || !room) throw new Error("both sheets have a page");

    expect({
      larger: scaleOf(tables) < scaleOf(room),
      tableWalls: roomWalls(tables),
      roomWalls: roomWalls(room).length,
    }).toEqual({ larger: true, tableWalls: [], roomWalls: 2 });
  });

  it("tile a table's own sheet over fewer pages than the room, labelling that table's part of each tile it reaches, never the other table, at A4's type size", () => {
    const sheet = sheetWith([MY_MODULE, MY_STRAIGHT, MY_COTTAGE]);
    const tiles = (area: SheetSelection["area"]) =>
      composer
        .compose(
          sheet,
          { kind: "tiled", paper: "a4", orientation: "portrait", denominator: 1, overlapMm: 10 },
          selection(area),
        )
        .pages.filter((page) => /^[A-Z]+\d+$/u.test(page.name));
    const front = tiles({ kind: "table", tableId: "t1" });
    const labels = front.map((page) =>
      walk(tileGroup(page).items).flatMap(({ item, roles }) =>
        item.kind === "text" && roles.includes("layer-dimensions") ? [item] : [],
      ),
    );

    const tilesNamingFront = labels.filter((tile) =>
      tile.some(({ text }) => text.startsWith("Front")),
    ).length;

    expect({
      fewerPages: front.length < tiles(ROOM_AREA).length,
      namedOnSeveralTiles: tilesNamingFront > 1,
      namingBack: labels.flat().some(({ text }) => text.startsWith("Back")),
      sizes: [...new Set(labels.flat().map(({ style }) => style.sizeMm.toFixed(6)))],
    }).toEqual({
      fewerPages: true,
      namedOnSeveralTiles: true,
      namingBack: false,
      sizes: [(3.5).toFixed(6)],
    });
  });

  it("never name a model in the spot a table's label takes with nothing on the table, at 1:5, and still label the table", () => {
    const front = tableTops(REGION)[0];
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const signalBox: SheetPlacement = {
      number: 1,
      name: "my-signal-box.ldr",
      label: "my-signal-box.ldr at stud 10, 52",
      parts: 40,
      segment: "model",
      top: 0,
      colours: [],
      rings: rectangle(surface.minX, surface.maxZ - 200, 500, 200),
      issue: null,
    };
    const drawings = container.get(PLAN_DRAWING);
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const textsAt1to5 = (placements: ReadonlyArray<SheetPlacement>) => {
      const sheet = sheetWith(placements);
      return walk(
        drawings
          .draw(sheet, 5, new Set(drawings.layersOf(sheet)))
          .layers.flatMap((layer) => layer.items),
      ).flatMap(({ item, transform, roles }) => {
        const box = item.kind === "text" ? bounds.boxOf(item, transform) : null;
        return box && item.kind === "text" ? [{ text: item.text, box, roles }] : [];
      });
    };
    const tableNames = (texts: ReturnType<typeof textsAt1to5>) =>
      texts.filter(
        ({ text, roles }) =>
          roles.includes("layer-dimensions") &&
          (text.startsWith("Front · ") || text.startsWith("from the left wall ")),
      );
    const bare = tableNames(textsAt1to5([]));
    const withModel = textsAt1to5([signalBox]);
    const modelNames = withModel.filter(({ text }) => text.endsWith(signalBox.name));

    expect({
      tableLabelled: tableNames(withModel).map(({ text }) => text),
      modelNameOverTable: clashes(modelNames, bare, false),
    }).toEqual({
      tableLabelled: bare.map(({ text }) => text),
      modelNameOverTable: [],
    });
  });

  it("name a model at the finer size where its name at body size would cover a table's label, rather than move the table's label off its spot, at 1:5", () => {
    const front = tableTops(REGION)[0];
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const relayBox: SheetPlacement = {
      number: 1,
      name: "my-signal-box.ldr",
      label: "my-signal-box.ldr at stud 10, 45",
      parts: 52,
      segment: "model",
      top: 0,
      colours: [],
      rings: rectangle(surface.minX, surface.maxZ - 300, 400, 300),
      issue: null,
    };
    const drawings = container.get(PLAN_DRAWING);
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const textsAt1to5 = (placements: ReadonlyArray<SheetPlacement>) => {
      const sheet = sheetWith(placements);
      return walk(
        drawings
          .draw(sheet, 5, new Set(drawings.layersOf(sheet)))
          .layers.flatMap((layer) => layer.items),
      ).flatMap(({ item, transform }) => {
        const box = item.kind === "text" ? bounds.boxOf(item, transform) : null;
        return box && item.kind === "text"
          ? [{ text: item.text, role: item.role, sizeMm: item.style.sizeMm, box }]
          : [];
      });
    };
    const tableLabel = (texts: ReturnType<typeof textsAt1to5>) =>
      texts
        .filter(({ text }) => text.startsWith("Front · ") || text.startsWith("from the left wall "))
        .map(({ text, box }) => ({ text, box }));
    const bare = tableLabel(textsAt1to5([]));
    const withModel = textsAt1to5([relayBox]);
    const name = withModel.filter(({ role }) => role === "name");

    expect({
      tableLabel: tableLabel(withModel),
      name: name.map(({ text, sizeMm }) => ({ text, sizeMm })),
      nameOverTable: clashes(name, bare, false),
    }).toEqual({
      tableLabel: bare,
      name: [
        { text: "1 ·", sizeMm: FINE_MM },
        { text: "my-signal-box.ldr", sizeMm: FINE_MM },
      ],
      nameOverTable: [],
    });
  });

  it("writes a table's label clear of laid track: along the table's far end when a line runs under its usual end, between the lines when one runs under each end, past the end curve inside a loop, and where it was when only the far end has track or nowhere on the table is clear, at 1:10", () => {
    const front = tableTops(REGION)[0];
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const line = (first: number, z: number): SheetPlacement[] =>
      Array.from({ length: 9 }, (_, piece) => ({
        ...MY_STRAIGHT,
        number: first + piece,
        rings: rectangle(surface.minX + piece * 320, z, 320, 160),
      }));
    const near = line(1, surface.maxZ - 160);
    const far = line(10, surface.minZ);
    const endCurve: SheetPlacement = {
      ...MY_STRAIGHT,
      number: 19,
      rings: rectangle(surface.minX, surface.minZ, 480, surface.maxZ - surface.minZ),
    };
    const yard = Array.from({ length: 10 }, (_, row) =>
      line(1, Math.min(surface.minZ + row * 160, surface.maxZ - 160)).map((piece) => ({
        ...piece,
        number: 1,
      })),
    ).flat();
    const drawings = container.get(PLAN_DRAWING);
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const labelAt1to10 = (placements: ReadonlyArray<SheetPlacement>) => {
      const sheet = sheetWith(placements);
      const drawn = walk(
        drawings
          .draw(sheet, 10, new Set(drawings.layersOf(sheet)))
          .layers.flatMap((layer) => layer.items),
      ).flatMap(({ item, transform, roles }) => {
        const box = bounds.boxOf(item, transform);
        return box ? [{ item, box, roles }] : [];
      });
      const track = drawn.filter(
        ({ item, roles }) => item.kind === "path" && roles.includes("layer-track"),
      );
      const label = drawn.flatMap(({ item, box, roles }) =>
        item.kind === "text" &&
        roles.includes("layer-dimensions") &&
        item.text.startsWith("Front · ")
          ? [{ text: item.text, box }]
          : [],
      );
      return {
        texts: label.map(({ text }) => text),
        top: Math.min(...label.map(({ box }) => box.y)).toFixed(3),
        bottom: Math.max(...label.map(({ box }) => box.y + box.height)).toFixed(3),
        left: Math.min(...label.map(({ box }) => box.x)),
        overTrack: label.some(({ box }) => track.some((piece) => boxesOverlap(box, piece.box))),
      };
    };
    const bare = labelAt1to10([]);
    const underUsualEnd = labelAt1to10(near);
    const underBothEnds = labelAt1to10([...near, ...far]);
    const insideALoop = labelAt1to10([...near, ...far, endCurve]);
    const underEveryRow = labelAt1to10(yard);
    const placed = ({ texts, top, bottom, overTrack }: typeof bare) => ({
      texts,
      top,
      bottom,
      overTrack,
    });

    expect({
      bare: { texts: bare.texts, overTrack: bare.overTrack },
      underUsualEnd: { texts: underUsualEnd.texts, overTrack: underUsualEnd.overTrack },
      underBothEnds: { texts: underBothEnds.texts, overTrack: underBothEnds.overTrack },
      farEndThenBetweenThenUsual:
        Number(underUsualEnd.top) < Number(underBothEnds.top) &&
        Number(underBothEnds.top) < Number(bare.top),
      insideALoop: {
        texts: insideALoop.texts,
        overTrack: insideALoop.overTrack,
        onTheRowBetweenTheLines: insideALoop.top === underBothEnds.top,
        pastTheEndCurve: insideALoop.left > underBothEnds.left,
      },
      underEveryRow: {
        texts: underEveryRow.texts,
        bottom: underEveryRow.bottom,
        overTrack: underEveryRow.overTrack,
      },
      underFarEnd: placed(labelAt1to10(far)),
    }).toEqual({
      bare: { texts: ["Front · 80 cm high · 154 × 75 studs on the lattice"], overTrack: false },
      underUsualEnd: { texts: bare.texts, overTrack: false },
      underBothEnds: { texts: bare.texts, overTrack: false },
      farEndThenBetweenThenUsual: true,
      insideALoop: {
        texts: bare.texts,
        overTrack: false,
        onTheRowBetweenTheLines: true,
        pastTheEndCurve: true,
      },
      underEveryRow: { texts: bare.texts, bottom: bare.bottom, overTrack: true },
      underFarEnd: placed(bare),
    });
  });

  it("writes a table's width on its other long side when track of the next table runs where it's usually written, and where it was with track on both sides, at 1:10", () => {
    const front = tableTops(REGION)[0];
    if (!front) throw new Error("the region has a front table");
    const { surface } = front;
    const line = (number: number, z: number): SheetPlacement[] =>
      Array.from({ length: 4 }, (_, piece) => ({
        ...MY_STRAIGHT,
        number,
        rings: rectangle(surface.minX + piece * 320, z, 320, 160),
      }));
    const behind = line(1, surface.minZ - 200);
    const inFront = line(2, surface.maxZ + 40);
    const drawings = container.get(PLAN_DRAWING);
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const widthAt1to10 = (placements: ReadonlyArray<SheetPlacement>) => {
      const sheet = sheetWith(placements);
      const drawn = walk(
        drawings
          .draw(sheet, 10, new Set(drawings.layersOf(sheet)))
          .layers.flatMap((layer) => layer.items),
      ).flatMap(({ item, transform, roles }) => {
        const box = bounds.boxOf(item, transform);
        return box ? [{ item, box, roles }] : [];
      });
      const track = drawn.filter(
        ({ item, roles }) => item.kind === "path" && roles.includes("layer-track"),
      );
      const widths = drawn.filter(
        ({ item, roles }) =>
          item.kind === "text" &&
          roles.includes("layer-dimensions") &&
          item.text === "154.3 studs · 123.4 cm",
      );
      return {
        written: widths.length,
        top: widths.map(({ box }) => box.y.toFixed(3)),
        overTrack: widths.some(({ box }) => track.some((piece) => boxesOverlap(box, piece.box))),
      };
    };
    const bare = widthAt1to10([]);
    const trackBehind = widthAt1to10(behind);

    expect({
      bare: { written: bare.written, overTrack: bare.overTrack },
      trackBehind: {
        written: trackBehind.written,
        overTrack: trackBehind.overTrack,
        onTheOtherSide: Number(trackBehind.top[0]) > Number(bare.top[0]),
      },
      trackOnBothSides: widthAt1to10([...behind, ...inFront]),
      trackInFront: widthAt1to10(inFront),
    }).toEqual({
      bare: { written: 1, overTrack: false },
      trackBehind: { written: 1, overTrack: false, onTheOtherSide: true },
      trackOnBothSides: { ...bare, overTrack: true },
      trackInFront: bare,
    });
  });

  it("set A3 type larger than A4 type, and no A4 text below 3.5 mm (10 pt)", () => {
    const a4 = textSizes("a4");
    const a3 = textSizes("a3");

    expect({
      a4Smallest: Math.min(...a4) >= 3.5,
      a3Larger: Math.min(...a3) > Math.min(...a4) && Math.max(...a3) > Math.max(...a4),
    }).toEqual({ a4Smallest: true, a3Larger: true });
  });
});

function inked(placements: ReadonlyArray<SheetPlacement>) {
  return composer
    .compose(sheetWith(placements), { kind: "whole" }, WHOLE_PLAN_SELECTION)
    .pages.flatMap((page) => walk(page.items))
    .flatMap(({ item }) =>
      item.kind === "path" && item.role === "colour" ? [item.paint.fill] : [],
    );
}

describe("models on printed sheets", () => {
  it("draws a car standing on a module's grass over the grass and under the module's own awning, whichever is listed first", () => {
    const [grass, carPaint, awning] = [0x237841, 0xf2cd37, 0xc91a09];
    const patch = (srgb: number, top: number, corner: number, side: number) => ({
      srgb,
      alpha: 255,
      top,
      rings: square(corner, corner, side),
    });
    const module: SheetPlacement = {
      ...COTTAGE,
      name: "my-module.ldr",
      top: 240,
      colours: [patch(grass, 8, 1000, 640), patch(awning, 120, 1200, 80)],
      rings: square(1000, 1000, 640),
    };
    const car: SheetPlacement = {
      ...COTTAGE,
      name: "my-car.ldr",
      top: 48,
      colours: [patch(carPaint, 48, 1240, 80)],
      rings: square(1240, 1240, 80),
    };
    const colours = [grass, carPaint, awning].map(
      (srgb) => modelColourPaint({ srgb, alpha: 255 }).fill,
    );
    expect({ moduleFirst: inked([module, car]), carFirst: inked([car, module]) }).toEqual({
      moduleFirst: colours,
      carFirst: colours,
    });
  });
});

describe("stud grid on printed sheets", () => {
  const yard: SheetPlacement = {
    ...MY_MODULE,
    colours: [{ srgb: 0x237841, alpha: 255, top: MY_MODULE.top, rings: MY_MODULE.rings }],
  };
  const offTable: SheetPlacement = {
    ...MY_COTTAGE,
    rings: square(6000, 2600, 640),
  };

  function gridOf(denominator: number) {
    const sheet = sheetWith([yard, offTable, MY_STRAIGHT]);
    const pages = composer.compose(
      sheet,
      denominator === 1
        ? { kind: "whole" }
        : { kind: "tiled", paper: "a3", orientation: "auto", denominator, overlapMm: 10 },
      WHOLE_PLAN_SELECTION,
    ).pages;
    const drawn = pages.flatMap((page) => walk(page.items));
    const lines = drawn.flatMap(({ item }) =>
      item.kind === "line" && item.role === "stud grid" ? [item] : [],
    );
    return { sheet, drawn, lines };
  }

  it("prints the stud lattice over every table and over a user's own model off the table, a line on each stud edge at 1:1 and heavier every 8 studs, under the track and over the model's colour", () => {
    const { sheet, drawn, lines } = gridOf(1);
    const upright = lines.filter((line) => line.from[0] === line.to[0]);
    const flat = lines.filter((line) => line.from[1] === line.to[1]);
    const yardBox = { minX: 540, maxX: 1820, minZ: 500, maxZ: 1140 };
    const acrossYard = upright.filter(
      (line) => line.from[0] > yardBox.minX && line.from[0] < yardBox.maxX,
    );
    const xs = [...new Set(acrossYard.map((line) => line.from[0]))].toSorted((a, b) => a - b);
    const heavy = new Set(
      acrossYard.filter((line) => line.paint.strokeMm > 0.2).map((line) => line.from[0]),
    );
    const offBox = { minX: 6000, maxX: 6640 };
    const colourAt = drawn.findIndex(({ item }) => item.kind === "path" && item.role === "colour");
    const gridAt = drawn.findIndex(({ item }) => item.kind === "line" && item.role === "stud grid");
    const trackAt = drawn.findIndex(
      ({ item }) => item.kind === "path" && item.role.startsWith("track"),
    );

    expect({
      studEdges: xs,
      heavyEveryEight: [...heavy].toSorted((a, b) => a - b),
      flatOnStudEdges: flat.every((line) => line.from[1] % STUD_LDU === 0),
      insideTablesOrModels: lines.every(
        (line) =>
          [...sheet.tables.map((table) => table.surface), yardBox].some(
            (area) =>
              Math.min(line.from[0], line.to[0]) >= area.minX &&
              Math.max(line.from[0], line.to[0]) <= area.maxX &&
              Math.min(line.from[1], line.to[1]) >= area.minZ &&
              Math.max(line.from[1], line.to[1]) <= area.maxZ,
          ) ||
          (Math.min(line.from[0], line.to[0]) >= offBox.minX &&
            Math.max(line.from[0], line.to[0]) <= offBox.maxX &&
            Math.min(line.from[1], line.to[1]) >= 2600 &&
            Math.max(line.from[1], line.to[1]) <= 3240),
      ),
      offTableGridded: upright.some(
        (line) => line.from[0] === 6020 && line.from[1] === 2600 && line.to[1] === 3240,
      ),
      overColourUnderTrack: colourAt >= 0 && colourAt < gridAt && gridAt < trackAt,
    }).toEqual({
      studEdges: Array.from({ length: 63 }, (_, i) => 540 + (i + 1) * STUD_LDU),
      heavyEveryEight: Array.from({ length: 8 }, (_, i) => 640 + i * 160),
      flatOnStudEdges: true,
      insideTablesOrModels: true,
      offTableGridded: true,
      overColourUnderTrack: true,
    });
  });

  it("keeps the grid over the roadway and under the track when the models layer is hidden", () => {
    const sheet: PlanSheet = {
      ...sheetWith([yard, MY_STRAIGHT]),
      roadway: [{ minX: 540, minZ: 500, maxX: 1820, maxZ: 1140 }],
    };
    const [page] = composer.compose(
      sheet,
      { kind: "whole" },
      {
        ...WHOLE_PLAN_SELECTION,
        layers: WHOLE_PLAN_SELECTION.layers.filter((layer) => layer !== "models"),
      },
    ).pages;
    const drawn = walk(page?.items ?? []).filter(({ roles }) =>
      roles.some((role) => role.startsWith("layer-")),
    );
    const lastRoadway = drawn.findLastIndex(({ item }) => item.role === "roadway");
    const firstGrid = drawn.findIndex(
      ({ item }) => item.kind === "line" && item.role === "stud grid",
    );
    const lastGrid = drawn.findLastIndex(
      ({ item }) => item.kind === "line" && item.role === "stud grid",
    );
    const firstTrack = drawn.findIndex(
      ({ item }) => item.kind === "path" && item.role.startsWith("track"),
    );

    expect({
      colourShown: drawn.some(({ item }) => item.kind === "path" && item.role === "colour"),
      overRoadwayUnderTrack: lastRoadway >= 0 && lastRoadway < firstGrid && lastGrid < firstTrack,
    }).toEqual({ colourShown: false, overRoadwayUnderTrack: true });
  });

  it("spaces the grid wider on smaller scales and leaves it off a sheet too small to read it", () => {
    const steps = [2, 5, 10, 20, 25, 50].map((denominator) => {
      const { lines } = gridOf(denominator);
      const xs = [
        ...new Set(
          lines
            .filter(
              (line) => line.from[0] === line.to[0] && line.from[0] > 540 && line.from[0] < 1820,
            )
            .map((line) => line.from[0]),
        ),
      ].toSorted((a, b) => a - b);
      return xs.length < 2 ? 0 : ((xs[1] ?? 0) - (xs[0] ?? 0)) / STUD_LDU;
    });

    expect(steps).toEqual([1, 2, 4, 8, 0, 0]);
  });
});

const TITLE_CLEARANCE_MM = 2;

describe("a title block that names the stud grid", () => {
  it("keeps the drawing, legend and key clear of the title block on fitted and tiled pages of every paper", () => {
    const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));
    const small: PlanSheet = {
      ...sheetWith([]),
      room: at(0, 0, 600, 300),
      tables: [{ ...(tableTops(REGION)[0] as TableTop), surface: at(50, 50, 500, 200) }],
    };
    const overlapping: string[] = [];
    for (const [name, sheet] of [
      ["room", sheetWith([MY_MODULE, MY_STRAIGHT])],
      ["small", small],
    ] as const) {
      for (const paper of ["a4", "letter", "a3"] as const) {
        for (const orientation of ["portrait", "landscape", "auto"] as const) {
          for (const layout of [
            { kind: "fit", paper, orientation },
            { kind: "tiled", paper, orientation, denominator: 1, overlapMm: 10 },
            { kind: "tiled", paper, orientation, denominator: 5, overlapMm: 10 },
          ] as const) {
            for (const page of composer.compose(sheet, layout, WHOLE_PLAN_SELECTION).pages) {
              const titled = page.items.find((item) => item.role === "title-block");
              if (titled?.kind !== "group") continue;
              const rules = walk(titled.items, titled.transform).flatMap(({ item, transform }) =>
                item.kind === "line" && item.role === "rule"
                  ? [onPage(item.from, transform)[1]]
                  : [],
              );
              const rule = Math.max(...rules);
              for (const item of page.items) {
                if (!["drawing", "legend", "key"].includes(item.role)) continue;
                const box = bounds.boxOf(item);
                if (box && box.y - rule < TITLE_CLEARANCE_MM) {
                  overlapping.push(`${name} ${paper} ${orientation} ${layout.kind} ${item.role}`);
                }
              }
            }
          }
        }
      }
    }

    expect(overlapping).toEqual([]);
  });
});
