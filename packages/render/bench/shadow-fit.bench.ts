import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { type SceneExtent, SceneBounds } from "../src/three/scene-bounds.ts";
import { ShadowFit } from "../src/three/shadow-fit.ts";

const FRAME_CALLS = 1_000_000;
const REFRESH_CALLS = 20_000;
const WARMUP_SHARE = 5;
const CHUNKS = 10_000;
const CHUNK_LDU = 640;
const CHUNKS_PER_ROW = 100;
const TOWN_HEIGHT_LDU = 720;
const VIEW_REACH_LDU = 12_000;
const VIEW_STEP_LDU = 7;
const VIEW_PATH_STEPS = 4_000;

const extents: SceneExtent[] = [];
for (let i = 0; i < CHUNKS; i++) {
  const x = (i % CHUNKS_PER_ROW) * CHUNK_LDU;
  const z = Math.floor(i / CHUNKS_PER_ROW) * CHUNK_LDU;
  extents.push({
    minX: x,
    maxX: x + CHUNK_LDU,
    minY: 0,
    maxY: TOWN_HEIGHT_LDU,
    minZ: z,
    maxZ: z + CHUNK_LDU,
  });
}
const bounds = new SceneBounds();
bounds.invalidate();
bounds.refresh(extents);
const fit = new ShadowFit();
const refits = new Uint8Array(1);

function viewX(call: number): number {
  return (call % VIEW_PATH_STEPS) * VIEW_STEP_LDU;
}

const scenarios: ReadonlyArray<{ name: string; calls: number; frame: (call: number) => void }> = [
  {
    name: "a panning frame's shadow fit check (`ShadowFit.fit`)",
    calls: FRAME_CALLS,
    frame: (call) => {
      refits[0] = fit.fit(
        bounds.minX,
        bounds.maxX,
        bounds.minZ,
        bounds.maxZ,
        viewX(call),
        viewX(call),
        VIEW_REACH_LDU,
      )
        ? 1
        : 0;
    },
  },
  {
    name: "a frame's bounds refresh after a chunk removal (`SceneBounds.refresh`)",
    calls: REFRESH_CALLS,
    frame: () => {
      bounds.invalidate();
      bounds.refresh(extents);
    },
  },
];

let collections = 0;
const observer = new PerformanceObserver((list) => {
  collections += list.getEntries().length;
});
observer.observe({ entryTypes: ["gc"] });

const rows: string[] = [];
for (const { name, calls, frame } of scenarios) {
  for (let call = 0; call < calls / WARMUP_SHARE; call++) frame(call);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const gcBefore = collections;
  const heapBefore = process.memoryUsage().heapUsed;
  const start = performance.now();
  for (let call = 0; call < calls; call++) frame(call);
  const elapsedMs = performance.now() - start;
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
  await new Promise((resolve) => setTimeout(resolve, 50));
  rows.push(
    `| ${name} | ${calls.toLocaleString("en-US")} | ${((elapsedMs * 1000) / calls).toFixed(3)} | ${collections - gcBefore} | ${(heapGrowth / calls).toFixed(3)} |`,
  );
}
observer.disconnect();
process.stdout.write(
  [
    `node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"}, shadow fit per frame over ${CHUNKS.toLocaleString("en-US")} chunks`,
    "| scenario | calls | µs/call | GCs during run | heap growth B/call |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"),
);
