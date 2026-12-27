import { describe, expect, it } from "vitest";
import { INHERIT_COLOR, type PartMesh } from "../part-bundle.ts";
import { encodePng } from "./png.ts";
import { renderThumbnail, THUMBNAIL_PX, type ThumbnailScene } from "./rasterizer.ts";

const RED = 4;
const TRANS_CLEAR = 47;
const COLORS = [
  { code: RED, rgb: "#C91A09", alpha: 255 },
  { code: TRANS_CLEAR, rgb: "#FCFCFC", alpha: 128 },
];
const HALF = 10;
const FACES: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

function cube(): PartMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const normal of FACES) {
    const axis = normal.findIndex((c) => c !== 0);
    const [u, w] = [0, 1, 2].filter((a) => a !== axis);
    const base = positions.length / 3;
    for (const [su, sw] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      const corner = [0, 0, 0];
      corner[axis] = (normal[axis] ?? 0) * HALF;
      corner[u ?? 0] = su * HALF;
      corner[w ?? 0] = sw * HALF;
      positions.push(...corner);
      normals.push(...normal);
    }
    const outward = (normal[axis] ?? 0) * (axis === 1 ? -1 : 1) > 0;
    indices.push(
      ...(outward
        ? [base, base + 1, base + 2, base, base + 2, base + 3]
        : [base, base + 2, base + 1, base, base + 3, base + 2]),
    );
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.from(indices) }],
  };
}

function cubeWithInwardCopies(): PartMesh {
  const { positions, normals, groups } = cube();
  const outward = [...(groups[0]?.indices ?? [])];
  const vertices = positions.length / 3;
  const inward = outward.map((_, at) => vertices + (outward[at - (at % 3) + 2 - (at % 3)] ?? 0));
  return {
    positions: Float32Array.from([...positions, ...positions]),
    normals: Float32Array.from([...normals, ...normals.map((value) => -value)]),
    groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.from([...inward, ...outward]) }],
  };
}

function scene(color: number, mesh = cube()): ThumbnailScene {
  return {
    meshes: [mesh],
    count: 1,
    mesh: Uint32Array.of(0),
    color: Uint32Array.of(color),
    matrices: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0),
    box: { min: [-HALF, -HALF, -HALF], max: [HALF, HALF, HALF] },
  };
}

function pixel(rgba: Uint8Array, x: number, y: number): readonly number[] {
  const o = (y * THUMBNAIL_PX + x) * 4;
  return [...rgba.subarray(o, o + 4)];
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

async function streamed(
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream,
) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function zlibDeflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return streamed(bytes, new CompressionStream("deflate"));
}

interface PngChunk {
  readonly type: string;
  readonly bytes: Uint8Array;
  readonly data: Uint8Array;
}

function pngChunks(png: Uint8Array): ReadonlyArray<PngChunk> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: PngChunk[] = [];
  for (let at = 8; at < png.length;) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    chunks.push({
      type,
      bytes: png.subarray(at, at + length + 12),
      data: png.subarray(at + 8, at + 8 + length),
    });
    at += length + 12;
  }
  return chunks;
}

async function decodePng(png: Uint8Array): Promise<Uint8Array> {
  const chunks = pngChunks(png);
  const header = chunks.find((chunk) => chunk.type === "IHDR")?.data ?? new Uint8Array(13);
  const headerView = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const width = headerView.getUint32(0);
  const height = headerView.getUint32(4);
  const idat = chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data.slice());
  const raw = await streamed(
    new Uint8Array(await new Blob(idat).arrayBuffer()),
    new DecompressionStream("deflate"),
  );
  const stride = width * 4;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const value = raw[y * (stride + 1) + 1 + i] ?? 0;
      const left = i >= 4 ? (out[y * stride + i - 4] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + i] ?? 0) : 0;
      const upLeft = y > 0 && i >= 4 ? (out[(y - 1) * stride + i - 4] ?? 0) : 0;
      const predictor = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, upLeft)][
        filter ?? 0
      ];
      out[y * stride + i] = (value + (predictor ?? 0)) % 256;
    }
  }
  return out;
}

describe("renderThumbnail", () => {
  const centre = THUMBNAIL_PX / 2;

  it("renders the same pixels every time", () => {
    expect(renderThumbnail(scene(RED), COLORS)).toEqual(renderThumbnail(scene(RED), COLORS));
  });

  it("draws the item opaque in its colour on a transparent background", () => {
    const rgba = renderThumbnail(scene(RED), COLORS);
    expect(pixel(rgba, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(rgba, THUMBNAIL_PX - 1, THUMBNAIL_PX - 1)).toEqual([0, 0, 0, 0]);
    const [r = 0, g = 0, b = 0, a = 0] = pixel(rgba, centre, centre);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(3 * g);
    expect(r).toBeGreaterThan(3 * b);
  });

  it("blends the front of a translucent item over the background at its LDConfig alpha", () => {
    const [, , , a = 0] = pixel(renderThumbnail(scene(TRANS_CLEAR), COLORS), centre, centre);
    expect(a).toBe(128);
  });

  it.each([RED, TRANS_CLEAR])(
    "lights a mirrored part of colour %i like the same part unmirrored",
    (color) => {
      const plain = scene(color);
      const mirrored = { ...plain, matrices: Float32Array.of(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0) };
      expect(renderThumbnail(mirrored, COLORS)).toEqual(renderThumbnail(plain, COLORS));
    },
  );

  it("shows the outward faces of a part that also has every face turned inward", () => {
    expect(renderThumbnail(scene(RED, cubeWithInwardCopies()), COLORS)).toEqual(
      renderThumbnail(scene(RED), COLORS),
    );
  });

  it("refuses a colour LDConfig does not define", () => {
    expect(() => renderThumbnail(scene(RED + 1), COLORS)).toThrow("LDConfig has no colour 5");
  });

  it("encodes a PNG that decodes to the rendered pixels", async () => {
    const rgba = renderThumbnail(scene(RED), COLORS);
    const png = await encodePng(THUMBNAIL_PX, THUMBNAIL_PX, rgba, zlibDeflate);
    expect(pngChunks(png).map((chunk) => chunk.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(await decodePng(png)).toEqual(rgba);
  });

  it("closes the PNG with the IEND chunk and checksum the PNG specification gives", async () => {
    const png = await encodePng(1, 1, new Uint8Array(4), zlibDeflate);
    expect([...(pngChunks(png).at(-1)?.bytes ?? [])]).toEqual([
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
  });
});
