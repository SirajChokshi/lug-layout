import { performance } from "node:perf_hooks";
import { cpus } from "node:os";
import { boxesCross } from "../src/solid-contact.ts";
import { collectionsSoFar, settle, stopCounting } from "./collections.test-support.ts";

const BOX_CALLS = 2_000_000;
const WARMUP = 2_000;
const STUD_HEIGHT = 4;
const STUDS_ACROSS = 4;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function at(x: number, y: number, z: number): Float64Array {
  const m = Float64Array.from(IDENTITY);
  m[3] = x;
  m[7] = y;
  m[11] = z;
  return m;
}

const half = (STUDS_ACROSS * 20) / 2;
const origin = at(0, 0, 0);
const onTop = at(0, 24 + STUD_HEIGHT, 0);
const sunk = at(10, 20, 10);
const box = Float64Array.of(-half, -24, -half, half, STUD_HEIGHT, half);

interface Measured {
  readonly ms: number;
  readonly gcs: number;
  readonly heapGrowthBytes: number;
  readonly result: number;
}

async function measured(run: () => number): Promise<Measured> {
  run();
  await settle();
  const gcBefore = collectionsSoFar();
  const heapBefore = process.memoryUsage().heapUsed;
  const start = performance.now();
  const result = run();
  const ms = performance.now() - start;
  const heapAfter = process.memoryUsage().heapUsed;
  await new Promise((resolve) => setTimeout(resolve, 50));
  return {
    ms,
    gcs: collectionsSoFar() - gcBefore,
    heapGrowthBytes: heapAfter - heapBefore,
    result,
  };
}

function boxes(calls: number): number {
  let crossing = 0;
  for (let k = 0; k < calls; k++) {
    if (boxesCross(origin, 0, box, 0, k & 1 ? onTop : sunk, 0, box, 0)) crossing++;
  }
  return crossing;
}

boxes(WARMUP);
const boxed = await measured(() => boxes(BOX_CALLS));
stopCounting();

const ns = (m: Measured, count: number): string => ((m.ms * 1e6) / count).toFixed(1);
const row = (work: string, m: Measured, count: number): string =>
  `| ${work} | ${count.toLocaleString("en-US")} | ${m.ms.toFixed(1)} | ${ns(m, count)} | ${m.result.toLocaleString("en-US")} | ${m.gcs} | ${m.heapGrowthBytes} |`;
process.stdout.write(
  [
    `node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"} (${cpus().length} threads)`,
    `the box of a ${STUDS_ACROSS}x${STUDS_ACROSS} brick with its studs, against itself`,
    "",
    "| Work | Count | ms | ns each | Crossing | GCs | Heap growth (bytes) |",
    "|---|---|---|---|---|---|---|",
    row("posed boxes, alternately resting and sunk", boxed, BOX_CALLS),
    "",
  ].join("\n"),
);
