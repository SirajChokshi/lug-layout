import type { PlanGlyph } from "@brr/schema/bundle";
import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import type { GhostTone } from "../src/scene-backend.ts";
import { HeldGlyph, heldOutline } from "../src/three/held-glyph.ts";

const STAIR_STEPS: ReadonlyArray<number> = [100, 2_000];
const CALLS = 1_000;
const WARMUP_CALLS = 60_000;
const CELL_LDU = 20;
const CELLS_SWEPT = 64;
const QUARTER_TURNS = 4;
const STUD_PITCHES_PX = [3, 6, 12, 24];
const TONES: ReadonlyArray<GhostTone | null> = ["fits", "mates", "refused", null];
const SAMPLES_PER_PIXEL = 16;
const SAMPLES_PER_PIXEL_SIDE = 4;
const BLUE = 1;

function staircase(steps: number): PlanGlyph {
  const side = Math.ceil(steps / SAMPLES_PER_PIXEL_SIDE);
  const vertices = new Uint16Array((2 * steps + 2) * 2);
  let at = 0;
  for (let k = 0; k < steps; k++) {
    vertices.set([k, k, k + 1, k], at);
    at += 4;
  }
  vertices.set([steps, steps, 0, steps], at);
  return {
    pixelsPerStud: 8,
    samplesPerPixelSide: SAMPLES_PER_PIXEL_SIDE,
    originX: 0,
    originZ: 0,
    width: side,
    depth: side,
    colors: Uint32Array.of(BLUE),
    coverage: new Uint8Array(side * side).fill(SAMPLES_PER_PIXEL),
    colorIndex: new Uint16Array(side * side),
    loopStarts: Uint32Array.of(0, 2 * steps + 2),
    vertices,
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

const rows: string[] = [];
for (const steps of STAIR_STEPS) {
  const held = new HeldGlyph();
  held.show(
    null,
    null,
    heldOutline({ glyph: staircase(steps), inheritedColor: BLUE, shiftX: 0, shiftZ: 0 }),
  );
  held.place(0, 0, 0, 0);
  if (!held.drawn) throw new Error("the held outline isn't drawn");
  const label = `held outline of ${(2 * steps + 2).toLocaleString("en-US")} vertices`;
  rows.push(
    await probe(`${label}: follow the pointer to a new cell and turn`, (index) => {
      held.place((index % CELLS_SWEPT) * CELL_LDU, 0, 0, index % QUARTER_TURNS);
    }),
    await probe(`${label}: a plan frame at a new zoom`, (index) => {
      held.setScale(CELL_LDU / (STUD_PITCHES_PX[index % STUD_PITCHES_PX.length] ?? 1));
    }),
    await probe(`${label}: a new verdict`, (index) => {
      held.setTone(TONES[index % TONES.length] ?? null);
    }),
  );
}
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
