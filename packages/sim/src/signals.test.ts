import {
  NO_SWITCH,
  backwardEdge,
  buildSimTrack,
  forwardEdge,
  placeSegments,
  segmentsEnd,
  trackPoint,
  type PlanPose,
  type SimPathSegment,
  type SimRoute,
} from "@brr/domain";
import { describe, expect, it } from "vitest";
import { createSimSession } from "./create-sim-session.ts";
import { SIM_TICK_HZ, type Simulation, type TrainSpec } from "./simulation.ts";

const RADIUS = 800;
const TRAIN: TrainSpec = {
  vehicles: [{ lengthLdu: 300, frontBogieLdu: 50, rearBogieLdu: 250 }],
  maxSpeedLduPerS: 400,
  accelerationLduPerS2: 150,
  brakingLduPerS2: 300,
};

function loop(): Simulation {
  const segments: SimPathSegment[] = [
    ...Array.from({ length: 4 }, (): SimPathSegment => ({ kind: "straight", lengthLdu: 320 })),
    ...Array.from({ length: 4 }, (): SimPathSegment => ({
      kind: "arc",
      radiusLdu: RADIUS,
      sweepRadians: Math.PI / 2 / 4,
    })),
  ];
  const outline: SimPathSegment[] = [];
  for (let side = 0; side < 4; side++) outline.push(...segments);
  const routes: SimRoute[] = [];
  let at: PlanPose = { x: 0, z: 0, heading: 0 };
  for (const segment of outline) {
    const to = segmentsEnd(at, placeSegments(at, [segment]));
    routes.push({ from: at, to, segments: [segment] });
    at = to;
  }
  const successors: number[][] = [];
  routes.forEach((_, r) => {
    successors.push(
      [forwardEdge((r + 1) % routes.length)],
      [backwardEdge((r + routes.length - 1) % routes.length)],
    );
  });
  const { track } = buildSimTrack({
    routes,
    successors,
    switchOfEdge: successors.map(() => NO_SWITCH),
    switchCount: 0,
  });
  return createSimSession({
    track,
    capacity: { trains: 1, vehicles: 1 },
    trains: [{ spec: TRAIN, placement: { edge: forwardEdge(0), offsetLdu: 20 } }],
  }).simulation;
}

function beside(sim: Simulation, edge: number, offset: number, distance: number, state: number) {
  const point = new Float64Array([offset, 0]);
  trackPoint(sim.track, edge, point, 0);
  const ahead = new Float64Array([Math.min(offset + 1, sim.track.edgeLength[edge] ?? 0), 0]);
  const behind = new Float64Array([Math.max(offset - 1, 0), 0]);
  trackPoint(sim.track, edge, ahead, 0);
  trackPoint(sim.track, edge, behind, 0);
  const dx = (ahead[0] ?? 0) - (behind[0] ?? 0);
  const dz = (ahead[1] ?? 0) - (behind[1] ?? 0);
  const length = Math.hypot(dx, dz);
  const x = (point[0] ?? 0) - (dz / length) * distance;
  const z = (point[1] ?? 0) + (dx / length) * distance;
  return [x - 10, 0, z - 10, x + 10, 100, z + 10, state];
}

function run(sim: Simulation, seconds: number): void {
  for (let i = 0; i < seconds * SIM_TICK_HZ; i++) sim.step();
}

function frameLimit(sim: Simulation): number {
  const out = new Float64Array(1);
  sim.writeTrainLimits(out, 0);
  return out[0] ?? -1;
}

describe("Signals beside the track", () => {
  it.each([
    ["a straight", forwardEdge(2), 160],
    ["a curve", forwardEdge(5), 100],
    ["a joint", forwardEdge(3), 0],
  ])("holds a train before a red signal on %s and releases it on green", (_, edge, offset) => {
    const sim = loop();
    const red = beside(sim, edge, offset, 100, 2);
    const far = beside(sim, forwardEdge(1), 100, 1000, 2);
    const located = sim.setTrackside(Float64Array.from([...red, ...far]));
    expect(located?.[2]).toBe(-1);
    sim.drive(0, 400);
    run(sim, 12);
    const [x, z] = [new Float64Array(2), new Float64Array(2)];
    x[0] = sim.trainOffset[0] ?? 0;
    trackPoint(sim.track, sim.trainEdge[0] ?? 0, x, 0);
    z[0] = offset;
    trackPoint(sim.track, edge, z, 0);
    expect(Math.hypot((x[0] ?? 0) - (z[0] ?? 0), (x[1] ?? 0) - (z[1] ?? 0))).toBeLessThan(0.01);
    expect(sim.trainSpeed[0]).toBe(0);
    expect(frameLimit(sim)).toBe(0);

    const stoppedEdge = sim.trainEdge[0];
    const stoppedOffset = sim.trainOffset[0] ?? 0;
    sim.setTrackside(Float64Array.from([...beside(sim, edge, offset, 100, 1), ...far]));
    run(sim, 2);
    expect(sim.trainEdge[0] !== stoppedEdge || (sim.trainOffset[0] ?? 0) > stoppedOffset + 20).toBe(
      true,
    );
    expect(sim.trainSpeed[0]).toBeGreaterThan(0);
    expect(frameLimit(sim)).toBe(-1);
  });

  it("keeps station stops on autopilot before and after a signal", () => {
    const sim = loop();
    const station = forwardEdge(1);
    const later = forwardEdge(6);
    sim.setStation(1, station, 100, 60, true);
    sim.setStation(2, later, 100, 60, true);
    const signal = forwardEdge(3);
    sim.setTrackside(Float64Array.from(beside(sim, signal, 120, 100, 2)));
    sim.setAutopilot(0, true);
    let firstStation = false;
    for (let i = 0; i < 15 * SIM_TICK_HZ; i++) {
      sim.step();
      if (sim.trainEdge[0] === station && sim.trainAutopilot[0] === 2) firstStation = true;
    }
    expect(firstStation).toBe(true);
    expect(sim.trainEdge[0]).toBe(signal);
    expect(sim.trainOffset[0]).toBeCloseTo(120, 3);
    expect(sim.trainSpeed[0]).toBe(0);

    sim.setTrackside(Float64Array.from(beside(sim, signal, 120, 100, 1)));
    let laterStation = false;
    for (let i = 0; i < 15 * SIM_TICK_HZ && !laterStation; i++) {
      sim.step();
      if (sim.trainEdge[0] === later && sim.trainAutopilot[0] === 2) laterStation = true;
    }
    expect(laterStation).toBe(true);
  });

  it("stops a train travelling in the opposite direction", () => {
    const sim = loop();
    run(sim, 0.1);
    sim.drive(0, 400);
    run(sim, 8);
    sim.drive(0, 0);
    run(sim, 3);
    sim.drive(0, -400);
    run(sim, 0.2);
    const edge = sim.trainEdge[0] ?? 0;
    expect(edge % 2).toBe(1);
    const next = sim.successor(edge);
    const forward = next ^ 1;
    const offset = (sim.track.edgeLength[next] ?? 0) / 2;
    sim.setTrackside(Float64Array.from(beside(sim, forward, offset, 100, 2)));
    run(sim, 10);
    expect(sim.trainEdge[0]).toBe(next);
    expect(sim.trainOffset[0]).toBeCloseTo(offset, 3);
    expect(sim.trainSpeed[0]).toBe(0);
  });
});

describe("Signals beside a switch", () => {
  it.each([
    [0, -100],
    [1, -100],
    [0, 100],
    [1, 100],
  ])("stops a train on switch route %i with the signal at z=%i", (branch, z) => {
    const routes: SimRoute[] = [];
    const add = (from: PlanPose, segments: SimPathSegment[]): number => {
      routes.push({ from, to: segmentsEnd(from, placeSegments(from, segments)), segments });
      return routes.length - 1;
    };
    const approach = add({ x: -1280, z: 0, heading: 0 }, [{ kind: "straight", lengthLdu: 1280 }]);
    const start = routes[approach]?.to;
    if (!start) throw new Error("missing approach");
    const straight = add(start, [{ kind: "straight", lengthLdu: 640 }]);
    const straightEnd = routes[straight]?.to;
    if (!straightEnd) throw new Error("missing straight route");
    const curved = add(start, [
      { kind: "arc", radiusLdu: 800, sweepRadians: 0.643501108793284 },
      { kind: "arc", radiusLdu: 800, sweepRadians: -0.25080202709455945 },
    ]);
    const curvedEnd = routes[curved]?.to;
    if (!curvedEnd) throw new Error("missing curved route");
    const straightOut = add(straightEnd, [{ kind: "straight", lengthLdu: 1280 }]);
    const curvedOut = add(curvedEnd, [{ kind: "straight", lengthLdu: 1280 }]);
    const successors: number[][] = routes.flatMap(() => [[], []]);
    for (const [from, to] of [
      [approach, straight],
      [approach, curved],
      [straight, straightOut],
      [curved, curvedOut],
    ] as const) {
      successors[forwardEdge(from)]?.push(forwardEdge(to));
      successors[backwardEdge(to)]?.push(backwardEdge(from));
    }
    const { track } = buildSimTrack({
      routes,
      successors,
      switchOfEdge: successors.map((next) => (next.length > 1 ? 0 : NO_SWITCH)),
      switchCount: 1,
    });
    const sim = createSimSession({
      track,
      capacity: { trains: 1, vehicles: 1 },
      trains: [{ spec: TRAIN, placement: { edge: forwardEdge(approach), offsetLdu: 400 } }],
    }).simulation;
    sim.setSwitch(0, branch);
    sim.setTrackside(Float64Array.from([70, 0, z - 10, 90, 100, z + 10, 2]));
    sim.drive(0, 400);
    run(sim, 12);
    expect(sim.trainSpeed[0]).toBe(0);
    expect(sim.trainEdge[0]).toBe(forwardEdge(branch === 0 ? straight : curved));
    expect(frameLimit(sim)).toBe(0);
    sim.setTrackside(Float64Array.from([70, 0, z - 10, 90, 100, z + 10, 1]));
    run(sim, 3);
    expect(sim.trainSpeed[0]).toBeGreaterThan(0);
  });
});
