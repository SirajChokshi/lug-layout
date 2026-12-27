import {
  directColorSrgb,
  DIRECT_COLOR_ALPHA,
  UNCOLOURED_EDGE_SRGB,
  isDirectColor,
  ldrawColorText,
  type PartBundle,
} from "@brr/catalog";
import type { ThumbnailColor } from "@brr/catalog/thumbnail";
import type { ColorFinish, ColorMaterial, ModelSection } from "@brr/schema/bundle";
import { COLOR_CHANNELS, finishIndexOf, type LdrawColor, type PaletteColors } from "@brr/render";

const HEX_RADIX = 16;
const SRGB_HEX_DIGITS = 6;

export interface ModelCredit {
  readonly name: string;
  readonly source: string;
  readonly sections: ReadonlyArray<ModelSection>;
}

export type ColorSource = Pick<PartBundle, "colors" | "parts">;

export interface DefinedColor {
  readonly name: string;
  readonly code: number;
  readonly srgb: number;
  readonly alpha: number;
  readonly edgeSrgb: number;
  readonly finish?: ColorFinish;
  readonly luminance?: number;
  readonly material?: ColorMaterial;
}

const FIRST_DEFINED_COLOR = 0x9000000;

function sameDefinition(a: DefinedColor, b: DefinedColor): boolean {
  return (
    a.name === b.name &&
    a.code === b.code &&
    a.srgb === b.srgb &&
    a.alpha === b.alpha &&
    a.edgeSrgb === b.edgeSrgb &&
    a.finish === b.finish &&
    a.luminance === b.luminance &&
    JSON.stringify(a.material) === JSON.stringify(b.material)
  );
}

export class ColorTable {
  private readonly codes: number[] = [];
  private readonly defined = new Map<number, DefinedColor>();

  constructor(private readonly bundle: ColorSource) {}

  defineColor(color: DefinedColor): number {
    for (const [code, held] of this.defined) {
      if (sameDefinition(held, color)) return code;
    }
    const code = FIRST_DEFINED_COLOR + this.defined.size;
    this.defined.set(code, color);
    this.codes.push(code);
    return code;
  }

  definedColor(code: number): DefinedColor | null {
    return this.defined.get(code) ?? null;
  }

  get size(): number {
    return this.codes.length;
  }

  indexOfCode(code: number): number {
    const existing = this.codes.indexOf(code);
    if (existing >= 0) return existing;
    if (
      !isDirectColor(code) &&
      !this.defined.has(code) &&
      !this.bundle.colors.some((c) => c.code === code)
    ) {
      throw new Error(`LDraw colour ${code} is not in LDConfig`);
    }
    this.codes.push(code);
    return this.codes.length - 1;
  }

  codeAt(index: number): number {
    const code = this.codes[index];
    if (code === undefined) throw new RangeError(`colour index ${index} is not in the table`);
    return code;
  }

  nameOfCode(code: number): string | null {
    return this.bundle.colors.find((c) => c.code === code)?.name ?? null;
  }

  fileColorName(code: number): string | null {
    const color = this.defined.get(code);
    return color === undefined ? null : `${color.name} (${ldrawColorText(color.code)})`;
  }

  fileColor(code: number): Pick<DefinedColor, "code" | "name"> | null {
    const color = this.defined.get(code);
    return color === undefined ? null : { code: color.code, name: color.name };
  }

  bundleColor(code: number): PartBundle["colors"][number] | null {
    return this.bundle.colors.find((c) => c.code === code) ?? null;
  }

  toSrgb(): Uint8Array {
    const lookup = this.ldrawColors();
    const srgb = new Uint8Array(this.codes.length * COLOR_CHANNELS);
    this.codes.forEach((code, i) => writeSrgb(srgb, i, ldrawColorOf(lookup, code).srgb));
    return srgb;
  }

  toPaletteColors(): PaletteColors {
    const entries = new Map(this.bundle.colors.map((c) => [c.code, c]));
    const count = this.codes.length;
    const finish = new Uint8Array(count);
    const luminance = new Uint8Array(count);
    const grainSrgb = new Uint8Array(count * COLOR_CHANNELS);
    const grainFraction = new Float32Array(count);
    this.codes.forEach((code, i) => {
      const entry = isDirectColor(code) ? undefined : (this.defined.get(code) ?? entries.get(code));
      const material = entry?.material;
      finish[i] = finishIndexOf(
        entry?.finish ?? (material?.kind === "fabric" ? "fabric" : undefined),
      );
      luminance[i] = entry?.luminance ?? 0;
      if (material === undefined || material.kind === "fabric") return;
      writeSrgb(grainSrgb, i, srgbOf(material.rgb));
      grainFraction[i] = material.fraction;
    });
    return {
      srgb: this.toSrgb(),
      alpha: this.toAlpha(),
      edgeSrgb: this.toEdgeSrgb(),
      finish,
      luminance,
      grainSrgb,
      grainFraction,
    };
  }

  toEdgeSrgb(): Uint8Array {
    const edges = new Map(
      this.bundle.colors.map(
        (c) => [c.code, c.edge === undefined ? UNCOLOURED_EDGE_SRGB : srgbOf(c.edge)] as const,
      ),
    );
    const srgb = new Uint8Array(this.codes.length * COLOR_CHANNELS);
    this.codes.forEach((code, i) => {
      const value = isDirectColor(code)
        ? UNCOLOURED_EDGE_SRGB
        : (this.defined.get(code)?.edgeSrgb ?? edges.get(code));
      if (value === undefined) throw new Error(`LDraw colour ${code} is not in LDConfig`);
      writeSrgb(srgb, i, value);
    });
    return srgb;
  }

  toAlpha(): Uint8Array {
    const lookup = this.ldrawColors();
    return Uint8Array.from(this.codes, (code) => ldrawColorOf(lookup, code).alpha);
  }

  ldrawColors(): ReadonlyMap<number, LdrawColor> {
    return this.withDefined(ldrawColors(this.bundle));
  }

  withDefined(colors: ReadonlyMap<number, LdrawColor>): ReadonlyMap<number, LdrawColor> {
    if (this.defined.size === 0) return colors;
    const all = new Map(colors);
    for (const [code, color] of this.defined) {
      all.set(code, { srgb: color.srgb, alpha: color.alpha });
    }
    return all;
  }

  thumbnailColors(codes: Iterable<number>): ReadonlyArray<ThumbnailColor> {
    const lookup = this.ldrawColors();
    return Array.from(codes, (code) => {
      const { srgb, alpha } = ldrawColorOf(lookup, code);
      return { code, rgb: `#${srgb.toString(HEX_RADIX).padStart(SRGB_HEX_DIGITS, "0")}`, alpha };
    });
  }
}

function srgbOf(hex: string): number {
  return Number.parseInt(hex.slice(1), 16);
}

function writeSrgb(out: Uint8Array, index: number, srgb: number): void {
  out[index * COLOR_CHANNELS] = (srgb >> 16) & 0xff;
  out[index * COLOR_CHANNELS + 1] = (srgb >> 8) & 0xff;
  out[index * COLOR_CHANNELS + 2] = srgb & 0xff;
}

export function ldrawColorOf(lookup: ReadonlyMap<number, LdrawColor>, code: number): LdrawColor {
  if (isDirectColor(code)) return { srgb: directColorSrgb(code), alpha: DIRECT_COLOR_ALPHA };
  const color = lookup.get(code);
  if (color === undefined) throw new Error(`LDraw colour ${code} is not in LDConfig`);
  return color;
}

export function ldrawColors(bundle: ColorSource): ReadonlyMap<number, LdrawColor> {
  const colors = new Map<number, LdrawColor>(
    bundle.colors.map((c) => [c.code, { srgb: srgbOf(c.rgb), alpha: c.alpha }]),
  );
  for (const part of bundle.parts) {
    for (const group of part.mesh.groups) {
      if (isDirectColor(group.ldrawColor)) {
        colors.set(group.ldrawColor, {
          srgb: directColorSrgb(group.ldrawColor),
          alpha: DIRECT_COLOR_ALPHA,
        });
      }
    }
  }
  return colors;
}
