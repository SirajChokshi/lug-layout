import { cpus } from "node:os";
import { BOX_FLOATS, GlassOrder } from "../src/three/glass-order.ts";
import { CALLS, probe, WARMUP_CALLS } from "./probe.bench.ts";

const ITEM_COUNTS: ReadonlyArray<number> = [32, 128, 256];
const SPREAD_LDU = 640;
const HEIGHT_LDU = 200;
const BRICK_LDU = [40, 24, 20] as const;
const EYES = 256;
const SEED = 0x2545f491;

let state = SEED;
function next(): number {
  state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
  return state / 2 ** 32;
}

function scattered(items: number): Float32Array {
  const boxes = new Float32Array(items * BOX_FLOATS);
  for (let item = 0; item < items; item++) {
    const low = [next() * SPREAD_LDU, next() * HEIGHT_LDU, next() * SPREAD_LDU];
    boxes.set([...low, ...low.map((at, axis) => at + (BRICK_LDU[axis] ?? 0))], item * BOX_FLOATS);
  }
  return boxes;
}

const among = Float64Array.from(
  { length: EYES * 3 },
  (_, i) => next() * (i % 3 === 1 ? HEIGHT_LDU : SPREAD_LDU),
);
const rows: string[] = [];
for (const items of ITEM_COUNTS) {
  const order = new GlassOrder(scattered(items), items);
  rows.push(
    await probe(`${items} parts: eye among them, sorted every call`, { decimals: 1 }, (index) => {
      const at = (index % EYES) * 3;
      order.seeFrom(among[at] ?? 0, among[at + 1] ?? 0, among[at + 2] ?? 0);
    }),
    await probe(
      `${items} parts: eye moving past no face, nothing to sort`,
      { decimals: 2 },
      (index) => {
        order.seeFrom(-SPREAD_LDU - (index % EYES), 2 * SPREAD_LDU, -SPREAD_LDU);
      },
    ),
  );
}
process.stdout.write(
  [
    `node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"}, ${CALLS.toLocaleString("en-US")} calls after ${WARMUP_CALLS.toLocaleString("en-US")} warm-up calls; one chunk's joined glass`,
    "| step | µs/call | GCs during run | heap growth B/call |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"),
);
