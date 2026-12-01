import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import {
  BoxGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
} from "three/webgpu";
import { MATRIX4_FLOATS } from "../src/three/instance-page.ts";
import { TransparentInstanceOrder } from "../src/three/transparent-instance-order.ts";

const INSTANCE_COUNTS: ReadonlyArray<number> = [100, 1_000, 10_000];
const SPREAD_LDU = 640;
const CALLS = 1_000;
const WARMUP_CALLS = 6_000;
const CAMERAS = 256;
const ORBIT_STEP_RADIANS = 0.01;
const EYE_DISTANCE_LDU = 1_500;
const EYE_HEIGHT_LDU = 900;
const COLOR_CHANNELS = 3;
const SEED = 0x2545f491;

function scattered(count: number): Float32Array {
  let state = SEED;
  const next = (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  const matrices = new Float32Array(count * MATRIX4_FLOATS);
  const matrix = new Matrix4();
  for (let i = 0; i < count; i++) {
    matrix.makeTranslation(next() * SPREAD_LDU, Math.floor(next() * 8) * 8, next() * SPREAD_LDU);
    matrices.set(matrix.elements, i * MATRIX4_FLOATS);
  }
  return matrices;
}

function orbitingCameras(): PerspectiveCamera[] {
  return Array.from({ length: CAMERAS }, (_, step) => {
    const camera = new PerspectiveCamera(40, 16 / 9, 20, 200_000);
    const angle = step * ORBIT_STEP_RADIANS;
    camera.position.set(
      SPREAD_LDU / 2 + Math.cos(angle) * EYE_DISTANCE_LDU,
      EYE_HEIGHT_LDU,
      SPREAD_LDU / 2 + Math.sin(angle) * EYE_DISTANCE_LDU,
    );
    camera.lookAt(SPREAD_LDU / 2, 0, SPREAD_LDU / 2);
    camera.updateMatrixWorld();
    return camera;
  });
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

const cameras = orbitingCameras();
const material = new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 });
const geometry = new BoxGeometry(80, 24, 40);
geometry.computeBoundingSphere();
const rows: string[] = [];
for (const count of INSTANCE_COUNTS) {
  const source = scattered(count);
  const colors = new Float32Array(count * COLOR_CHANNELS).fill(0.5);
  const drawnMatrices = new InstancedBufferAttribute(source.slice(), MATRIX4_FLOATS);
  const drawnColors = new InstancedBufferAttribute(colors.slice(), COLOR_CHANNELS);
  const mesh = new InstancedMesh(geometry, material, count);
  mesh.instanceMatrix = drawnMatrices;
  mesh.instanceColor = drawnColors;
  mesh.updateMatrixWorld();
  const order = new TransparentInstanceOrder(source, colors, drawnMatrices, drawnColors);
  const label = `${count.toLocaleString("en-US")} instances`;
  rows.push(
    await probe(`${label}: camera orbiting, sorted every call`, (index) => {
      const camera = cameras[index % cameras.length];
      if (camera) order.order(camera, mesh);
    }),
    await probe(`${label}: camera still, nothing to sort`, () => {
      const camera = cameras[0];
      if (camera) order.order(camera, mesh);
    }),
  );
}
observer.disconnect();
process.stdout.write(
  [
    `node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"}, ${CALLS.toLocaleString("en-US")} calls after ${WARMUP_CALLS.toLocaleString("en-US")} warm-up calls; one transparent batch of a part, spread over a chunk`,
    "| step | µs/call | GCs during run | heap growth B/call |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"),
);
