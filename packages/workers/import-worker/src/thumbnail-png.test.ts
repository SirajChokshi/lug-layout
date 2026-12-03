import { INHERIT_COLOR, renderThumbnail, THUMBNAIL_PX } from "@brr/catalog/thumbnail";
import type { ImportWorkerResponse, ThumbnailRequest } from "@brr/import";
import { IMPORT_PROTOCOL, RpcEndpoint } from "@brr/rpc";
import { Container } from "inversify";
import { inflateSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { importWorkerModules } from "./import-worker.module.ts";
import { IMPORT_WORKER_HOST } from "./tokens.ts";

const RED = 4;
const HALF = 10;
const RGBA = 4;
const PNG_SIGNATURE_BYTES = 8;
const PNG_CHUNK_OVERHEAD_BYTES = 12;
const DATA_URL_PREFIX = "data:image/png;base64,";

const openPorts: MessagePort[] = [];
afterEach(() => {
  for (const port of openPorts.splice(0)) port.close();
});

function square(): Omit<ThumbnailRequest, "kind"> {
  return {
    scene: {
      meshes: [
        {
          positions: Float32Array.of(
            -HALF,
            -HALF,
            0,
            HALF,
            -HALF,
            0,
            HALF,
            HALF,
            0,
            -HALF,
            HALF,
            0,
          ),
          normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
          groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2, 0, 2, 3) }],
        },
      ],
      count: 1,
      mesh: Uint32Array.of(0),
      color: Uint16Array.of(RED),
      matrices: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0),
      box: { min: [-HALF, -HALF, 0], max: [HALF, HALF, 0] },
    },
    colors: [{ code: RED, rgb: "#C91A09", alpha: 255 }],
  };
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const [toLeft = 0, toUp = 0, toUpLeft = 0] = [left, up, upLeft].map((value) =>
    Math.abs(estimate - value),
  );
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

function decodedPng(png: Buffer): Uint8Array {
  const idat: Buffer[] = [];
  for (let at = PNG_SIGNATURE_BYTES; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") {
      idat.push(png.subarray(at + 8, at + 8 + length));
    }
    at += length + PNG_CHUNK_OVERHEAD_BYTES;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = THUMBNAIL_PX * RGBA;
  const out = new Uint8Array(stride * THUMBNAIL_PX);
  for (let y = 0; y < THUMBNAIL_PX; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i++) {
      const left = i >= RGBA ? (out[y * stride + i - RGBA] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + i] ?? 0) : 0;
      const upLeft = y > 0 && i >= RGBA ? (out[(y - 1) * stride + i - RGBA] ?? 0) : 0;
      const predictor = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, upLeft)][filter];
      out[y * stride + i] = ((raw[y * (stride + 1) + 1 + i] ?? 0) + (predictor ?? 0)) % 256;
    }
  }
  return out;
}

it("answers a thumbnail request over the import protocol with a PNG data URL of the rasterizer's pixels", async () => {
  const channel = new MessageChannel();
  openPorts.push(channel.port1, channel.port2);
  const container = new Container();
  container.load(...importWorkerModules(channel.port1));
  container.get(IMPORT_WORKER_HOST).serve();
  const client = new RpcEndpoint<ThumbnailRequest, ImportWorkerResponse>(
    channel.port2,
    IMPORT_PROTOCOL,
  );
  const request = square();

  const response = await client.request({ kind: "thumbnail", ...request }, []);

  const url = response.kind === "thumbnail" ? response.url : "";
  const pixels = decodedPng(Buffer.from(url.slice(DATA_URL_PREFIX.length), "base64"));
  const expected = renderThumbnail(request.scene, request.colors);
  expect({
    prefix: url.startsWith(DATA_URL_PREFIX),
    drawn: expected.some((value, i) => i % RGBA === RGBA - 1 && value > 0),
    same: pixels.every((value, i) => value === expected[i]),
  }).toEqual({ prefix: true, drawn: true, same: true });
});
