export const PLAN_TABLE_RIM_SRGB = 0xf3e6cc;
export const ACCENT_SRGB = 0x1d63c9;
export const CUE_HOVER_SRGB = 0x7aa8ea;
export const CUE_JOINED_SRGB = 0x1fbf4a;
export const CUE_OPEN_SRGB = 0xffb000;
export const CUE_MISMATCH_SRGB = 0xe0202a;
export const CUE_FLUSH_SRGB = 0x2f7fe0;
export const CUE_RAMP_SRGB = 0x6e4bc2;
export const CUE_END_OPEN_SRGB = CUE_OPEN_SRGB;
export const CUE_END_TARGET_SRGB = CUE_JOINED_SRGB;
export const CUE_END_GAP_SRGB = CUE_MISMATCH_SRGB;
export const CUE_END_JOINABLE_SRGB = ACCENT_SRGB;
export const CUE_SELECTION_SRGB = ACCENT_SRGB;
export const CUE_SELECTION_HALO_SRGB = 0xffffff;
export const CUE_INK_SRGB = 0x1e1e1e;
export const CUE_FITS_SRGB = 0x2e7d32;
export const CUE_REFUSED_SRGB = 0xc42b2b;
export const CUE_WARNS_SRGB = 0x9a5b00;
export const DISPLAY_SKIRT_SLATE_SRGB = 0x3e485a;
export const DISPLAY_SKIRT_BLACK_SRGB = 0x1c1c1e;
export const DISPLAY_SKIRT_NAVY_SRGB = 0x1f3a68;
export const DISPLAY_SKIRT_RED_SRGB = 0x9b2335;
export const DISPLAY_SKIRT_GREEN_SRGB = 0x2f6b45;
export const DISPLAY_SKIRT_CREAM_SRGB = 0xd8ccb0;
export const DISPLAY_OUTSIDE_ROOM_SRGB = 0x8f8a80;
export const DISPLAY_ROOM_BACKDROP_SRGB = 0xece7dd;
export const PLAN_GROUND_SRGB = 0xe6e9ee;
export const VERSION_ADDED_SRGB = 0x00a8cc;
export const VERSION_REMOVED_SRGB = 0xd93025;
export const VERSION_MOVED_SRGB = 0xe37400;

export type Contrast = "standard" | "high";

export interface ContrastColors {
  readonly accent: number;
  readonly hover: number;
  readonly fits: number;
  readonly refused: number;
  readonly warns: number;
}

export const CONTRAST_COLORS: Readonly<Record<Contrast, ContrastColors>> = {
  standard: {
    accent: ACCENT_SRGB,
    hover: CUE_HOVER_SRGB,
    fits: CUE_FITS_SRGB,
    refused: CUE_REFUSED_SRGB,
    warns: CUE_WARNS_SRGB,
  },
  high: {
    accent: 0x003a99,
    hover: 0x003a99,
    fits: 0x0b5d1e,
    refused: 0x9b0000,
    warns: 0x6b3e00,
  },
};
