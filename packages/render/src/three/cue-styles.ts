import { CUE_JOINED_SRGB, CUE_MISMATCH_SRGB, CUE_OPEN_SRGB } from "../design-tokens.ts";
import type { MarkerKind } from "../scene-backend.ts";

export type EdgeStroke = "solid" | "dashed" | "dotted";

export interface StrokeRhythm {
  readonly periodLdu: number;
  readonly onLdu: number;
}

export const MARKER_COLORS: Readonly<Record<MarkerKind, number>> = {
  joined: CUE_JOINED_SRGB,
  open: CUE_OPEN_SRGB,
  mismatch: CUE_MISMATCH_SRGB,
};

export const EDGE_STROKES: Readonly<Record<MarkerKind, EdgeStroke>> = {
  joined: "solid",
  open: "dashed",
  mismatch: "dotted",
};

const SOLID_PERIOD_LDU = 1;
const DASH_PERIOD_LDU = 40;
const DASH_ON_LDU = 24;
const DOT_PERIOD_LDU = 10;
const DOT_ON_LDU = 4;

export const STROKE_RHYTHMS: Readonly<Record<EdgeStroke, StrokeRhythm>> = {
  solid: { periodLdu: SOLID_PERIOD_LDU, onLdu: SOLID_PERIOD_LDU },
  dashed: { periodLdu: DASH_PERIOD_LDU, onLdu: DASH_ON_LDU },
  dotted: { periodLdu: DOT_PERIOD_LDU, onLdu: DOT_ON_LDU },
};

export const STROKE_SHOWN_THRESHOLD = 0.5;
