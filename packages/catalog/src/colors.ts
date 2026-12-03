const DIRECT_COLOR_MIN = 0x2000000;
const DIRECT_COLOR_MAX = 0x2ffffff;
const TRANSLUCENT_FILE_COLOR_MIN = 0x8000000;
const TRANSLUCENT_FILE_COLOR_MAX = 0x8ffffff;
const RGB_MASK = 0xffffff;
const HEX_RADIX = 16;
const FIRST_HEX_PRINTED_CODE = 0x1000000;
export const DIRECT_COLOR_ALPHA = 255;
export const MAIN_COLOR = 16;
export const UNCOLOURED_EDGE_SRGB = 0x000000;

export function isDirectColor(code: number): boolean {
  return Number.isInteger(code) && code >= DIRECT_COLOR_MIN && code <= DIRECT_COLOR_MAX;
}

export function isTranslucentFileColor(code: number): boolean {
  return (
    Number.isInteger(code) &&
    code >= TRANSLUCENT_FILE_COLOR_MIN &&
    code <= TRANSLUCENT_FILE_COLOR_MAX
  );
}

export function directColorSrgb(code: number): number {
  return code & RGB_MASK;
}

export function ldrawColorText(code: number): string {
  return code >= FIRST_HEX_PRINTED_CODE
    ? `0x${code.toString(HEX_RADIX).toUpperCase()}`
    : String(code);
}
