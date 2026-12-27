import { buildSimTrack, NO_SWITCH } from "@brr/domain";
import { createSimSession, SIM_TICK_HZ, type SimSession } from "@brr/sim";
import { describe, expect, it } from "vitest";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

type Simulation = SimSession["simulation"];
type Join = readonly [piece: number, end: number, otherPiece: number, otherEnd: number];

interface Track {
  readonly legs: ReadonlyArray<ReadonlyArray<number>>;
  readonly joins: ReadonlyArray<Join>;
}

const STRAIGHT = [320];
const SWITCH = [640, 640];
const ON_SIDING = 12;
const PAST_SIDING = 14;

const kernel = await layoutKernelForTests();

function ring(count: number): Track {
  return {
    legs: Array.from({ length: count }, () => STRAIGHT),
    joins: Array.from({ length: count }, (_, p): Join => [p, 1, (p + 1) % count, 0]),
  };
}

function line(count: number): Track {
  const { legs, joins } = ring(count);
  return { legs, joins: joins.slice(0, -1) };
}

const OVAL_WITH_SIDING: Track = {
  legs: [STRAIGHT, SWITCH, STRAIGHT, SWITCH, STRAIGHT, STRAIGHT, STRAIGHT, STRAIGHT, STRAIGHT],
  joins: [
    [0, 1, 1, 0],
    [1, 1, 2, 0],
    [2, 1, 3, 1],
    [1, 2, 4, 0],
    [4, 1, 3, 2],
    [3, 0, 5, 0],
    [5, 1, 6, 0],
    [6, 1, 7, 0],
    [7, 1, 8, 0],
    [8, 1, 0, 0],
  ],
};

function playing(
  { legs, joins }: Track,
  train: { readonly cars: ReadonlyArray<number>; readonly edge: number; readonly offset: number },
): SimSession {
  const firstEnd: number[] = [];
  const endPlacement: number[] = [];
  legs.forEach((piece, placement) => {
    firstEnd.push(endPlacement.length);
    for (let end = 0; end <= piece.length; end++) endPlacement.push(placement);
  });
  const partner = endPlacement.map(() => -1);
  for (const [piece, end, otherPiece, otherEnd] of joins) {
    const one = (firstEnd[piece] ?? 0) + end;
    const other = (firstEnd[otherPiece] ?? 0) + otherEnd;
    partner[one] = other;
    partner[other] = one;
  }
  const directed = legs.flatMap((piece, placement) =>
    piece.flatMap((_length, leg) => {
      const stem = firstEnd[placement] ?? 0;
      const far = stem + leg + 1;
      return [
        { placement, leg, from: stem, to: far },
        { placement, leg, from: far, to: stem },
      ];
    }),
  );
  const leaving = endPlacement.map((_, end) =>
    directed.flatMap(({ from }, edge) => (from === end ? [edge] : [])),
  );
  const switchEnd = leaving.flatMap((edges, end) => (edges.length > 1 ? [end] : []));
  const entered = directed.map(({ to }) => partner[to] ?? -1);
  const edgeSwitch = entered.map((end) =>
    switchEnd.includes(end) ? switchEnd.indexOf(end) : NO_SWITCH,
  );
  const { track } = buildSimTrack({
    routes: legs.flat().map((lengthLdu) => ({
      from: { x: 0, z: 0, heading: 0 },
      to: { x: lengthLdu, z: 0, heading: 0 },
      segments: [{ kind: "straight", lengthLdu }],
    })),
    successors: entered.map((end) => leaving[end] ?? []),
    switchOfEdge: edgeSwitch,
    switchCount: switchEnd.length,
  });
  const topology = {
    placementCount: legs.length,
    edgeCount: directed.length,
    switchCount: switchEnd.length,
    edgePlacement: Int32Array.from(directed, ({ placement }) => placement),
    edgeRoute: Int32Array.from(directed, ({ leg }) => leg),
    edgeFromEnd: Int32Array.from(directed, ({ from }) => from),
    endPlacement: Int32Array.from(endPlacement),
    endPartner: Int32Array.from(partner),
    switchEnd: Int32Array.from(switchEnd),
    successorStart: track.successorStart,
    successors: track.successors,
    edgeSwitch: Int32Array.from(edgeSwitch),
  };
  return createSimSession({
    track,
    capacity: { trains: 1, vehicles: train.cars.length },
    trains: [
      {
        spec: {
          vehicles: train.cars.map((lengthLdu) => ({
            lengthLdu,
            frontBogieLdu: lengthLdu / 4,
            rearBogieLdu: (3 * lengthLdu) / 4,
          })),
          maxSpeedLduPerS: 400,
          accelerationLduPerS2: 150,
          brakingLduPerS2: 300,
        },
        placement: { edge: train.edge, offsetLdu: train.offset },
      },
    ],
    railway: { autopilotSeed: null, kernel, topology },
  });
}

function runUntil(sim: Simulation, seconds: number, done: () => boolean): void {
  for (let tick = 0; tick < seconds * SIM_TICK_HZ && !done(); tick++) sim.step();
}

function run(sim: Simulation, seconds: number): void {
  runUntil(sim, seconds, () => false);
}

function longestStopSeconds(sim: Simulation, seconds: number): number {
  let still = 0;
  let longest = 0;
  for (let tick = 0; tick < seconds * SIM_TICK_HZ; tick++) {
    sim.step();
    still = (sim.trainSpeed[0] ?? 0) > 0 ? 0 : still + 1;
    longest = Math.max(longest, still);
  }
  return longest / SIM_TICK_HZ;
}

function ontoSiding(until: number): SimSession {
  const session = playing(OVAL_WITH_SIDING, { cars: [600], edge: 0, offset: 100 });
  const sim = session.simulation;
  for (const switchIndex of [0, 1]) session.apply({ kind: "switch", switchIndex, state: 1 });
  session.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 200 });
  runUntil(sim, 30, () => sim.trainEdge[0] === until);
  session.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 0 });
  run(sim, 3);
  expect(sim.trainEdge[0]).toBe(until);
  return session;
}

describe("Starting every train", () => {
  it("keeps a moving train running whichever tick it is started on", () => {
    for (let ticks = 120; ticks < 220; ticks++) {
      const session = playing(ring(8), { cars: [600], edge: 6, offset: 10 });
      const sim = session.simulation;
      session.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 400 });
      run(sim, ticks / SIM_TICK_HZ);
      session.apply({ kind: "dispatch" });
      expect(() => run(sim, 1), `started after ${ticks} ticks`).not.toThrow();
    }
  });

  it("starts a train that was driven onto a siding", () => {
    const session = ontoSiding(ON_SIDING);
    session.apply({ kind: "dispatch" });
    run(session.simulation, 3);
    expect(session.simulation.trainSpeed[0]).toBeGreaterThan(0);
  });

  it.each([540, 570, 600])(
    "doesn't turn a %d LDU train round at every tick on a 640 LDU line",
    (length) => {
      const session = playing(line(2), { cars: [length], edge: 2, offset: 300 });
      const sim = session.simulation;
      session.apply({ kind: "dispatch" });
      let turns = 0;
      let facing = sim.facing(0);
      for (let tick = 0; tick < 10 * SIM_TICK_HZ; tick++) {
        sim.step();
        if (sim.facing(0) !== facing) turns++;
        facing = sim.facing(0);
      }
      expect(turns).toBeLessThan(20);
    },
  );
});

describe("Picking a route", () => {
  it("runs a train whose tail is still on the siding's switch on every loop it is offered", () => {
    const offered = ontoSiding(PAST_SIDING).simulation.routes?.offered[0] ?? [];
    expect(offered.length).toBeGreaterThan(2);
    offered.forEach((_, route) => {
      const session = ontoSiding(PAST_SIDING);
      expect(session.apply({ kind: "route", train: 0, route })).toBe(true);
      expect(longestStopSeconds(session.simulation, 60), `route ${route}`).toBeLessThan(5);
    });
  });
});

describe("A train that runs itself", () => {
  it("runs on from its next station after it was driven away from the end it waited at", () => {
    const stationEdge = 21;
    const session = playing(line(20), { cars: [600], edge: 34, offset: 10 });
    const sim = session.simulation;
    session.apply({ kind: "autopilot", train: 0, on: true });
    run(sim, 1);
    runUntil(sim, 20, () => sim.trainSpeed[0] === 0);
    run(sim, 1);
    session.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -200 });
    run(sim, 2);
    const facing = sim.facing(0);
    session.apply({
      kind: "station",
      id: 1,
      edge: stationEdge,
      offsetLdu: 160,
      dwellTicks: SIM_TICK_HZ,
      on: true,
    });
    session.apply({ kind: "autopilot", train: 0, on: true });
    runUntil(sim, 50, () => sim.trainEdge[0] === stationEdge && sim.trainSpeed[0] === 0);
    expect(sim.trainEdge[0]).toBe(stationEdge);
    run(sim, 4);
    expect(sim.facing(0)).toBe(facing);
    expect(sim.trainEdge[0]).toBeLessThan(stationEdge);
  });
});
