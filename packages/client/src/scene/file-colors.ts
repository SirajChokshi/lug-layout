import { UNCOLOURED_EDGE_SRGB, type PartAsset } from "@brr/catalog";
import { isCustomPartId, type FileColor, type PlanGlyph } from "@brr/schema/bundle";
import type { ColorTable } from "./viewer-scene.ts";

export type FileColorCodes = ReadonlyMap<number, number>;

export interface FileColored {
  readonly fileColorCodes?: FileColorCodes;
  readonly inheritedColor?: number;
}

export function inheritedColorOf(placeable: { readonly worldColor: number } & FileColored): number {
  return placeable.inheritedColor ?? placeable.worldColor;
}

const HEX_RADIX = 16;

function srgbOf(hex: string): number {
  return Number.parseInt(hex.slice(1), HEX_RADIX);
}

export function fileColorCodes(
  fileColors: ReadonlyArray<FileColor>,
  colors: ColorTable,
): FileColorCodes {
  const codes = new Map<number, number>();
  for (const color of fileColors) {
    const defined = colors.defineColor({
      name: color.name,
      code: color.code,
      srgb: srgbOf(color.value),
      alpha: color.alpha,
      edgeSrgb: color.edge === null ? UNCOLOURED_EDGE_SRGB : srgbOf(color.edge),
      ...(color.finish === undefined ? {} : { finish: color.finish }),
      ...(color.luminance === undefined ? {} : { luminance: color.luminance }),
      ...(color.material === undefined ? {} : { material: color.material }),
    });
    const sharesValue = codes.has(color.drawnAs) && codes.get(color.drawnAs) !== defined;
    codes.set(color.drawnAs, sharesValue ? color.drawnAs : defined);
  }
  return codes;
}

export function recolored(ldrawColor: Uint32Array, codes: FileColorCodes): Uint32Array {
  if (codes.size === 0) return ldrawColor;
  const drawn = new Uint32Array(ldrawColor.length);
  for (let i = 0; i < ldrawColor.length; i++) {
    const code = ldrawColor[i] ?? 0;
    drawn[i] = codes.get(code) ?? code;
  }
  return drawn;
}

export function recoloredParts(
  parts: ReadonlyArray<PartAsset>,
  { fileColorCodes: codes }: FileColored,
): ReadonlyArray<PartAsset> {
  if (codes === undefined) return parts;
  return parts.map((part) => {
    if (!isCustomPartId(part.id)) return part;
    const groups = part.mesh.groups.map((group) => ({
      ...group,
      ldrawColor: codes.get(group.ldrawColor) ?? group.ldrawColor,
    }));
    return {
      ...part,
      mesh: { ...part.mesh, groups },
      studColors: recolored(part.studColors, codes),
    };
  });
}

export function withFileColorCodes<T extends object>(
  value: T,
  colored: FileColored,
): T & FileColored {
  const codes = colored.fileColorCodes;
  return codes === undefined ? value : { ...value, fileColorCodes: codes };
}

export function recoloredGlyph(glyph: PlanGlyph, codes: FileColorCodes | undefined): PlanGlyph {
  return codes === undefined ? glyph : { ...glyph, colors: recolored(glyph.colors, codes) };
}
