import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { GCProfiler, getHeapSpaceStatistics } from "node:v8";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import measured from "../../../docs/verified-facts/geometry.json" with { type: "json" };
import { RoadFit } from "../src/road-fit.ts";
import { NO_STUD, RoadNetwork, type RoadPlacement, type RoadSurface } from "../src/road-joins.ts";
import { RoadMeeting } from "../src/road-meeting.ts";

const STUD = 20;
const BASEPLATE_SPAN = 640;
const CITY_SIDE = 8;
const PLATE_ROW = 16;
const PLATE_SPAN = 320;
const ROOF_TOP_LDU = 72;
const ROOF_COLUMNS = 4;
const ROOF_ROWS = 8;
const QUARTER_TURNS = 4;
const HOVER_ROUNDS = 40;
const WARMUP_CALLS = 200;
const WARMUP_CHANGES = 1000;
const FAR_LDU = 1_000_000;
const REPORTS = 20;
const BUILDS = 20;
const EDITS = 40;
const SETTLE_MS = 50;
const YOUNG_GENERATION_SPACES: ReadonlyArray<string> = ["new_space", "new_large_object_space"];

function surfaceOf(
  columns: number,
  rows: number,
  cell: (index: number) => readonly [number, number, number],
): RoadSurface {
  const top = new Int32Array(rows * columns);
  const stud = new Int32Array(rows * columns);
  const road = new Uint8Array(rows * columns);
  for (let index = 0; index < rows * columns; index++) {
    const [t, s, r] = cell(index);
    top[index] = t * SIXTEENTHS_PER_LDU;
    stud[index] = s === NO_STUD ? NO_STUD : s * SIXTEENTHS_PER_LDU;
    road[index] = r;
  }
  return {
    minX: (-columns * STUD) / 2,
    minZ: (-rows * STUD) / 2,
    columns,
    rows,
    topSixteenths: top,
    studSixteenths: stud,
    road,
    occupied: new Uint8Array(top.length).fill(1),
  };
}

function studMapSurface(map: ReadonlyArray<string>, studTop: number, top: number): RoadSurface {
  const columns = map[0]?.length ?? 0;
  return surfaceOf(columns, map.length, (index) => {
    const studded = map[Math.floor(index / columns)]?.[index % columns] === "o";
    return studded ? [top, studTop, studTop < top ? 1 : 0] : [top, NO_STUD, 1];
  });
}

const straightMap = measured.roadStudZones.find((entry) => entry.part === "44336")?.map ?? [];
const recessed = measured.recessedRoadPlates.find((entry) => entry.part === "69958");
if (straightMap.length === 0 || !recessed) throw new Error("the road geometry facts are missing");
const straight = studMapSurface(straightMap, 0, 0);
const plate = studMapSurface(
  recessed.studMap,
  recessed.thicknessLdu - recessed.recessFloorBelowTopLdu,
  recessed.thicknessLdu,
);
const roof = surfaceOf(ROOF_COLUMNS, ROOF_ROWS, () => [ROOF_TOP_LDU, NO_STUD, 1]);
const marker = surfaceOf(1, 1, () => [0, NO_STUD, 0]);

function city(): ReadonlyArray<RoadPlacement> {
  const placements: RoadPlacement[] = [];
  for (let row = 0; row < CITY_SIDE; row++) {
    for (let column = 0; column < CITY_SIDE; column++) {
      const x = column * BASEPLATE_SPAN;
      const z = row * BASEPLATE_SPAN;
      placements.push({ id: placements.length, x, z, yLdu: 0, rot: 0, surface: straight });
      placements.push({ id: placements.length, x, z, yLdu: 0, rot: 0, surface: roof });
    }
  }
  for (let p = 0; p < PLATE_ROW; p++) {
    const x = p * PLATE_SPAN;
    const z = -BASEPLATE_SPAN / 2 - PLATE_SPAN / 2;
    placements.push({ id: placements.length, x, z, yLdu: 0, rot: 0, surface: plate });
  }
  return placements;
}

const placements = city();
const network = new RoadNetwork(placements);
const fit = new RoadFit();
const probe = { id: -1, x: 0, z: 0, yLdu: 0, rot: 0, surface: straight };
const slideFromX = (CITY_SIDE / 2 - 1) * BASEPLATE_SPAN;
const pastLastRowZ = CITY_SIDE * BASEPLATE_SPAN;
const pastPlateRowZ = -BASEPLATE_SPAN / 2 - PLATE_SPAN - PLATE_SPAN / 2;
const slidePositions = (2 * BASEPLATE_SPAN) / STUD;
const OFF_LATTICE_LDU = 7;
const PROBES_PER_STEP = 4;

function hover(rounds: number): number {
  let joining = 0;
  for (let round = 0; round < rounds; round++) {
    for (let rot = 0; rot < QUARTER_TURNS; rot++) {
      probe.rot = rot;
      for (let step = 0; step < slidePositions; step++) {
        probe.surface = straight;
        probe.x = slideFromX + step * STUD;
        probe.z = pastLastRowZ;
        if (network.cleanFit(probe, fit)) joining++;
        probe.z = pastLastRowZ - BASEPLATE_SPAN / 2;
        if (network.cleanFit(probe, fit)) joining++;
        probe.surface = plate;
        probe.x = step * STUD;
        probe.z = pastPlateRowZ;
        if (network.fit(probe, fit).joinedCells > 0) joining++;
        probe.x = step * STUD + OFF_LATTICE_LDU;
        if (network.fit(probe, fit).joinedCells > 0) joining++;
      }
    }
  }
  return joining;
}

const meeting = new RoadMeeting();

function describeHover(rounds: number): number {
  let met = 0;
  for (let round = 0; round < rounds; round++) {
    for (let rot = 0; rot < QUARTER_TURNS; rot++) {
      probe.rot = rot;
      for (let step = 0; step < slidePositions; step++) {
        probe.surface = straight;
        probe.x = slideFromX + step * STUD;
        probe.z = pastLastRowZ;
        if (network.describe(probe, null, meeting).rows > 0) met++;
        probe.z = pastLastRowZ - BASEPLATE_SPAN / 2;
        if (network.describe(probe, null, meeting).rows > 0) met++;
        probe.surface = plate;
        probe.x = step * STUD;
        probe.z = pastPlateRowZ;
        if (network.describe(probe, null, meeting).rows > 0) met++;
        probe.x = step * STUD + OFF_LATTICE_LDU;
        if (network.describe(probe, null, meeting).rows > 0) met++;
      }
    }
  }
  return met;
}

function hoverCalls(rounds: number): number {
  return rounds * QUARTER_TURNS * slidePositions * PROBES_PER_STEP;
}

let markers = 0;

function changeNetwork(): void {
  const id = placements.length + markers;
  network.add({ id, x: FAR_LDU + markers * STUD, z: FAR_LDU, yLdu: 0, rot: 0, surface: marker });
  markers++;
}

function youngGenerationBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_GENERATION_SPACES.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function youngUsedIn(
  spaces: ReadonlyArray<{ readonly spaceName: string; readonly spaceUsedSize: number }>,
): number {
  let bytes = 0;
  for (const space of spaces) {
    if (YOUNG_GENERATION_SPACES.includes(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function youngBytesAllocatedBy(run: () => void): number {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngGenerationBytes();
  run();
  const after = youngGenerationBytes();
  let collected = 0;
  for (const collection of profiler.stop().statistics) {
    collected +=
      youngUsedIn(collection.beforeGC.heapSpaceStatistics) -
      youngUsedIn(collection.afterGC.heapSpaceStatistics);
  }
  return after - before + collected;
}

interface Probe {
  readonly startMs: number;
  readonly endMs: number;
  readonly youngBytes: number;
  readonly joining: number;
}

function probeHover(rounds: number, run: (rounds: number) => number = hover): Probe {
  const youngBefore = youngGenerationBytes();
  const startMs = performance.now();
  const joining = run(rounds);
  const endMs = performance.now();
  return { startMs, endMs, youngBytes: youngGenerationBytes() - youngBefore, joining };
}

interface ColdProbe {
  readonly ms: number;
  readonly youngBytes: number;
  readonly windows: ReadonlyArray<readonly [number, number]>;
  readonly joining: number;
}

function probeCold(rounds: number, idleBytes: number): ColdProbe {
  let ms = 0;
  let youngBytes = 0;
  let joining = 0;
  const windows: Array<readonly [number, number]> = [];
  for (let round = 0; round < rounds; round++) {
    changeNetwork();
    const first = probeHover(1);
    ms += first.endMs - first.startMs;
    youngBytes += first.youngBytes - idleBytes;
    joining += first.joining;
    windows.push([first.startMs, first.endMs]);
  }
  return { ms, youngBytes, windows, joining };
}

function median(values: ReadonlyArray<number>): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function timed(runs: number, run: () => void): number {
  const ms: number[] = [];
  for (let r = 0; r < runs; r++) {
    const start = performance.now();
    run();
    ms.push(performance.now() - start);
  }
  return median(ms);
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

const collect: unknown = Reflect.get(globalThis, "gc");
if (typeof collect !== "function") throw new Error("run the road network bench with --expose-gc");
for (let change = 0; change < WARMUP_CHANGES; change++) changeNetwork();
for (let warm = 0; warm < WARMUP_CALLS; warm++) {
  changeNetwork();
  probeHover(1);
  probeHover(1);
  probeHover(1, describeHover);
}
probeHover(0);
const collections: number[] = [];
const observer = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) collections.push(entry.startTime);
});
observer.observe({ entryTypes: ["gc"] });
await settle();
collect();
probeHover(0);
const idle = probeHover(0);
const cold = probeCold(HOVER_ROUNDS, idle.youngBytes);
changeNetwork();
probeHover(1);
const busy = probeHover(HOVER_ROUNDS);
const described = probeHover(HOVER_ROUNDS, describeHover);
await settle();
observer.disconnect();
const during = (from: number, to: number) => collections.filter((at) => at >= from && at <= to);
const coldGcs = cold.windows.reduce((sum, [from, to]) => sum + during(from, to).length, 0);
const gcs = during(busy.startMs, busy.endMs).length;
const allocated = busy.youngBytes - idle.youngBytes;
const describeGcs = during(described.startMs, described.endMs).length;
const describeAllocated = described.youngBytes - idle.youngBytes;
const describeNs = ((described.endMs - described.startMs) * 1e6) / hoverCalls(HOVER_ROUNDS);
const calls = hoverCalls(HOVER_ROUNDS);
const coldNs = (cold.ms * 1e6) / calls;
const perCallNs = ((busy.endMs - busy.startMs) * 1e6) / calls;
const fresh = new RoadNetwork(placements);
collect();
await settle();
const buffersBefore = process.memoryUsage().arrayBuffers;
fresh.cleanFit(probe, fit);
const memoBytes = process.memoryUsage().arrayBuffers - buffersBefore;
const reportMs = timed(REPORTS, () => fresh.report());
const buildMs = timed(BUILDS, () => new RoadNetwork(placements));
const buildAndReportMs = timed(BUILDS, () => new RoadNetwork(placements).report());
const report = fresh.report();
const cells = placements.reduce((sum, p) => sum + p.surface.columns * p.surface.rows, 0);
const edited = new RoadNetwork(placements);
edited.report();
const movedFrom = placements[0];
if (!movedFrom) throw new Error("the city has no placements");
const movedTo = { ...movedFrom, x: movedFrom.x + CITY_SIDE * BASEPLATE_SPAN };
let movedAway = false;
const moveOnce = (): void => {
  edited.remove(movedFrom.id);
  edited.add(movedAway ? movedFrom : movedTo);
  movedAway = !movedAway;
  edited.report();
};
for (let warm = 0; warm < WARMUP_CALLS; warm++) moveOnce();
collect();
const editMs = timed(EDITS, moveOnce);
const editBytes =
  youngBytesAllocatedBy(() => {
    for (let edit = 0; edit < EDITS; edit++) moveOnce();
  }) / EDITS;
const unchangedMs = timed(REPORTS, () => edited.report());

process.stdout.write(
  [
    `cpu: ${cpus()[0]?.model ?? "unknown"} x${cpus().length}, node ${process.version}`,
    `method: ${CITY_SIDE}×${CITY_SIDE} measured 44336 straights, each with a ${ROOF_COLUMNS}×${ROOF_ROWS} studless roof stacked ${ROOF_TOP_LDU} LDU up on its roadway, and a row of ${PLATE_ROW} measured 69958 plates (${placements.length} placements, ${cells.toLocaleString("en-US")} cells; ${report.joinedCells} joined, ${report.openCells} open, ${report.mismatchedCells} mismatched). Hover: in each quarter turn, a 44336 slid stud by stud along the city's open road ends and again half overlapping the last row (cleanFit, as road snapping probes), plus a 69958 slid along the plate row on the lattice and ${OFF_LATTICE_LDU} LDU off it (fit). First fits after a change: each of ${HOVER_ROUNDS} timed rounds follows an untimed add of a one-cell marker far away, so no pose is remembered. Repeated poses: ${HOVER_ROUNDS} timed rounds of the same probes. ${WARMUP_CHANGES} warm-up changes and ${WARMUP_CALLS} warm-up runs of both first; young-generation bytes (less an empty probe's own) and GCs counted over the timed rounds only. Report and build: median of ${REPORTS} and ${BUILDS} runs.`,
    "",
    "| Work | Calls | ns per call | Calls that join | GCs during run | Bytes allocated during run |",
    "|---|---:|---:|---:|---:|---:|",
    `| hover fit and cleanFit, first fits after a change | ${calls.toLocaleString("en-US")} | ${coldNs.toFixed(0)} | ${cold.joining} | ${coldGcs} | ${cold.youngBytes} |`,
    `| hover fit and cleanFit, repeated poses | ${calls.toLocaleString("en-US")} | ${perCallNs.toFixed(0)} | ${busy.joining} | ${gcs} | ${allocated} |`,
    `| hover describe, what each pose meets (same poses, unremembered) | ${calls.toLocaleString("en-US")} | ${describeNs.toFixed(0)} | ${described.joining} | ${describeGcs} | ${describeAllocated} |`,
    "",
    "| Work | ms (median) |",
    "|---|---:|",
    `| report again, nothing changed since the last | ${reportMs.toFixed(2)} |`,
    `| build the network | ${buildMs.toFixed(2)} |`,
    `| build the network and report it | ${buildAndReportMs.toFixed(2)} |`,
    `| move one straight out of the city and back: remove, add, report | ${editMs.toFixed(3)} |`,
    `| report again after the moves, nothing changed since the last | ${unchangedMs.toFixed(3)} |`,
    "",
    `A newly built network's first fit creates its fit memo once: ${memoBytes.toLocaleString("en-US")} bytes of typed arrays. Moving one straight allocates about ${Math.round(editBytes).toLocaleString("en-US")} young-generation bytes per edit (mean of ${EDITS} edits after ${WARMUP_CALLS} warm-up edits, collections included; the report's segment list and the moved straight's own tallies).`,
    "",
  ].join("\n"),
);
if (
  gcs + coldGcs + describeGcs !== 0 ||
  allocated !== 0 ||
  cold.youngBytes !== 0 ||
  describeAllocated !== 0
) {
  process.stderr.write(
    `road fits allocated: ${coldGcs}, ${gcs} and ${describeGcs} collections, ${cold.youngBytes}, ${allocated} and ${describeAllocated} bytes\n`,
  );
  process.exitCode = 1;
}
