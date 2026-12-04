import { COLOR_CHANNELS, finishIndexOf, type PaletteColors } from "./scene-backend.ts";

export function plasticColors(srgb: Uint8Array, alpha: Uint8Array): PaletteColors {
  const count = srgb.length / COLOR_CHANNELS;
  return {
    srgb,
    alpha,
    edgeSrgb: new Uint8Array(srgb.length),
    finish: new Uint8Array(count).fill(finishIndexOf(undefined)),
    luminance: new Uint8Array(count),
    grainSrgb: new Uint8Array(srgb.length),
    grainFraction: new Float32Array(count),
  };
}
