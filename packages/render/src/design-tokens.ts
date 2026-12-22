import { PLATE_LDU, STUD_LDU } from "@brr/math";

export const PLAN_TABLE_BODY_LDU = 5 * PLATE_LDU;
export const PLAN_TABLE_RIM_LDU = 2 * STUD_LDU;
export const PLAN_TABLE_SHADOW_LDU = 1.5 * STUD_LDU;
export const PLAN_TABLE_RIM_SRGB = 0xf3e6cc;
export const PLAN_TABLE_RIM_LIGHTEN = 0.55;
export const PLAN_TABLE_BODY_SHADE = 0.55;
export const PLAN_TABLE_EDGE_SHADE = 0.35;
export const PLAN_TABLE_SHADOW_SRGB = 0xbdbdbd;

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
