import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  ACCENT_SRGB,
  CUE_END_GAP_SRGB,
  CUE_END_JOINABLE_SRGB,
  CUE_END_OPEN_SRGB,
  CUE_END_TARGET_SRGB,
  CUE_FITS_SRGB,
  CUE_FLUSH_SRGB,
  CUE_HOVER_SRGB,
  CUE_INK_SRGB,
  CUE_JOINED_SRGB,
  CUE_MISMATCH_SRGB,
  CUE_OPEN_SRGB,
  CUE_RAMP_SRGB,
  CUE_REFUSED_SRGB,
  CUE_SELECTION_HALO_SRGB,
  CUE_SELECTION_SRGB,
  CUE_WARNS_SRGB,
  PLAN_GROUND_SRGB,
  PLAN_TABLE_RIM_SRGB,
  DISPLAY_SKIRT_SLATE_SRGB,
  DISPLAY_SKIRT_BLACK_SRGB,
  DISPLAY_SKIRT_NAVY_SRGB,
  DISPLAY_SKIRT_RED_SRGB,
  DISPLAY_SKIRT_GREEN_SRGB,
  DISPLAY_SKIRT_CREAM_SRGB,
  DISPLAY_OUTSIDE_ROOM_SRGB,
  DISPLAY_ROOM_BACKDROP_SRGB,
  VERSION_ADDED_SRGB,
  VERSION_MOVED_SRGB,
  VERSION_REMOVED_SRGB,
} from "./design-tokens.ts";

const TOKENS_CSS = new URL("../../ui/src/tokens.css", import.meta.url);
const HEX_RADIX = 16;
const DECLARATION = /^\s*(--[\w-]+):\s*([^;]+);/gmu;
const REFERENCE = /^var\((--[\w-]+)\)$/u;
const HEX_COLOR = /^#([0-9a-f]{6})$/iu;

const DRAWN_AS: ReadonlyArray<readonly [string, number]> = [
  ["--accent", ACCENT_SRGB],
  ["--cue-joined", CUE_JOINED_SRGB],
  ["--cue-open", CUE_OPEN_SRGB],
  ["--cue-mismatch", CUE_MISMATCH_SRGB],
  ["--cue-flush", CUE_FLUSH_SRGB],
  ["--cue-ramp", CUE_RAMP_SRGB],
  ["--cue-end-open", CUE_END_OPEN_SRGB],
  ["--cue-end-target", CUE_END_TARGET_SRGB],
  ["--cue-end-gap", CUE_END_GAP_SRGB],
  ["--cue-end-joinable", CUE_END_JOINABLE_SRGB],
  ["--cue-selection", CUE_SELECTION_SRGB],
  ["--cue-selection-halo", CUE_SELECTION_HALO_SRGB],
  ["--cue-hover", CUE_HOVER_SRGB],
  ["--cue-ink", CUE_INK_SRGB],
  ["--version-added", VERSION_ADDED_SRGB],
  ["--version-removed", VERSION_REMOVED_SRGB],
  ["--version-moved", VERSION_MOVED_SRGB],
  ["--cue-fits", CUE_FITS_SRGB],
  ["--cue-refused", CUE_REFUSED_SRGB],
  ["--cue-warns", CUE_WARNS_SRGB],
  ["--plan-ground", PLAN_GROUND_SRGB],
  ["--plan-table-rim", PLAN_TABLE_RIM_SRGB],
  ["--display-skirt-slate", DISPLAY_SKIRT_SLATE_SRGB],
  ["--display-skirt-black", DISPLAY_SKIRT_BLACK_SRGB],
  ["--display-skirt-navy", DISPLAY_SKIRT_NAVY_SRGB],
  ["--display-skirt-red", DISPLAY_SKIRT_RED_SRGB],
  ["--display-skirt-green", DISPLAY_SKIRT_GREEN_SRGB],
  ["--display-skirt-cream", DISPLAY_SKIRT_CREAM_SRGB],
  ["--display-outside-room", DISPLAY_OUTSIDE_ROOM_SRGB],
  ["--display-room-backdrop", DISPLAY_ROOM_BACKDROP_SRGB],
];

function resolved(declarations: ReadonlyMap<string, string>, token: string): number {
  const value = declarations.get(token);
  if (value === undefined) throw new Error(`tokens.css has no ${token}`);
  const reference = REFERENCE.exec(value)?.[1];
  if (reference !== undefined) return resolved(declarations, reference);
  const hex = HEX_COLOR.exec(value)?.[1];
  if (hex === undefined) throw new Error(`${token} is ${value}, not a hex colour`);
  return Number.parseInt(hex, HEX_RADIX);
}

describe("the render side's design tokens", () => {
  it("draws the accent and every canvas cue in the colour tokens.css gives it, so the key beside the table matches what's drawn on it", async () => {
    const css = await readFile(TOKENS_CSS, "utf8");
    const declarations = new Map(
      [...css.matchAll(DECLARATION)].map(([, name = "", value = ""]) => [name, value.trim()]),
    );
    expect(DRAWN_AS.map(([token, srgb]) => [token, srgb.toString(HEX_RADIX)])).toEqual(
      DRAWN_AS.map(([token]) => [token, resolved(declarations, token).toString(HEX_RADIX)]),
    );
  });
});
