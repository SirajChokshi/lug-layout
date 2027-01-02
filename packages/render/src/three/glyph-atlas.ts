import { INHERIT_COLOR } from "@brr/catalog";
import { STUD_LDU } from "@brr/math";
import {
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  NoColorSpace,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
} from "three/webgpu";
import {
  cameraFar,
  cameraNear,
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  fwidth,
  max,
  min,
  mix,
  positionView,
  saturate,
  smoothstep,
  step as stepAt,
  texture,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";
import type { PlanSprite } from "../plan-scene.ts";
import type { LdrawColor } from "../scene-backend.ts";

const PAGE_TEXELS = 4096;
const FIRST_PAGE_ROWS = 256;
export const GUTTER_TEXELS = 4;
const CHANNELS = 4;
const DROP_CHANNELS = 2;
const BYTE_BITS = 8;
const BYTE_MAX = 255;
const BYTE_VALUES = 256;
const MAX_DROP_LDU = 0xffff;
const RELIEF_CLEARANCE_LDU = 0.25;
const OPAQUE_ALPHA = 255;
const ROOM_TEXELS = PAGE_TEXELS - 2 * GUTTER_TEXELS;

export interface AtlasSlot {
  readonly page: number;
  readonly texelX: number;
  readonly texelY: number;
  readonly width: number;
  readonly depth: number;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  readonly topLdu: number;
}

export type LdrawColorOf = (code: number) => LdrawColor;

const GLYPH_EDGE_PX = 1.5;
const GLYPH_EDGE_MOST_TEXELS = GUTTER_TEXELS / 2;
const GLYPH_EDGE_LEAST_TEXELS = 1;
const LEAST_TEXELS_PER_PX = 1e-3;
const LIGHT_FILL_FROM = 0.25;
const LIGHT_FILL_FULL = 0.45;

export function glyphSample(
  page: AtlasPage,
  texel: Node<"vec2">,
  rect: Node<"vec4">,
): Node<"vec4"> {
  const at = texel.mul(page.size);
  const inset = min(max(fwidth(at), vec2(1, 1)).div(2), rect.zw.div(2));
  const held = clamp(at, rect.xy.add(inset), rect.xy.add(rect.zw).sub(inset)).div(page.size);
  return texture(page.texture, held).grad(dFdx(texel), dFdy(texel));
}

export function rimmedGlyphColor(
  page: AtlasPage,
  texel: Node<"vec2">,
  fill: Node<"vec3">,
  alpha: Node<"float">,
  rimSrgb: number,
): Node<"vec3"> {
  const at = texel.mul(page.size);
  const texelsPerPx = max(fwidth(at), vec2(LEAST_TEXELS_PER_PX));
  const reachTexels = min(
    max(texelsPerPx.mul(GLYPH_EDGE_PX), vec2(GLYPH_EDGE_LEAST_TEXELS)),
    vec2(GLYPH_EDGE_MOST_TEXELS),
  );
  const reach = reachTexels.div(page.size);
  const inside = at.fract();
  const centre = at.floor().add(0.5).div(page.size);
  const enlarged = stepAt(max(texelsPerPx.x, texelsPerPx.y).mul(GLYPH_EDGE_PX), float(1));
  const origin = mix(texel, centre, enlarged);
  const gap = (dx: number, dz: number, toSide: Node<"float">): Node<"float"> => {
    const neighbour = texture(page.texture, origin.add(vec2(reach.x.mul(dx), reach.y.mul(dz)))).a;
    const near = max(float(1).sub(enlarged), saturate(float(GLYPH_EDGE_PX).sub(toSide)));
    return saturate(alpha.sub(neighbour))
      .div(max(alpha, float(1 / BYTE_MAX)))
      .mul(near);
  };
  const toFar = vec2(1, 1).sub(inside).div(texelsPerPx);
  const toNear = inside.div(texelsPerPx);
  const edge = max(
    max(gap(1, 0, toFar.x), gap(-1, 0, toNear.x)),
    max(gap(0, 1, toFar.y), gap(0, -1, toNear.y)),
  );
  const rim = new Color(rimSrgb);
  const lightness = dot(fill, vec3(0.2126, 0.7152, 0.0722));
  const rimmed = smoothstep(LIGHT_FILL_FROM, LIGHT_FILL_FULL, lightness);
  return mix(fill, vec3(rim.r, rim.g, rim.b), edge.mul(rimmed));
}

export function reliefDepth(
  page: AtlasPage,
  texel: Node<"vec2">,
  upright: Node<"float">,
): Node<"float"> {
  const bytes = texture(page.drops, texel);
  const drop = bytes.r.mul(BYTE_VALUES).add(bytes.g).mul(BYTE_MAX);
  const viewZ = positionView.z.sub(drop.mul(upright).add(RELIEF_CLEARANCE_LDU));
  const reversed = uniform(0).onRenderUpdate(({ camera }) => (camera?.reversedDepth ? 1 : 0));
  const range = cameraFar.sub(cameraNear);
  return mix(viewZ.add(cameraNear).div(range).negate(), viewZ.add(cameraFar).div(range), reversed);
}

function pageTexture(rows: number): DataTexture {
  const result = new DataTexture(
    new Uint8Array(PAGE_TEXELS * rows * CHANNELS),
    PAGE_TEXELS,
    rows,
    RGBAFormat,
    UnsignedByteType,
  );
  result.colorSpace = NoColorSpace;
  result.flipY = false;
  result.unpackAlignment = 1;
  result.generateMipmaps = true;
  result.minFilter = LinearMipmapLinearFilter;
  result.magFilter = LinearFilter;
  result.needsUpdate = true;
  return result;
}

function dropTexture(rows: number): DataTexture {
  const result = new DataTexture(
    new Uint8Array(PAGE_TEXELS * rows * DROP_CHANNELS),
    PAGE_TEXELS,
    rows,
    RGFormat,
    UnsignedByteType,
  );
  result.colorSpace = NoColorSpace;
  result.flipY = false;
  result.unpackAlignment = 1;
  result.generateMipmaps = false;
  result.minFilter = NearestFilter;
  result.magFilter = NearestFilter;
  result.needsUpdate = true;
  return result;
}

function bytesOf(page: DataTexture): Uint8Array {
  return (page.image as { data: Uint8Array }).data;
}

function growTexture(page: DataTexture, rows: number, channels: number): void {
  const data = new Uint8Array(PAGE_TEXELS * rows * channels);
  data.set(bytesOf(page));
  page.dispose();
  page.image = { data, width: PAGE_TEXELS, height: rows };
  page.needsUpdate = true;
}

function spreadDrops(
  drops: Uint16Array,
  known: Uint8Array,
  start: number,
  step: number,
  count: number,
): void {
  let before = -1;
  for (let k = 0; k <= count; k++) {
    if (k < count && known[start + k * step] !== 1) continue;
    for (let gap = before + 1; gap < k; gap++) {
      const toBefore = before < 0 ? Number.POSITIVE_INFINITY : gap - before;
      const toNext = k === count ? Number.POSITIVE_INFINITY : k - gap;
      if (Math.min(toBefore, toNext) > GUTTER_TEXELS) continue;
      const nearest = toBefore <= toNext ? before : k;
      drops[start + gap * step] = drops[start + nearest * step] ?? 0;
      known[start + gap * step] = 1;
    }
    before = k;
  }
}

export class AtlasPage {
  readonly texture = pageTexture(FIRST_PAGE_ROWS);
  readonly drops = dropTexture(FIRST_PAGE_ROWS);
  readonly size = uniform(new Vector2(PAGE_TEXELS, FIRST_PAGE_ROWS));
  private rows = FIRST_PAGE_ROWS;
  private cursorX = 0;
  private shelfY = 0;
  private shelfRows = 0;

  get data(): Uint8Array {
    return bytesOf(this.texture);
  }

  get dropData(): Uint8Array {
    return bytesOf(this.drops);
  }

  reserve(width: number, depth: number): readonly [number, number] | null {
    const paddedWidth = width + 2 * GUTTER_TEXELS;
    const paddedDepth = depth + 2 * GUTTER_TEXELS;
    if (this.cursorX + paddedWidth > PAGE_TEXELS) {
      this.shelfY += this.shelfRows;
      this.cursorX = 0;
      this.shelfRows = 0;
    }
    if (this.shelfY + paddedDepth > PAGE_TEXELS) return null;
    const at = [this.cursorX + GUTTER_TEXELS, this.shelfY + GUTTER_TEXELS] as const;
    this.cursorX += paddedWidth;
    this.shelfRows = Math.max(this.shelfRows, paddedDepth);
    this.growTo(this.shelfY + this.shelfRows);
    return at;
  }

  private growTo(rows: number): void {
    if (rows <= this.rows) return;
    let grown = this.rows;
    while (grown < rows) grown *= 2;
    growTexture(this.texture, grown, CHANNELS);
    growTexture(this.drops, grown, DROP_CHANNELS);
    this.rows = grown;
    this.size.value.set(PAGE_TEXELS, grown);
  }

  changed(): void {
    this.texture.needsUpdate = true;
    this.drops.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
    this.drops.dispose();
  }
}

export class GlyphAtlas {
  readonly pages: AtlasPage[] = [];
  private readonly scratchColor = new Color();
  private paletteRgba = new Float32Array(0);

  add(sprite: PlanSprite, colorOf: LdrawColorOf, inherited?: LdrawColor): AtlasSlot | null {
    const { glyph } = sprite;
    if (glyph.width === 0) return null;
    const step = Math.ceil(Math.max(glyph.width, glyph.depth) / ROOM_TEXELS);
    const width = Math.ceil(glyph.width / step);
    const depth = Math.ceil(glyph.depth / step);
    const [page, texelX, texelY] = this.reserve(width, depth);
    this.resolvePalette(sprite, colorOf, inherited);
    this.write(sprite, step, page, texelX, texelY, width, depth);
    this.writeDrops(sprite, step, page, texelX, texelY, width, depth);
    page.changed();
    const pixelLdu = STUD_LDU / glyph.pixelsPerStud;
    const minX = glyph.originX * pixelLdu + sprite.shiftX;
    const minZ = glyph.originZ * pixelLdu + sprite.shiftZ;
    return {
      page: this.pages.indexOf(page),
      texelX,
      texelY,
      width,
      depth,
      minX,
      minZ,
      maxX: minX + width * step * pixelLdu,
      maxZ: minZ + depth * step * pixelLdu,
      topLdu: glyph.topLdu + sprite.shiftY,
    };
  }

  dispose(): void {
    for (const page of this.pages) page.dispose();
  }

  private reserve(width: number, depth: number): readonly [AtlasPage, number, number] {
    const last = this.pages.at(-1);
    const atLast = last?.reserve(width, depth) ?? null;
    if (last && atLast) return [last, atLast[0], atLast[1]];
    const page = new AtlasPage();
    this.pages.push(page);
    const at = page.reserve(width, depth);
    if (!at) throw new Error(`a ${width} × ${depth} texel glyph doesn't fit an empty atlas page`);
    return [page, at[0], at[1]];
  }

  private resolvePalette(
    sprite: PlanSprite,
    colorOf: LdrawColorOf,
    inherited: LdrawColor | undefined,
  ): void {
    const { colors } = sprite.glyph;
    if (this.paletteRgba.length < colors.length * CHANNELS) {
      this.paletteRgba = new Float32Array(colors.length * CHANNELS);
    }
    for (let k = 0; k < colors.length; k++) {
      const code = colors[k] ?? 0;
      const color =
        code !== INHERIT_COLOR ? colorOf(code) : (inherited ?? colorOf(sprite.inheritedColor));
      this.scratchColor.setHex(color.srgb, SRGBColorSpace);
      this.paletteRgba[k * CHANNELS] = this.scratchColor.r;
      this.paletteRgba[k * CHANNELS + 1] = this.scratchColor.g;
      this.paletteRgba[k * CHANNELS + 2] = this.scratchColor.b;
      this.paletteRgba[k * CHANNELS + 3] = color.alpha / OPAQUE_ALPHA;
    }
  }

  private write(
    sprite: PlanSprite,
    step: number,
    page: AtlasPage,
    texelX: number,
    texelY: number,
    width: number,
    depth: number,
  ): void {
    const { glyph } = sprite;
    const samples = glyph.samplesPerPixelSide * glyph.samplesPerPixelSide * step * step;
    const palette = this.paletteRgba;
    const data = page.data;
    for (let row = 0; row < depth; row++) {
      for (let column = 0; column < width; column++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let z = row * step; z < Math.min((row + 1) * step, glyph.depth); z++) {
          for (let x = column * step; x < Math.min((column + 1) * step, glyph.width); x++) {
            const pixel = z * glyph.width + x;
            const covered = glyph.coverage[pixel] ?? 0;
            if (covered === 0) continue;
            const share = glyph.blendShare[pixel] ?? 0;
            const p = (glyph.colorIndex[pixel] ?? 0) * CHANNELS;
            const q = (glyph.blendIndex[pixel] ?? 0) * CHANNELS;
            const own = (covered - share) * (palette[p + 3] ?? 0);
            const blended = share * (palette[q + 3] ?? 0);
            r += (palette[p] ?? 0) * own + (palette[q] ?? 0) * blended;
            g += (palette[p + 1] ?? 0) * own + (palette[q + 1] ?? 0) * blended;
            b += (palette[p + 2] ?? 0) * own + (palette[q + 2] ?? 0) * blended;
            a += own + blended;
          }
        }
        const o = ((texelY + row) * PAGE_TEXELS + texelX + column) * CHANNELS;
        data[o] = Math.round((r / samples) * BYTE_MAX);
        data[o + 1] = Math.round((g / samples) * BYTE_MAX);
        data[o + 2] = Math.round((b / samples) * BYTE_MAX);
        data[o + 3] = Math.round((a / samples) * BYTE_MAX);
      }
    }
  }

  private writeDrops(
    { glyph }: PlanSprite,
    step: number,
    page: AtlasPage,
    texelX: number,
    texelY: number,
    width: number,
    depth: number,
  ): void {
    const wide = width + 2 * GUTTER_TEXELS;
    const deep = depth + 2 * GUTTER_TEXELS;
    const drops = new Uint16Array(wide * deep).fill(MAX_DROP_LDU);
    const known = new Uint8Array(wide * deep);
    for (let pixel = 0; pixel < glyph.coverage.length; pixel++) {
      if ((glyph.coverage[pixel] ?? 0) === 0) continue;
      const column = Math.floor((pixel % glyph.width) / step);
      const row = Math.floor(Math.floor(pixel / glyph.width) / step);
      const at = (row + GUTTER_TEXELS) * wide + column + GUTTER_TEXELS;
      drops[at] = Math.min(drops[at] ?? 0, glyph.drops[pixel] ?? 0);
      known[at] = 1;
    }
    for (let row = 0; row < deep; row++) spreadDrops(drops, known, row * wide, 1, wide);
    for (let column = 0; column < wide; column++) spreadDrops(drops, known, column, wide, deep);
    const data = page.dropData;
    for (let row = 0; row < deep; row++) {
      let o =
        ((texelY - GUTTER_TEXELS + row) * PAGE_TEXELS + texelX - GUTTER_TEXELS) * DROP_CHANNELS;
      for (let column = 0; column < wide; column++) {
        const drop = drops[row * wide + column] ?? 0;
        data[o++] = drop >>> BYTE_BITS;
        data[o++] = drop & BYTE_MAX;
      }
    }
  }
}
