import {
  Color,
  CompressedCubeTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  type CompressedTextureImageData,
  type CompressedTextureMipmap,
} from "three/webgpu";

const ZENITH_COLOR = 0xffffff;
const HORIZON_COLOR = 0xe4ebf2;
const GROUND_COLOR = 0x5c574e;
const HORIZON_BLEND_START = -0.04;
const HORIZON_BLEND_END = 0.04;
const ZENITH_BLEND_END = 0.9;
const BLUR_SIGMA = 0.04;
const BLUR_REACH_SIGMAS = 3;
const FACE_SIZES = [256, 128, 64, 32, 16, 8];
const SKY_HEIGHTS = 513;
const REFLECTED_HEIGHTS = 129;
const BLUR_RINGS = 16;
const REFLECTION_RINGS = 64;
const RING_STOPS = 16;
const CHANNELS = 3;
const TEXEL_VALUES = 4;

type ColorsByHeight = Float64Array;

interface FaceImage extends CompressedTextureImageData {
  readonly mipmaps: ReadonlyArray<CompressedTextureMipmap>;
}

interface Ring {
  readonly cosine: number;
  readonly weight: number;
}

function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function heightOfRow(row: number, rows: number): number {
  return (2 * row) / (rows - 1) - 1;
}

function sharpSky(): ColorsByHeight {
  const ground = new Color(GROUND_COLOR).toArray();
  const horizon = new Color(HORIZON_COLOR).toArray();
  const zenith = new Color(ZENITH_COLOR).toArray();
  return Float64Array.from({ length: SKY_HEIGHTS * CHANNELS }, (_, at) => {
    const channel = at % CHANNELS;
    const height = heightOfRow((at - channel) / CHANNELS, SKY_HEIGHTS);
    const [low = 0, middle = 0, high = 0] = [ground[channel], horizon[channel], zenith[channel]];
    const sky = middle + (high - middle) * smoothstep(0, ZENITH_BLEND_END, height);
    return low + (sky - low) * smoothstep(HORIZON_BLEND_START, HORIZON_BLEND_END, height);
  });
}

function rings(count: number, ringAt: (share: number) => Ring): ReadonlyArray<Ring> {
  const lobe = Array.from({ length: count }, (_, ring) => ringAt((ring + 0.5) / count)).filter(
    ({ weight }) => weight > 0,
  );
  const total = lobe.reduce((sum, { weight }) => sum + weight, 0);
  return lobe.map(({ cosine, weight }) => ({ cosine, weight: weight / total }));
}

function gaussianRings(): ReadonlyArray<Ring> {
  const reached = 1 - Math.exp(-(BLUR_REACH_SIGMAS ** 2) / 2);
  return rings(BLUR_RINGS, (share) => {
    const angle = BLUR_SIGMA * Math.sqrt(-2 * Math.log(1 - share * reached));
    return { cosine: Math.cos(angle), weight: Math.sin(angle) / angle };
  });
}

function ggxRings(roughness: number): ReadonlyArray<Ring> {
  const alphaSquared = roughness ** 4;
  return rings(REFLECTION_RINGS, (share) => {
    const cosine = (1 - share - alphaSquared * share) / (1 - share + alphaSquared * share);
    return { cosine, weight: cosine };
  });
}

function averagedOver(
  lobe: ReadonlyArray<Ring>,
  sky: ColorsByHeight,
  rows: number,
): ColorsByHeight {
  const averaged = new Float64Array(rows * CHANNELS);
  const lastPair = sky.length / CHANNELS - 2;
  const rowsPerHeight = (lastPair + 1) / 2;
  const stops = Array.from({ length: RING_STOPS }, (_, stop) =>
    Math.cos((Math.PI * (stop + 0.5)) / RING_STOPS),
  );
  for (let row = 0; row < rows; row++) {
    const height = heightOfRow(row, rows);
    const flat = Math.sqrt(1 - height * height);
    let red = 0;
    let green = 0;
    let blue = 0;
    for (const { cosine, weight } of lobe) {
      const share = weight / RING_STOPS;
      const middle = height * cosine;
      const reach = flat * Math.sqrt(1 - cosine * cosine);
      for (const stop of stops) {
        const place = (middle + reach * stop + 1) * rowsPerHeight;
        const below = Math.min(lastPair, Math.max(0, Math.floor(place)));
        const above = share * (place - below);
        const under = share - above;
        const at = below * CHANNELS;
        red += under * (sky[at] ?? 0) + above * (sky[at + 3] ?? 0);
        green += under * (sky[at + 1] ?? 0) + above * (sky[at + 4] ?? 0);
        blue += under * (sky[at + 2] ?? 0) + above * (sky[at + 5] ?? 0);
      }
    }
    averaged[row * CHANNELS] = red;
    averaged[row * CHANNELS + 1] = green;
    averaged[row * CHANNELS + 2] = blue;
  }
  return averaged;
}

type FaceHeight = (across: number, down: number) => number;

const sideHeight: FaceHeight = (across, down) =>
  -down / Math.sqrt(1 + across * across + down * down);
const topHeight: FaceHeight = (across, down) => 1 / Math.sqrt(1 + across * across + down * down);
const bottomHeight: FaceHeight = (across, down) => -topHeight(across, down);

function faceTexels(size: number, colors: ColorsByHeight, heightAt: FaceHeight): Uint16Array {
  const texels = new Uint16Array(size * size * TEXEL_VALUES).fill(DataUtils.toHalfFloat(1));
  const lastPair = colors.length / CHANNELS - 2;
  const rowsPerHeight = (lastPair + 1) / 2;
  for (let row = 0; row < size; row++) {
    const down = (2 * row + 1) / size - 1;
    for (let column = 0; column < size / 2; column++) {
      const place = (heightAt((2 * column + 1) / size - 1, down) + 1) * rowsPerHeight;
      const below = Math.min(lastPair, Math.floor(place));
      const texel = (row * size + column) * TEXEL_VALUES;
      const mirrored = (row * size + size - 1 - column) * TEXEL_VALUES;
      for (let channel = 0; channel < CHANNELS; channel++) {
        const from = colors[below * CHANNELS + channel] ?? 0;
        const to = colors[(below + 1) * CHANNELS + channel] ?? 0;
        const value = DataUtils.toHalfFloat(from + (to - from) * (place - below));
        texels[texel + channel] = value;
        texels[mirrored + channel] = value;
      }
    }
  }
  return texels;
}

function reflectedSkies(): ReadonlyArray<ColorsByHeight> {
  const sky = averagedOver(gaussianRings(), sharpSky(), SKY_HEIGHTS);
  return FACE_SIZES.map((_, level) => {
    const roughness = 1 - Math.sqrt(1 - level / (FACE_SIZES.length - 1));
    return level === 0 ? sky : averagedOver(ggxRings(roughness), sky, REFLECTED_HEIGHTS);
  });
}

export function skyEnvironment(): CompressedCubeTexture {
  const skies = reflectedSkies();
  const face = (heightAt: FaceHeight): FaceImage => {
    const [width = 0] = FACE_SIZES;
    return {
      width,
      height: width,
      mipmaps: skies.map((colors, level) => {
        const size = FACE_SIZES[level] ?? 0;
        return { data: faceTexels(size, colors, heightAt), width: size, height: size };
      }),
    };
  };
  const side = face(sideHeight);
  const texture = new CompressedCubeTexture(
    [side, side, face(topHeight), face(bottomHeight), side, side],
    undefined,
    HalfFloatType,
  );
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.isPMREMTexture = true;
  texture.needsUpdate = true;
  return texture;
}
