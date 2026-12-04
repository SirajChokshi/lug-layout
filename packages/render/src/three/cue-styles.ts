import {
  CUE_FLUSH_SRGB,
  CUE_JOINED_SRGB,
  CUE_MISMATCH_SRGB,
  CUE_OPEN_SRGB,
  CUE_RAMP_SRGB,
} from "../design-tokens.ts";
import type { MarkerKind } from "../scene-backend.ts";

export type EdgeStroke = "solid" | "dashed" | "dotted" | "dash-dot" | "paired";

export interface StrokeRhythm {
  readonly periodLdu: number;
  readonly onLdu: number;
  readonly secondFromLdu: number;
  readonly secondToLdu: number;
}

export const STROKE_RHYTHM_FLOATS = 4;

export const MARKER_COLORS: Readonly<Record<MarkerKind, number>> = {
  joined: CUE_JOINED_SRGB,
  open: CUE_OPEN_SRGB,
  flush: CUE_FLUSH_SRGB,
  mismatch: CUE_MISMATCH_SRGB,
  ramp: CUE_RAMP_SRGB,
};

export const EDGE_STROKES: Readonly<Record<MarkerKind, EdgeStroke>> = {
  joined: "solid",
  open: "dashed",
  flush: "dash-dot",
  mismatch: "dotted",
  ramp: "paired",
};

const SOLID_PERIOD_LDU = 1;
const DASH_PERIOD_LDU = 40;
const DASH_ON_LDU = 24;
const DOT_PERIOD_LDU = 10;
const DOT_ON_LDU = 4;
const DASH_DOT_PERIOD_LDU = 48;
const DASH_DOT_DASH_LDU = 24;
const DASH_DOT_DOT_FROM_LDU = 32;
const DASH_DOT_DOT_TO_LDU = 36;
const PAIRED_PERIOD_LDU = 40;
const PAIRED_DASH_LDU = 10;
const PAIRED_SECOND_FROM_LDU = 16;
const PAIRED_SECOND_TO_LDU = 26;

function oneSegment(periodLdu: number, onLdu: number): StrokeRhythm {
  return { periodLdu, onLdu, secondFromLdu: periodLdu, secondToLdu: periodLdu };
}

export const STROKE_RHYTHMS: Readonly<Record<EdgeStroke, StrokeRhythm>> = {
  solid: oneSegment(SOLID_PERIOD_LDU, SOLID_PERIOD_LDU),
  dashed: oneSegment(DASH_PERIOD_LDU, DASH_ON_LDU),
  dotted: oneSegment(DOT_PERIOD_LDU, DOT_ON_LDU),
  "dash-dot": {
    periodLdu: DASH_DOT_PERIOD_LDU,
    onLdu: DASH_DOT_DASH_LDU,
    secondFromLdu: DASH_DOT_DOT_FROM_LDU,
    secondToLdu: DASH_DOT_DOT_TO_LDU,
  },
  paired: {
    periodLdu: PAIRED_PERIOD_LDU,
    onLdu: PAIRED_DASH_LDU,
    secondFromLdu: PAIRED_SECOND_FROM_LDU,
    secondToLdu: PAIRED_SECOND_TO_LDU,
  },
};

export function writeStrokeRhythm(into: Float32Array, at: number, rhythm: StrokeRhythm): void {
  into[at] = rhythm.periodLdu;
  into[at + 1] = rhythm.onLdu;
  into[at + 2] = rhythm.secondFromLdu;
  into[at + 3] = rhythm.secondToLdu;
}

export const STROKE_SHOWN_THRESHOLD = 0.5;
