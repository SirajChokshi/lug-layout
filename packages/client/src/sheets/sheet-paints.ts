import type { AisleSide, ObstacleKind } from "@brr/schema/world";
import { rgb, type Paint, type Rgb, type TextAnchor, type TextStyle } from "./draw-list.ts";
import type { SheetColour } from "./glyph-colours.ts";

const INK = rgb("#1b1f23");
export const PAPER = rgb("#ffffff");
const TABLE_EDGE = rgb("#8a6d3b");
const ISSUE = rgb("#c62828");
const ISSUE_DASH_MM = [1.6, 0.8];
const WARNING = rgb("#b45309");
const WARNING_DOT_MM = [0.4, 0.7];
const MODEL_COLOUR_STRENGTH = 0.5;
const OPAQUE_ALPHA = 255;
const BYTE = 0xff;
const RED_SHIFT = 16;
const GREEN_SHIFT = 8;

function outline(stroke: Rgb, strokeMm: number, dashMm: ReadonlyArray<number> = []): Paint {
  return { fill: null, fillOpacity: 1, stroke, strokeMm, dashMm };
}

function filled(
  fill: Rgb,
  stroke: Rgb | null = null,
  strokeMm = 0,
  fillOpacity = 1,
  dashMm: ReadonlyArray<number> = [],
): Paint {
  return { fill, fillOpacity, stroke, strokeMm, dashMm };
}

export const OBSTACLE_PAINTS = {
  pillar: outline(rgb("#666666"), 0.4),
  door: outline(rgb("#8a4b2a"), 0.4),
  power: filled(INK),
} as const satisfies Record<ObstacleKind, Paint>;

export const AISLE_PAINTS = {
  public: filled(rgb("#dce9f6"), rgb("#2e6da4"), 0.4, 1, [2, 1.2]),
  crew: filled(rgb("#dcefdc"), rgb("#2e7d32"), 0.4),
} as const satisfies Record<AisleSide, Paint>;

export const PAINTS = {
  page: filled(PAPER),
  room: outline(rgb("#444444"), 0.5),
  table: filled(rgb("#ead9bd"), TABLE_EDGE, 0.5),
  hatch: outline(rgb("#999999"), 0.6),
  studGrid: outline(rgb("#6d7480"), 0.12),
  studGridMajor: outline(rgb("#3f4652"), 0.28),
  roadway: filled(rgb("#9aa3a8")),
  model: outline(rgb("#1b4f72"), 0.5),
  modelFlagged: outline(ISSUE, 0.8, ISSUE_DASH_MM),
  modelWarned: outline(WARNING, 0.8, WARNING_DOT_MM),
  track: filled(rgb("#4a4a4a"), rgb("#111111"), 0.2, 0.85),
  trackFlagged: filled(rgb("#4a4a4a"), ISSUE, 0.8, 0.85, ISSUE_DASH_MM),
  trackWarned: filled(rgb("#4a4a4a"), WARNING, 0.8, 0.85, WARNING_DOT_MM),
  ramp: outline(rgb("#6b4f1d"), 0.4, [1.6, 1.2]),
  dimension: outline(rgb("#444444"), 0.25),
  rule: outline(rgb("#444444"), 0.25),
  number: filled(PAPER, rgb("#1b4f72"), 0.4),
  numberFlagged: filled(ISSUE, ISSUE, 0.6),
  numberWarned: filled(PAPER, WARNING, 0.8, 1, WARNING_DOT_MM),
  leader: outline(rgb("#1b4f72"), 0.25),
  leaderFlagged: outline(ISSUE, 0.25),
  leaderWarned: outline(WARNING, 0.25),
  tableNumber: filled(PAPER, TABLE_EDGE, 0.6),
  tableNumberLeader: outline(TABLE_EDGE, 0.25),
  frame: outline(rgb("#9e9e9e"), 0.2),
  seam: outline(rgb("#616161"), 0.2, [2, 1.5]),
  registration: outline(rgb("#000000"), 0.15),
  tileCell: outline(rgb("#1565c0"), 0.3, [1.5, 1]),
} as const satisfies Record<string, Paint>;

function towardPaper(channel: number, paper: number, strength: number): number {
  return Math.round(paper + (channel - paper) * strength);
}

export function modelColourPaint(colour: SheetColour): Paint {
  const strength = (MODEL_COLOUR_STRENGTH * colour.alpha) / OPAQUE_ALPHA;
  return filled({
    r: towardPaper((colour.srgb >> RED_SHIFT) & BYTE, PAPER.r, strength),
    g: towardPaper((colour.srgb >> GREEN_SHIFT) & BYTE, PAPER.g, strength),
    b: towardPaper(colour.srgb & BYTE, PAPER.b, strength),
  });
}

export const HALO_MM = 0.8;
export const TITLE_MM = 8;
export const TEXT_MM = 4;
export const SMALL_MM = 3;
export const FINE_MM = 2.5;

export function textStyle(
  sizeMm: number,
  options: { readonly bold?: boolean; readonly anchor?: TextAnchor; readonly halo?: boolean } = {},
): TextStyle {
  return {
    sizeMm,
    bold: options.bold ?? false,
    color: INK,
    anchor: options.anchor ?? "start",
    halo: options.halo ?? false,
  };
}
