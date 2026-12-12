import type { Box, DrawItem, Paint, Point } from "./draw-list.ts";
import { NOTE_PAINT, type SheetLayerId } from "./plan-drawing.ts";
import type { LegendEntry } from "./sheet-blocks.ts";
import { isMarker } from "@brr/domain";
import { lduFromMm } from "@brr/math";
import { AISLE_SIDES, OBSTACLE_KINDS, type AisleSide, type ObstacleKind } from "@brr/schema/world";
import { cmText } from "../edit/size-labels.ts";
import type { PlanSheet } from "../plan/plan-sheet.ts";
import type { SheetColour } from "./glyph-colours.ts";
import {
  AISLE_PAINTS,
  modelColourPaint,
  OBSTACLE_PAINTS,
  PAINTS,
  PAPER,
  textStyle,
} from "./sheet-paints.ts";
import type { TableHeights } from "./table-heights.ts";

export type LegendExtra = "error" | "warning" | "tile" | "registration" | "seam";

const REGISTRATION_RING = 0.6;
const SWATCH_DIGIT = 0.6;
const SWATCH_DIGIT_DROP = 0.225;

function swatchRect(paint: Paint, role = "swatch"): (box: Box) => DrawItem[] {
  return (box) => [{ kind: "rect", role, paint, box }];
}

function numberMark(center: Point, radius: number, paint: Paint, flagged: boolean): DrawItem[] {
  const size = 2 * radius;
  const numeral = textStyle(size * SWATCH_DIGIT, { anchor: "middle", bold: true });
  return [
    { kind: "circle", role: "swatch", paint, center, radius },
    {
      kind: "text",
      role: "swatch",
      style: flagged ? { ...numeral, color: PAPER } : numeral,
      at: [center[0], center[1] + size * SWATCH_DIGIT_DROP],
      text: "1",
      turn: "none",
    },
  ];
}

function middleLine(box: Box, paint: Paint): DrawItem {
  const y = box.y + box.height / 2;
  return { kind: "line", role: "swatch", paint, from: [box.x, y], to: [box.x + box.width, y] };
}

export function registrationMark(center: Point, halfMm: number, role = "registration"): DrawItem[] {
  const [x, y] = center;
  return [
    {
      kind: "circle",
      role,
      paint: PAINTS.registration,
      center,
      radius: halfMm * REGISTRATION_RING,
    },
    {
      kind: "line",
      role,
      paint: PAINTS.registration,
      from: [x - halfMm, y],
      to: [x + halfMm, y],
    },
    {
      kind: "line",
      role,
      paint: PAINTS.registration,
      from: [x, y - halfMm],
      to: [x, y + halfMm],
    },
  ];
}

const OBSTACLE_LABELS = {
  pillar: "Pillar (keep clear)",
  door: "Door (keep clear)",
  power: "Power point (marker)",
} as const satisfies Record<ObstacleKind, string>;

const AISLE_LABELS = {
  public: "Public aisle",
  crew: "Crew aisle (reach)",
} as const satisfies Record<AisleSide, string>;

function obstacleEntry(kind: ObstacleKind): LegendEntry {
  return {
    label: OBSTACLE_LABELS[kind],
    swatch: (box) => [
      { kind: "rect", role: "swatch", paint: OBSTACLE_PAINTS[kind], box },
      ...(isMarker({ kind }) ? [] : hatchLines(box)),
    ],
  };
}

function hatchLines(box: Box): DrawItem[] {
  return [
    {
      kind: "line",
      role: "swatch",
      paint: PAINTS.hatch,
      from: [box.x + box.height, box.y],
      to: [box.x, box.y + box.height],
    },
    {
      kind: "line",
      role: "swatch",
      paint: PAINTS.hatch,
      from: [box.x + box.width, box.y],
      to: [box.x + box.width - box.height, box.y + box.height],
    },
  ];
}

type VenueLayer = "obstacles" | "aisles";

const LAYER_ENTRIES: Readonly<Record<Exclude<SheetLayerId, VenueLayer>, LegendEntry>> = {
  room: { label: "Room walls", swatch: swatchRect(PAINTS.room) },
  tables: { label: "Table top", swatch: swatchRect(PAINTS.table) },
  roadway: { label: "Roadway (road surface)", swatch: swatchRect(PAINTS.roadway) },
  models: { label: "Model footprint", swatch: swatchRect(PAINTS.model) },
  track: { label: "Track piece outline", swatch: swatchRect(PAINTS.track) },
  ramps: { label: "Suggested ramp, not counted", swatch: swatchRect(PAINTS.ramp) },
  notes: { label: "Zone, label or ruler", swatch: swatchRect(NOTE_PAINT) },
  dimensions: {
    label: "Dimension in studs and cm",
    swatch: (box) => [
      middleLine(box, PAINTS.dimension),
      {
        kind: "line",
        role: "swatch",
        paint: PAINTS.dimension,
        from: [box.x, box.y],
        to: [box.x, box.y + box.height],
      },
      {
        kind: "line",
        role: "swatch",
        paint: PAINTS.dimension,
        from: [box.x + box.width, box.y],
        to: [box.x + box.width, box.y + box.height],
      },
    ],
  },
  "table-numbers": {
    label: "Table number (see schedule)",
    swatch: (box) => {
      const center: Point = [box.x + box.height / 2, box.y + box.height / 2];
      return [
        {
          kind: "circle",
          role: "swatch",
          paint: PAINTS.tableNumber,
          center,
          radius: box.height / 2,
        },
        {
          kind: "text",
          role: "swatch",
          style: textStyle(box.height * SWATCH_DIGIT, { anchor: "middle", bold: true }),
          at: [center[0], center[1] + box.height * SWATCH_DIGIT_DROP],
          text: "1",
          turn: "none",
        },
      ];
    },
  },
  numbers: {
    label: "Placement number (see key)",
    swatch: (box) =>
      numberMark(
        [box.x + box.height / 2, box.y + box.height / 2],
        box.height / 2,
        PAINTS.number,
        false,
      ),
  },
};

const EXTRA_ENTRIES: Readonly<Record<LegendExtra, LegendEntry>> = {
  error: {
    label: "Placement with a plan error (see key)",
    swatch: (box) => [
      ...swatchRect(PAINTS.modelFlagged)(box),
      ...numberMark(
        [box.x + box.width - box.height / 2, box.y + box.height / 2],
        box.height / 2,
        PAINTS.numberFlagged,
        true,
      ),
    ],
  },
  warning: {
    label: "Placement with a plan warning (see key)",
    swatch: (box) => [
      ...swatchRect(PAINTS.modelWarned)(box),
      ...numberMark(
        [box.x + box.width - box.height / 2, box.y + box.height / 2],
        box.height / 2,
        PAINTS.numberWarned,
        false,
      ),
    ],
  },
  tile: { label: "Tile page, by column and row", swatch: swatchRect(PAINTS.tileCell) },
  registration: {
    label: "Registration mark: align pages",
    swatch: (box) =>
      registrationMark([box.x + box.width / 2, box.y + box.height / 2], box.height / 2, "swatch"),
  },
  seam: { label: "Seam: trim one page along it", swatch: (box) => [middleLine(box, PAINTS.seam)] },
};

export function heightEntries(heights: TableHeights): ReadonlyArray<LegendEntry> {
  return heights.heightsMm.map((heightMm) => ({
    label: `Table, ${cmText(lduFromMm(heightMm))} cm high`,
    swatch: swatchRect(heights.paintOf(heightMm)),
  }));
}

function commonestModelColour(sheet: PlanSheet): SheetColour | null {
  const areas = new Map<string, { colour: SheetColour; area: number }>();
  for (const placement of sheet.placements) {
    for (const patch of placement.colours) {
      const key = `${patch.srgb}:${patch.alpha}`;
      const entry = areas.get(key) ?? { colour: patch, area: 0 };
      for (const ring of patch.rings) {
        const [first, , third] = ring;
        if (first && third) entry.area += Math.abs((third[0] - first[0]) * (third[1] - first[1]));
      }
      areas.set(key, entry);
    }
  }
  let commonest: { colour: SheetColour; area: number } | null = null;
  for (const entry of areas.values()) {
    if (commonest === null || entry.area > commonest.area) commonest = entry;
  }
  return commonest?.colour ?? null;
}

function modelEntry(sheet: PlanSheet): LegendEntry {
  const colour = commonestModelColour(sheet);
  if (colour === null) return LAYER_ENTRIES.models;
  return {
    label: "Model in its own colours, lightened",
    swatch: (box) => [
      { kind: "rect", role: "swatch", paint: modelColourPaint(colour), box },
      { kind: "rect", role: "swatch", paint: PAINTS.model, box },
    ],
  };
}

function layerEntries(layer: SheetLayerId, sheet: PlanSheet): ReadonlyArray<LegendEntry> {
  switch (layer) {
    case "models":
      return [modelEntry(sheet)];
    case "obstacles":
      return OBSTACLE_KINDS.filter((kind) => sheet.obstacles.some((o) => o.kind === kind)).map(
        obstacleEntry,
      );
    case "aisles":
      return AISLE_SIDES.filter((side) => sheet.aisles.some((a) => a.side === side)).map(
        (side) => ({ label: AISLE_LABELS[side], swatch: swatchRect(AISLE_PAINTS[side]) }),
      );
    default:
      return [LAYER_ENTRIES[layer]];
  }
}

export function legendEntries(
  sheet: PlanSheet,
  layers: ReadonlyArray<SheetLayerId>,
  extras: ReadonlyArray<LegendExtra>,
): ReadonlyArray<LegendEntry> {
  return [
    ...layers.flatMap((layer) => layerEntries(layer, sheet)),
    ...extras.map((extra) => EXTRA_ENTRIES[extra]),
  ];
}
