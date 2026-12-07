import type { PlanGlyph } from "@brr/schema/bundle";
import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { GHOST_PART_PLAIN, GHOST_PART_WARNED, type GhostTone } from "../src/scene-backend.ts";
import type { AtlasSlot } from "../src/three/glyph-atlas.ts";
import {
  GLYPH_AFFINE_FLOATS,
  HeldGlyph,
  heldOutline,
  quarterTurnAffine,
  type HeldMembers,
} from "../src/three/held-glyph.ts";
import { PLAN_LDU_PER_PX, PLAN_SCALE_FLOATS } from "../src/three/plan-scale.ts";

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
const RUN_PIECES = 32;
const RUN_OUTLINE_STEPS = 24;
const REBUILD_WARMUP_CALLS = 3_000;
const SLOT: AtlasSlot = {
  page: 0,
  texelX: 0,
  texelY: 0,
  width: 1,
  depth: 1,
  minX: 0,
  minZ: 0,
  maxX: 1,
  maxZ: 1,
};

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

async function probe(
  name: string,
  call: (index: number) => void,
  warmup = WARMUP_CALLS,
): Promise<string> {
  for (let i = 0; i < warmup; i++) call(i);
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

function oneMember(outline: Float32Array): HeldMembers {
  const affines = new Float32Array(GLYPH_AFFINE_FLOATS);
  quarterTurnAffine(0, 0, 0, affines, 0);
  return {
    count: 1,
    slots: [SLOT],
    outlines: [outline],
    affines,
    marks: Uint8Array.of(GHOST_PART_PLAIN),
  };
}

function trackRun(): HeldMembers {
  const outline = heldOutline({
    glyph: staircase(RUN_OUTLINE_STEPS),
    inheritedColor: BLUE,
    shiftX: 0,
    shiftZ: 0,
  });
  const marks = new Uint8Array(RUN_PIECES).fill(GHOST_PART_PLAIN);
  marks.fill(GHOST_PART_WARNED, RUN_PIECES - RUN_PIECES / 4);
  return {
    count: RUN_PIECES,
    slots: Array.from({ length: RUN_PIECES }, () => SLOT),
    outlines: Array.from({ length: RUN_PIECES }, () => outline),
    affines: new Float32Array(RUN_PIECES * GLYPH_AFFINE_FLOATS),
    marks,
  };
}

const rows: string[] = [];
const scale = new Float64Array(PLAN_SCALE_FLOATS);
for (const steps of STAIR_STEPS) {
  const held = new HeldGlyph();
  held.show(
    oneMember(heldOutline({ glyph: staircase(steps), inheritedColor: BLUE, shiftX: 0, shiftZ: 0 })),
    [],
  );
  held.place(0, 0, 0, 0);
  if (!held.drawn) throw new Error("the held outline isn't drawn");
  const label = `held outline of ${(2 * steps + 2).toLocaleString("en-US")} vertices`;
  rows.push(
    await probe(`${label}: follow the pointer to a new cell and turn`, (index) => {
      held.place((index % CELLS_SWEPT) * CELL_LDU, 0, 0, index % QUARTER_TURNS);
    }),
    await probe(`${label}: a plan frame at a new zoom`, (index) => {
      scale[PLAN_LDU_PER_PX] = CELL_LDU / (STUD_PITCHES_PX[index % STUD_PITCHES_PX.length] ?? 1);
      held.setScale(scale);
    }),
    await probe(`${label}: a new verdict`, (index) => {
      held.setTone(TONES[index % TONES.length] ?? null);
    }),
  );
}
const run = trackRun();
const drawn = new HeldGlyph();
const segments = (RUN_PIECES * (run.outlines[0]?.length ?? 0)) / 4;
rows.push(
  await probe(
    `a ${RUN_PIECES}-piece run of ${segments.toLocaleString("en-US")} outline segments, rebuilt as a drag moves`,
    (index) => {
      for (let p = 0; p < RUN_PIECES; p++) {
        quarterTurnAffine(
          (p + index) * CELL_LDU,
          0,
          (p + index) % QUARTER_TURNS,
          run.affines,
          p * GLYPH_AFFINE_FLOATS,
        );
      }
      drawn.show(run, []);
    },
    REBUILD_WARMUP_CALLS,
  ),
);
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
