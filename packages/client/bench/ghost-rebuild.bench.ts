import { INHERIT_COLOR, type PartAsset, type StudPrimitiveAsset } from "@brr/catalog";
import {
  COLOR_CHANNELS,
  finishIndexOf,
  SCENE_BACKEND,
  type ChunkInstances,
  type PaletteColors,
} from "@brr/render";
import { Container } from "inversify";
import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { mainThreadModules } from "../src/client.module.ts";

const CALLS = 1_000;
const WARMUP_CALLS = 20_000;
const PART_SIZE = 20;
const RED = 4;
const OPAQUE = 255;
const PART_IDS = ["straight", "curve", "crossing"];
const STUDS_PER_PART = 3;
const STUD_PITCH = 20;
const EIGHTH_TURN = Math.PI / 4;

function part(id: string): PartAsset {
  return {
    id,
    title: id,
    role: "detail",
    boundsMin: [0, 0, 0],
    boundsMax: [PART_SIZE, PART_SIZE, PART_SIZE],
    producedColor: undefined,
    producedColors: undefined,
    mesh: {
      positions: Float32Array.of(0, 0, 0, PART_SIZE, 0, 0, 0, PART_SIZE, 0),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
      groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
    },
    studPrimitiveIndex: new Uint8Array(0),
    studColors: new Uint16Array(0),
    studMatrices: new Float32Array(0),
    technic: null,
    rolling: null,
    topSurface: null,
    outline: null,
  };
}

function stud(): StudPrimitiveAsset {
  return {
    mesh: {
      positions: Float32Array.of(0, 0, 0, 4, 0, 0, 0, 4, 0),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
      indices: Uint32Array.of(0, 1, 2),
    },
  };
}

function turned(turn: number, x: number, z: number): number[] {
  const cos = Math.cos(turn * EIGHTH_TURN);
  const sin = Math.sin(turn * EIGHTH_TURN);
  return [cos, 0, sin, x, 0, 1, 0, 8, -sin, 0, cos, z];
}

function run(pieces: number): ChunkInstances {
  const studs = pieces * STUDS_PER_PART;
  return {
    originX: 0,
    originZ: 0,
    count: pieces,
    partIndex: Uint16Array.from({ length: pieces }, (_, i) => i % PART_IDS.length),
    colorIndex: new Uint16Array(pieces),
    matrices: Float32Array.from(
      Array.from({ length: pieces }, (_, i) => turned(i, i * PART_SIZE, i * 7)).flat(),
    ),
    studs: {
      count: studs,
      primitiveIndex: new Uint8Array(studs),
      colorIndex: new Uint16Array(studs),
      matrices: Float32Array.from(
        Array.from({ length: studs }, (_, s) =>
          turned(Math.floor(s / STUDS_PER_PART), s * STUD_PITCH, 0),
        ).flat(),
      ),
    },
  };
}

function plasticColors(srgb: Uint8Array, alpha: Uint8Array): PaletteColors {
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

let collections = 0;
const observer = new PerformanceObserver((list) => {
  collections += list.getEntries().length;
});
observer.observe({ entryTypes: ["gc"] });

async function probe(name: string, call: (index: number) => void): Promise<string> {
  for (let i = 0; i < WARMUP_CALLS; i++) call(i);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const gcBefore = collections;
  const heapBefore = process.memoryUsage().heapUsed;
  const start = performance.now();
  for (let i = 0; i < CALLS; i++) call(i);
  const elapsedMs = performance.now() - start;
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
  await new Promise((resolve) => setTimeout(resolve, 50));
  return `| ${name} | ${((elapsedMs * 1000) / CALLS).toFixed(1)} | ${collections - gcBefore} | ${(heapGrowth / CALLS).toFixed(1)} |`;
}

const container = new Container();
container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
const backend = container.get(SCENE_BACKEND);
backend.setPalette({
  detailed: { parts: PART_IDS.map(part), studPrimitives: [stud()] },
  colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(OPAQUE)),
  ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
});
backend.setFarStuds([stud()]);
const ghosts = [run(4), run(7)];
const rows = [
  await probe("a ghost rebuilt between a 4-piece and a 7-piece run, studs included", (index) => {
    backend.setGhost(ghosts[index % ghosts.length] ?? null);
  }),
];
observer.disconnect();
process.stdout.write(
  [
    `node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"}, ${CALLS.toLocaleString("en-US")} calls after ${WARMUP_CALLS.toLocaleString("en-US")} warm-up calls`,
    "| step | µs/call | GCs during run | heap growth B/call |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"),
);
