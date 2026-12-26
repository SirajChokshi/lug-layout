import { mmRectInWorld, studsInside, type PlanRegion, type TableTop } from "@brr/domain";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { PlanSheet, SheetEvent } from "../plan/plan-sheet.ts";
import { PDF_SHEET_WRITER, SHEET_COMPOSER, SVG_SHEET_WRITER } from "../tokens.ts";
import { WHOLE_PLAN_SELECTION } from "./sheet-sets.ts";

const container = new Container();
container.load(
  ...mainThreadModules({
    bundleBaseUrl: "unused",
    disclaimer: "unused",
    startSimWorker: () => new MessageChannel().port1,
  }),
);
const composer = container.get(SHEET_COMPOSER);
const writer = container.get(SVG_SHEET_WRITER);
const pdfWriter = container.get(PDF_SHEET_WRITER);

const NO_EVENT: SheetEvent = {
  title: null,
  author: null,
  club: null,
  event: null,
  venue: null,
  startDate: null,
  endDate: null,
  comment: null,
};

function planSheetSvg(sheet: PlanSheet): string {
  const document = composer.compose(sheet, { kind: "whole" }, WHOLE_PLAN_SELECTION);
  const [page] = document.pages;
  if (!page || document.pages.length !== 1) throw new Error("a whole sheet is one page");
  return writer.pageSvg(page, { title: sheet.name });
}

const ORIGIN_X = -1280;
const ORIGIN_Z = 640;

const REGION: PlanRegion = {
  id: "plan-1",
  name: "Attic & loft <east>",
  originChunkX: ORIGIN_X / 640,
  originChunkZ: ORIGIN_Z / 640,
  footprint: {
    roomWidthMm: 2999,
    roomDepthMm: 1801,
    rooms: [],
    tables: [
      {
        id: "table-1",
        number: 1,
        name: "Door top",
        rect: { x: 89, z: 41, width: 1234, depth: 567 },
        heightMm: 733,
      },
    ],
    obstacles: [],
    aisles: [],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

function tableTop(): TableTop {
  const table = REGION.footprint.tables[0];
  if (!table) throw new Error("the region has a table");
  return {
    id: table.id,
    number: table.number,
    name: table.name,
    heightMm: table.heightMm,
    surface: mmRectInWorld(REGION, table.rect),
    studs: studsInside(REGION, table.rect),
  };
}

const SHEET: PlanSheet = {
  name: REGION.name,
  event: null,
  originX: ORIGIN_X,
  originZ: ORIGIN_Z,
  room: mmRectInWorld(REGION, { x: 0, z: 0, width: 2999, depth: 1801 }),
  rooms: [],
  tables: [tableTop()],
  obstacles: [],
  aisles: [],
  roadway: [],
  ramps: [],
  placements: [
    {
      number: 1,
      name: "my-cottage.ldr",
      label: "my-cottage.ldr at -1000, 900",
      parts: 13,
      segment: "model",
      top: 0,
      colours: [],
      rings: [
        [
          [-1060, 840],
          [-940, 840],
          [-940, 960],
          [-1060, 960],
        ],
      ],
      issue: null,
    },
    {
      number: 2,
      name: "Train Track 9V Curve #1",
      label: "Train Track 9V Curve #1",
      parts: 1,
      segment: "track",
      top: 0,
      colours: [],
      rings: [
        [
          [-700.1234567, 1000],
          [-560.5, 1012.25],
          [-610, 1100.0004],
        ],
      ],
      issue: { severity: "error", rules: ["open end"] },
    },
  ],
  notes: [],
  partsList: { placements: 2, vehicles: 0, parts: 14, lines: 3, uncounted: 1 },
  verdict: {
    buildable: false,
    issues: { errors: 1, warnings: 0 },
    unmeasured: 2,
    waitingChecks: 1,
    notChecked: ["Open and unjoined track ends (#47)"],
    unchecked: null,
    problems: [],
  },
  tableShortfalls: [],
  disclaimer: "Not affiliated with any brick maker.",
};

async function planSheetPdf(sheet: PlanSheet): Promise<string> {
  const document = composer.compose(sheet, { kind: "whole" }, WHOLE_PLAN_SELECTION);
  const file = await pdfWriter.write(document, "plan");
  return new TextDecoder("latin1").decode(file.bytes);
}

const OPEN_END = { severity: "error", rules: ["open end"] } as const;

function flagging(number: number): PlanSheet {
  return {
    ...SHEET,
    placements: SHEET.placements.map((placement) => ({
      ...placement,
      issue: placement.number === number ? OPEN_END : null,
    })),
  };
}

interface PaintedState {
  readonly op: string;
  readonly fill: string | null;
  readonly stroke: string | null;
  readonly dash: string | null;
}

const PDF_TOKEN = /\((?:\\.|[^\\)])*\)|\[[^\]]*\]|\/\S+|-?\d*\.?\d+|[A-Za-z*']+/gu;
const PDF_NUMBER = /^-?\d*\.?\d+$/u;
const FILLING = new Set(["f", "f*", "B", "B*", "b", "b*"]);
const STROKING = new Set(["S", "s", "B", "B*", "b", "b*"]);
const RED_WEIGHT = 0.2126;
const GREEN_WEIGHT = 0.7152;
const BLUE_WEIGHT = 0.0722;
const GREY_STEPS = 10;

function shade([r = 0, g = 0, b = 0]: ReadonlyArray<number>, inGrey: boolean): string {
  if (!inGrey) return `${r} ${g} ${b}`;
  const grey = RED_WEIGHT * r + GREEN_WEIGHT * g + BLUE_WEIGHT * b;
  return String(Math.round(grey * GREY_STEPS) / GREY_STEPS);
}

function paintedStates(pdf: string, inGrey: boolean): ReadonlyArray<PaintedState> {
  const states: PaintedState[] = [];
  for (const [, content = ""] of pdf.matchAll(/stream\n([^]*?)\nendstream/gu)) {
    let fill = shade([0, 0, 0], inGrey);
    let stroke = shade([0, 0, 0], inGrey);
    let dash = "[]";
    const saved: Array<readonly [string, string, string]> = [];
    let operands: string[] = [];
    for (const [token] of content.matchAll(PDF_TOKEN)) {
      if (
        PDF_NUMBER.test(token) ||
        token.startsWith("[") ||
        token.startsWith("(") ||
        token.startsWith("/")
      ) {
        operands.push(token);
        continue;
      }
      const numbers = operands.filter((operand) => PDF_NUMBER.test(operand)).map(Number);
      if (token === "rg") fill = shade(numbers.slice(-3), inGrey);
      else if (token === "RG") stroke = shade(numbers.slice(-3), inGrey);
      else if (token === "d") dash = operands.find((operand) => operand.startsWith("[")) ?? "[]";
      else if (token === "q") saved.push([fill, stroke, dash]);
      else if (token === "Q") [fill, stroke, dash] = saved.pop() ?? [fill, stroke, dash];
      else if (token === "Tj") states.push({ op: token, fill, stroke: null, dash: null });
      else if (FILLING.has(token) || STROKING.has(token)) {
        states.push({
          op: token,
          fill: FILLING.has(token) ? fill : null,
          stroke: STROKING.has(token) ? stroke : null,
          dash: STROKING.has(token) ? dash : null,
        });
      }
      operands = [];
    }
  }
  return states;
}

function same(a: PaintedState | undefined, b: PaintedState | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function texts(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map((match) =>
    (match[1] ?? "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&amp;", "&"),
  );
}

function attribute(element: string, name: string): string {
  const value = new RegExp(`\\s${name}="([^"]*)"`, "u").exec(element)?.[1];
  if (value === undefined) throw new Error(`${element} has no ${name}`);
  return value;
}

function eventLine(
  title: string | null,
  startDate: string | null,
  endDate: string | null,
): string | undefined {
  return texts(planSheetSvg({ ...SHEET, event: { ...NO_EVENT, title, startDate, endDate } }))[1];
}

describe("the whole plan sheet", () => {
  const svg = planSheetSvg(SHEET);

  it("draws at 1:1: the page is in millimetres, LDU geometry is scaled by 0.4, and the check bar is 8 studs = 64 mm", () => {
    const root = /<svg[^>]*>/u.exec(svg)?.[0] ?? "";
    const width = attribute(root, "width");
    const height = attribute(root, "height");
    const bar = /<g class="check-bar">[^]*?(<line[^>]*>)/u.exec(svg)?.[1] ?? "";
    const geometry = /<g class="layer-tables" transform="([^"]*)">/u.exec(svg)?.[1] ?? "";
    const table = /<rect class="table"[^>]*>/u.exec(svg)?.[0] ?? "";

    expect({
      viewBox: attribute(root, "viewBox"),
      barMm: Number(attribute(bar, "x2")) - Number(attribute(bar, "x1")),
      scale: /scale\(([^)]*)\)/u.exec(geometry)?.[1],
      tableMm: [Number(attribute(table, "width")) * 0.4, Number(attribute(table, "height")) * 0.4],
    }).toEqual({
      viewBox: `0 0 ${width.replace("mm", "")} ${height.replace("mm", "")}`,
      barMm: 64,
      scale: "0.4",
      tableMm: [1234, 567],
    });
    expect(width).toMatch(/^\d+(\.\d+)?mm$/u);
  });

  it("dimensions each table and the room in studs and cm, off the 8-stud grid too", () => {
    expect(texts(svg)).toEqual(
      expect.arrayContaining([
        "154.3 studs · 123.4 cm",
        "70.9 studs · 56.7 cm",
        "room 374.9 studs · 299.9 cm",
        "room 225.1 studs · 180.1 cm",
        "Door top · 73.3 cm high · 153 × 70 studs on the lattice",
      ]),
    );
  });

  it("draws a track piece by its own outline, relative to the plan origin, and a model by its footprint", () => {
    const paths = [...svg.matchAll(/<path class="([^"]*)" d="([^"]*)"\/>/gu)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(paths).toEqual([
      ["model", "M220 200L340 200L340 320L220 320Z"],
      ["track flagged", "M579.877 360L719.5 372.25L670 460Z"],
    ]);
  });

  it("puts the event's title and dates under the sheet's name: one day, days in one month, across months, across years, and either alone", () => {
    expect([
      eventLine("Spring Train Show", "2027-03-14", null),
      eventLine("Spring Train Show", "2027-03-14", "2027-03-15"),
      eventLine("Spring Train Show", "2027-04-30", "2027-05-02"),
      eventLine("Spring Train Show", "2026-12-31", "2027-01-02"),
      eventLine("Spring Train Show", null, null),
      eventLine(null, "2027-03-14", "2027-03-14"),
    ]).toEqual([
      "Spring Train Show · 14 March 2027",
      "Spring Train Show · 14–15 March 2027",
      "Spring Train Show · 30 April – 2 May 2027",
      "Spring Train Show · 31 December 2026 – 2 January 2027",
      "Spring Train Show",
      "14 March 2027",
    ]);
  });

  it("numbers every placement on the plan and lists it in the key with its parts, totals them, and draws a legend of what the sheet shows", () => {
    const all = texts(svg);
    const key = all.slice(all.indexOf("Key: numbers on the plan, by table"));
    const legend = [...svg.matchAll(/<text class="legend"[^>]*>([^<]*)<\/text>/gu)].map(
      (match) => match[1],
    );
    expect(legend).toEqual([
      "Room walls",
      "Table top",
      "Model footprint",
      "Track piece outline",
      "Dimension in studs and cm",
      "Placement number (see key)",
      "Placement with a plan error (see key)",
    ]);
    expect(key.slice(0, 13)).toEqual([
      "Key: numbers on the plan, by table",
      "No.",
      "Parts",
      "Placement",
      "Table 1 · Door top",
      "1",
      "13",
      "my-cottage.ldr",
      "2",
      "1",
      "Train Track 9V Curve #1 · error: open end",
      "14",
      "Total: 2 placements",
    ]);
    expect(all).not.toContain("my-cottage.ldr at -1000, 900");
    expect(all).toEqual(
      expect.arrayContaining(["1", "2", "Attic & loft <east>", SHEET.disclaimer]),
    );
  });

  it("tells a placement with a plan issue from an ordinary one in greyscale, not by colour alone: its outline is dashed and its number is a filled circle with a white numeral", async () => {
    const [modelFlagged, trackFlagged] = await Promise.all([
      planSheetPdf(flagging(1)),
      planSheetPdf(flagging(2)),
    ]);
    const colour = [paintedStates(modelFlagged, false), paintedStates(trackFlagged, false)];
    const grey = [paintedStates(modelFlagged, true), paintedStates(trackFlagged, true)];
    const toldApart = (colour[0] ?? []).flatMap((state, i) =>
      same(state, colour[1]?.[i]) ? [] : [i],
    );
    const lostInGrey = toldApart.filter((i) => same(grey[0]?.[i], grey[1]?.[i]));

    expect({
      aligned: colour[0]?.length === colour[1]?.length,
      toldApart: toldApart.length > 0,
      lostInGrey: lostInGrey.map((i) => [colour[0]?.[i], colour[1]?.[i]]),
    }).toEqual({ aligned: true, toldApart: true, lostInGrey: [] });
  });

  it("never writes a non-finite number: a placement with no finite footprint is listed, not drawn", () => {
    const degenerate = planSheetSvg({
      ...SHEET,
      placements: [
        {
          number: 1,
          name: "a stored model at an unreadable pose",
          label: "a stored model at an unreadable pose",
          parts: 4,
          segment: "model",
          top: 0,
          colours: [],
          rings: [
            [
              [Number.NaN, 0],
              [Number.POSITIVE_INFINITY, 0],
              [0, Number.NEGATIVE_INFINITY],
            ],
          ],
          issue: null,
        },
      ],
    });
    expect({
      nonFinite: /NaN|Infinity/u.test(degenerate),
      paths: degenerate.includes("<path"),
      listed: texts(degenerate).includes(
        "a stored model at an unreadable pose · not drawn: no finite footprint",
      ),
    }).toEqual({ nonFinite: false, paths: false, listed: true });
  });

  it("states the verdict and the parts list it's given, and lists the plan's issues and the checks not made yet after the key", () => {
    const all = texts(
      planSheetSvg({
        ...SHEET,
        verdict: {
          ...SHEET.verdict,
          problems: [
            { severity: "warning", message: "2 parts have no BrickLink id.", placements: [] },
            {
              severity: "error",
              message: "Open end at (40 mm, 96 mm) on the curve",
              placements: SHEET.placements.slice(1),
            },
          ],
        },
      }),
    );
    const buildable = texts(
      planSheetSvg({
        ...SHEET,
        verdict: {
          ...SHEET.verdict,
          buildable: true,
          issues: { errors: 0, warnings: 0 },
          waitingChecks: 0,
        },
      }),
    );
    const unchecked = texts(
      planSheetSvg({
        ...SHEET,
        partsList: null,
        verdict: { ...SHEET.verdict, unchecked: "a box can't be read" },
      }),
    );
    const onePart = texts(
      planSheetSvg({
        ...SHEET,
        partsList: { parts: 1, lines: 1, placements: 1, vehicles: 0, uncounted: 0 },
      }),
    );
    expect(onePart).toContain("Parts list: 1 part in 1 part and colour line, from 1 placement");
    expect({
      verdict: all.find((line) => line.includes("not made yet")),
      partsList: all.find((line) => line.startsWith("Parts list")),
      afterTheKey: all.indexOf("Plan issues") > all.indexOf("Total: 2 placements"),
      problems: all
        .slice(all.indexOf("Plan issues") + 1, all.indexOf("Not checked yet"))
        .join(" ")
        .replaceAll(/\s+/gu, " "),
      notChecked: all.slice(all.indexOf("Not checked yet"), all.indexOf("Not checked yet") + 2),
      buildable:
        buildable.includes("Buildable as planned") &&
        buildable.includes("Not checked yet") &&
        !buildable.includes("Plan issues"),
      unchecked: unchecked.filter((line) => /^(Plan rules|Parts list)/u.test(line)),
    }).toEqual({
      verdict: "1 error · 2 placements not measured yet · 1 check not made yet",
      partsList:
        "Parts list: 14 parts in 3 part and colour lines, from 2 placements, and 1 item it can't count",
      afterTheKey: true,
      problems:
        "· Error: Open end at (40 mm, 96 mm) on the curve · Warning: 2 parts have no BrickLink id.",
      notChecked: ["Not checked yet", "· Open and unjoined track ends (#47)"],
      buildable: true,
      unchecked: [
        "Plan rules couldn't be checked: a box can't be read",
        "Parts list: not counted while the plan rules can't be checked",
      ],
    });
  });
});
